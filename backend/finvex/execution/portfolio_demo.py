"""Детерминированный in-memory адаптер PortfolioPort для demo/тестов.

Без сети и без БД. Резервы и снимок существуют в памяти процесса; для
перезапуска и аудита используется paper-адаптер с repositories.
"""
from __future__ import annotations

import threading
import uuid
from dataclasses import replace
from datetime import datetime
from typing import Callable, Mapping, Optional

from finvex.core.portfolio import (
    Availability,
    BrokerSnapshot,
    JournalVerification,
    PortfolioLimits,
    PortfolioState,
    ReconcileFinding,
    ReconcileResult,
    Reservation,
    ReservationConflict,
    ReservationGate,
    ReservationJournalEntry,
    ReservationNotFound,
    ReservationRejected,
    ReservationRequest,
    as_utc,
)
from finvex.utils.time_utils import utcnow

from .reservation_journal import make_journal_entry, verify_journal
from .stage5_common import (
    EPS,
    apply_fill_values,
    compute_availability,
    existing_request_matches,
    normalise_side,
    price_for,
    required_notional,
    validate_reservation_request,
)


class DemoPortfolioAdapter:
    """PortfolioPort: детерминированный in-memory портфель demo-контура."""

    source = "demo"

    def __init__(self, *, account_id: str = "demo", cash: float = 1_000_000.0,
                 positions: Optional[Mapping[str, float]] = None, limits: Optional[PortfolioLimits] = None,
                 prices: Optional[Mapping[str, float]] = None,
                 clock: Optional[Callable[[], datetime]] = None, broker=None,
                 gate: Optional[ReservationGate] = None) -> None:
        self.account_id = account_id
        self._cash = float(cash)
        self._positions = {str(k).upper(): float(v) for k, v in (positions or {}).items()}
        self._limits = limits or PortfolioLimits(max_notional=self._cash)
        self._prices = {str(k).upper(): float(v) for k, v in (prices or {}).items()}
        self._clock = clock or utcnow
        self._broker = broker
        self._gate = gate
        self._reservations: dict[str, Reservation] = {}
        self._journal: list[ReservationJournalEntry] = []
        self._version = 1
        self._lock = threading.RLock()

    def _now(self) -> datetime:
        return as_utc(self._clock())

    def attach_broker(self, broker) -> None:
        """Подключить BrokerPort для учёта открытых заказов в availability."""
        self._broker = broker

    def _open_orders(self, account_id: str) -> list:
        if self._broker is None:
            return []
        return list(self._broker.open_orders(account_id))

    def _snapshot_locked(self, account_id: str) -> PortfolioState:
        if account_id != self.account_id:
            raise ValueError(f"Неизвестный счёт: {account_id}")
        value = sum(q * price_for(sym, self._prices) for sym, q in self._positions.items()
                    if price_for(sym, self._prices) is not None)
        return PortfolioState(account_id=account_id, positions=dict(self._positions), cash=self._cash,
                              equity=self._cash + value, as_of=self._now(), source=self.source,
                              version=self._version, stale=False)

    def _availability_locked(self, account_id: str, agent_id: str, symbol: str, side: str) -> Availability:
        return compute_availability(
            account_id=account_id, agent_id=agent_id, symbol=symbol, side=side,
            positions=self._positions, cash=self._cash, reservations=self._reservations.values(),
            open_orders=self._open_orders(account_id), limits=self._limits, prices=self._prices,
            as_of=self._now(), source=self.source,
        )

    def snapshot(self, account_id: str) -> PortfolioState:
        with self._lock:
            return self._snapshot_locked(account_id)

    def availability(self, account_id: str, agent_id: str, symbol: str, side: str) -> Availability:
        with self._lock:
            return self._availability_locked(account_id, agent_id, symbol, side)

    def list_reservations(self, account_id: Optional[str] = None,
                          status: Optional[str] = None) -> list[Reservation]:
        with self._lock:
            if account_id is not None and account_id != self.account_id:
                raise ValueError(f"Неизвестный счёт: {account_id}")
            return [r for r in self._reservations.values()
                    if status is None or r.status == status]

    def orders(self, account_id: Optional[str] = None) -> list:
        target = account_id or self.account_id
        if self._broker is None:
            return []
        return list(self._broker.orders(target))

    def journal_entries(self) -> list[ReservationJournalEntry]:
        with self._lock:
            return list(self._journal)

    def verify_journal(self) -> JournalVerification:
        with self._lock:
            return verify_journal(self._journal)

    def _append_journal(self, *, reservation_id: str, from_status: str, to_status: str,
                        actor: str, reason: str, at: datetime) -> ReservationJournalEntry:
        prev = self._journal[-1] if self._journal else None
        entry = make_journal_entry(prev, reservation_id=reservation_id, from_status=from_status,
                                   to_status=to_status, actor=actor, reason=reason, created_at=at)
        self._journal.append(entry)
        return entry

    def reserve(self, request: ReservationRequest, *, actor: Optional[str] = None) -> Reservation:
        validate_reservation_request(request)
        side = normalise_side(request.side)
        amount = required_notional(request, self._prices)
        with self._lock:
            if request.account_id != self.account_id:
                raise ReservationRejected("wrong_account", f"Резерв для чужого счёта: {request.account_id}")
            existing = self._reservations.get(request.reservation_id)
            if existing is not None:
                if existing_request_matches(existing, request):
                    return existing
                raise ReservationConflict("duplicate", f"reservation_id уже занят: {request.reservation_id}")
            if self._gate is not None:
                blocked = self._gate.blocked_reason()
                if blocked:
                    raise ReservationRejected(blocked, f"Новые резервы заблокированы: {blocked}")
            available = self._availability_locked(request.account_id, request.agent_id,
                                                  request.symbol, side)
            if (float(request.quantity) > available.available_quantity + EPS or
                    amount > available.available_notional + EPS):
                raise ReservationRejected("insufficient_limits",
                                          f"Недостаточно лимита для {request.symbol} {side}")
            now = self._now()
            reservation = Reservation(
                reservation_id=request.reservation_id, account_id=request.account_id,
                agent_id=request.agent_id, symbol=request.symbol.upper(), side=side,
                quantity=float(request.quantity), notional=amount, status="held",
                expires_at=as_utc(request.expires_at), approval_id=request.approval_id,
                task_id=request.task_id, order_id=None, reason="", created_at=now, updated_at=now,
            )
            self._reservations[reservation.reservation_id] = reservation
            self._append_journal(reservation_id=reservation.reservation_id, from_status="none",
                                 to_status="held", actor=actor or f"agent:{request.agent_id}",
                                 reason="reserve", at=now)
            return reservation

    def get_reservation(self, reservation_id: str):
        with self._lock:
            return self._reservations.get(reservation_id)

    def apply_fill(self, symbol: str, side: str, quantity: float, price: float) -> PortfolioState:
        """Применить исполнение к demo-позициям и cash сразу, не дожидаясь сверки."""
        with self._lock:
            self._positions, self._cash = apply_fill_values(
                self._positions, self._cash, symbol, side, quantity, price)
            self._version += 1
            return self._snapshot_locked(self.account_id)

    def restore_state(self, state: PortfolioState) -> None:
        """Компенсация для demo-транзакции: вернуть проекцию до fill."""
        with self._lock:
            self._positions = {str(k).upper(): float(v) for k, v in state.positions.items()}
            self._cash = float(state.cash)
            self._version = int(state.version)

    def consume(self, reservation_id: str, order_id: str, *, actor: str = "broker",
                reason: str = "order submitted") -> Reservation:
        with self._lock:
            existing = self._reservations.get(reservation_id)
            if existing is None:
                raise ReservationNotFound("not_found", f"Резерв не найден: {reservation_id}")
            if existing.status == "consumed":
                return existing
            if existing.status != "held":
                raise ReservationConflict("released", f"Резерв уже освобождён: {reservation_id}")
            now = self._now()
            updated = replace(existing, status="consumed", order_id=order_id, updated_at=now)
            self._reservations[reservation_id] = updated
            self._append_journal(reservation_id=reservation_id, from_status="held", to_status="consumed",
                                 actor=actor, reason=reason, at=now)
            return updated

    def release(self, reservation_id: str, reason: str, *, actor: str = "system") -> Reservation:
        with self._lock:
            existing = self._reservations.get(reservation_id)
            if existing is None:
                raise ReservationNotFound("not_found", f"Резерв не найден: {reservation_id}")
            if existing.status == "released":
                return existing
            if existing.status not in ("held", "consumed"):
                raise ReservationConflict("state", f"Неизвестный статус резерва: {existing.status}")
            now = self._now()
            updated = replace(existing, status="released", reason=reason, updated_at=now)
            self._reservations[reservation_id] = updated
            self._append_journal(reservation_id=reservation_id, from_status=existing.status,
                                 to_status="released", actor=actor, reason=reason, at=now)
            return updated

    def reconcile_projection(self, broker_snapshot: BrokerSnapshot, *,
                             extra_findings: tuple[ReconcileFinding, ...] = ()) -> ReconcileResult:
        with self._lock:
            if broker_snapshot.account_id != self.account_id:
                raise ValueError(f"Чужой счёт в снимке брокера: {broker_snapshot.account_id}")
            now = self._now()
            findings: list[ReconcileFinding] = list(extra_findings)
            symbols = sorted(set(self._positions) | set(broker_snapshot.positions))
            for symbol in symbols:
                local = float(self._positions.get(symbol, 0.0))
                broker = float(broker_snapshot.positions.get(symbol, 0.0))
                if abs(local - broker) > EPS:
                    findings.append(ReconcileFinding(
                        finding_id=f"finding-{uuid.uuid4().hex}", account_id=self.account_id,
                        kind="position_mismatch", symbol=symbol, expected=str(local), actual=str(broker),
                        details={"local": local, "broker": broker}, created_at=now,
                    ))
            if abs(self._cash - float(broker_snapshot.cash)) > EPS:
                findings.append(ReconcileFinding(
                    finding_id=f"finding-{uuid.uuid4().hex}", account_id=self.account_id,
                    kind="cash_mismatch", symbol=None, expected=str(self._cash),
                    actual=str(broker_snapshot.cash), details={"local": self._cash,
                                                               "broker": broker_snapshot.cash}, created_at=now,
                ))
            self._positions = {str(k).upper(): float(v) for k, v in broker_snapshot.positions.items()}
            self._cash = float(broker_snapshot.cash)
            self._version += 1
            return ReconcileResult(
                account_id=self.account_id, as_of=as_utc(broker_snapshot.as_of),
                source=self.source, version=self._version, discrepancies=tuple(findings),
                updated_positions=dict(self._positions), cash=self._cash,
                run_id=f"run-{uuid.uuid4().hex}",
            )
