"""Paper-адаптер PortfolioPort: резервы и проекция портфеля через repositories."""
from __future__ import annotations

import uuid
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
from finvex.execution.stage5_common import (
    EPS,
    apply_fill_values,
    compute_availability,
    existing_request_matches,
    normalise_side,
    order_state_from_row,
    portfolio_state_from_row,
    positions_value,
    price_for,
    reservation_from_row,
    reservation_row,
    required_notional,
    validate_reservation_request,
)
from finvex.execution.reservation_journal import (
    journal_entries_from_rows,
    journal_entry_from_row,
    journal_row,
    make_journal_entry,
    verify_journal,
)
from finvex.storage.db import Database
from finvex.storage.repositories import (
    OrderRepository,
    PortfolioRepository,
    ReconcileRepository,
    ReservationJournalRepository,
    ReservationRepository,
)
from finvex.utils.time_utils import utcnow


class PaperPortfolioAdapter:
    """PortfolioPort для paper-контура; состояние живёт в SQLite через repositories."""

    source = "paper"

    def __init__(self, db: Database, *, account_id: str = "paper", cash: float = 1_000_000.0,
                 positions: Optional[Mapping[str, float]] = None, limits: Optional[PortfolioLimits] = None,
                 prices: Optional[Mapping[str, float]] = None,
                 clock: Optional[Callable[[], datetime]] = None, broker=None,
                 gate: Optional[ReservationGate] = None) -> None:
        self.db = db
        self.account_id = account_id
        self._limits = limits or PortfolioLimits(max_notional=float(cash))
        self._prices = {str(k).upper(): float(v) for k, v in (prices or {}).items()}
        self._clock = clock or utcnow
        self._broker = broker
        self._gate = gate
        self._initial_cash = float(cash)
        self._initial_positions = {str(k).upper(): float(v) for k, v in (positions or {}).items()}
        self._reservations = ReservationRepository(db)
        self._journal = ReservationJournalRepository(db)
        self._orders = OrderRepository(db)
        self._portfolio = PortfolioRepository(db)
        self._reconcile = ReconcileRepository(db)
        with self.db.transaction():
            if self._portfolio.latest(account_id) is None:
                state_positions = dict(self._initial_positions)
                value = sum(q * price_for(sym, self._prices) for sym, q in state_positions.items()
                            if price_for(sym, self._prices) is not None)
                self._portfolio.save_snapshot({
                    "account_id": account_id, "version": 1, "as_of": self._now(), "source": self.source,
                    "cash": self._initial_cash, "equity": self._initial_cash + value,
                    "positions": state_positions, "stale": False,
                })

    def _now(self) -> datetime:
        return as_utc(self._clock())

    def attach_broker(self, broker) -> None:
        """Подключить BrokerPort для учёта открытых заказов в availability."""
        self._broker = broker

    def _open_orders(self, account_id: str) -> list:
        if self._broker is None:
            return []
        return list(self._broker.open_orders(account_id))

    def _latest_state(self) -> PortfolioState:
        row = self._portfolio.latest(self.account_id)
        if row is None:
            raise RuntimeError(f"Нет снимка портфеля для счёта {self.account_id}")
        return portfolio_state_from_row(row)

    def _latest_reservations(self) -> list[Reservation]:
        return [reservation_from_row(r) for r in self._reservations.list(self.account_id)]

    def snapshot(self, account_id: str) -> PortfolioState:
        if account_id != self.account_id:
            raise ValueError(f"Неизвестный счёт: {account_id}")
        return self._latest_state()

    def availability(self, account_id: str, agent_id: str, symbol: str, side: str) -> Availability:
        if account_id != self.account_id:
            raise ValueError(f"Неизвестный счёт: {account_id}")
        state = self._latest_state()
        return compute_availability(
            account_id=account_id, agent_id=agent_id, symbol=symbol, side=side,
            positions=state.positions, cash=state.cash, reservations=self._latest_reservations(),
            open_orders=self._open_orders(account_id), limits=self._limits, prices=self._prices,
            as_of=self._now(), source=self.source,
        )

    def list_reservations(self, account_id: Optional[str] = None,
                          status: Optional[str] = None) -> list[Reservation]:
        if account_id is not None and account_id != self.account_id:
            raise ValueError(f"Неизвестный счёт: {account_id}")
        return [reservation_from_row(row) for row in self._reservations.list(self.account_id, status)]

    def orders(self, account_id: Optional[str] = None) -> list:
        target = account_id or self.account_id
        if target != self.account_id:
            raise ValueError(f"Неизвестный счёт: {target}")
        return [order_state_from_row(row) for row in self._orders.list(target)]

    def journal_entries(self) -> list[ReservationJournalEntry]:
        return journal_entries_from_rows(self._journal.list())

    def verify_journal(self) -> JournalVerification:
        return verify_journal(self.journal_entries())

    def _append_journal(self, *, reservation_id: str, from_status: str, to_status: str,
                        actor: str, reason: str, at: datetime) -> ReservationJournalEntry:
        row = self._journal.last()
        prev = journal_entry_from_row(row) if row is not None else None
        entry = make_journal_entry(prev, reservation_id=reservation_id, from_status=from_status,
                                   to_status=to_status, actor=actor, reason=reason, created_at=at)
        self._journal.append(journal_row(entry))
        return entry

    def reserve(self, request: ReservationRequest, *, actor: Optional[str] = None) -> Reservation:
        validate_reservation_request(request)
        side = normalise_side(request.side)
        # Database.transaction() открывает внешнюю транзакцию через BEGIN IMMEDIATE.
        with self.db.transaction():
            if request.account_id != self.account_id:
                raise ReservationRejected("wrong_account", f"Резерв для чужого счёта: {request.account_id}")
            amount = required_notional(request, self._prices)
            existing_row = self._reservations.get(request.reservation_id)
            if existing_row is not None:
                existing = reservation_from_row(existing_row)
                if existing_request_matches(existing, request):
                    return existing
                raise ReservationConflict("duplicate", f"reservation_id уже занят: {request.reservation_id}")
            if self._gate is not None:
                blocked = self._gate.blocked_reason()
                if blocked:
                    raise ReservationRejected(blocked, f"Новые резервы заблокированы: {blocked}")
            state = self._latest_state()
            available = compute_availability(
                account_id=request.account_id, agent_id=request.agent_id, symbol=request.symbol, side=side,
                positions=state.positions, cash=state.cash, reservations=self._latest_reservations(),
                open_orders=self._open_orders(request.account_id), limits=self._limits,
                prices=self._prices, as_of=self._now(), source=self.source,
            )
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
            if not self._reservations.insert_if_absent(reservation_row(reservation)):
                return reservation_from_row(self._reservations.get(reservation.reservation_id))
            self._append_journal(reservation_id=reservation.reservation_id, from_status="none",
                                 to_status="held", actor=actor or f"agent:{request.agent_id}",
                                 reason="reserve", at=now)
            return reservation

    def get_reservation(self, reservation_id: str):
        row = self._reservations.get(reservation_id)
        return reservation_from_row(row) if row else None

    def apply_fill(self, symbol: str, side: str, quantity: float, price: float) -> PortfolioState:
        """Применить исполнение к paper-проекции сразу, одной транзакцией с заявкой."""
        with self.db.transaction():
            state = self._latest_state()
            positions, cash = apply_fill_values(state.positions, state.cash, symbol, side,
                                                quantity, price)
            equity = cash + positions_value(positions, self._prices, fallback_symbol=symbol,
                                            fallback_price=float(price))
            self._portfolio.save_snapshot({
                "account_id": self.account_id, "version": int(state.version) + 1, "as_of": self._now(),
                "source": self.source, "cash": cash, "equity": equity, "positions": positions,
                "stale": False,
            })
            return self._latest_state()

    def consume(self, reservation_id: str, order_id: str, *, actor: str = "broker",
                reason: str = "order submitted") -> Reservation:
        with self.db.transaction():
            row = self._reservations.get(reservation_id)
            if row is None:
                raise ReservationNotFound("not_found", f"Резерв не найден: {reservation_id}")
            existing = reservation_from_row(row)
            if existing.status == "consumed":
                return existing
            if existing.status != "held":
                raise ReservationConflict("released", f"Резерв уже освобождён: {reservation_id}")
            now = self._now()
            updated = self._reservations.transition(reservation_id, "held", "consumed",
                                                    {"order_id": order_id, "updated_at": now})
            if not updated:
                row = self._reservations.get(reservation_id)
                return reservation_from_row(row) if row else existing
            self._append_journal(reservation_id=reservation_id, from_status="held", to_status="consumed",
                                 actor=actor, reason=reason, at=now)
            return reservation_from_row(self._reservations.get(reservation_id))

    def release(self, reservation_id: str, reason: str, *, actor: str = "system") -> Reservation:
        with self.db.transaction():
            row = self._reservations.get(reservation_id)
            if row is None:
                raise ReservationNotFound("not_found", f"Резерв не найден: {reservation_id}")
            existing = reservation_from_row(row)
            if existing.status == "released":
                return existing
            if existing.status not in ("held", "consumed"):
                raise ReservationConflict("state", f"Неизвестный статус резерва: {existing.status}")
            now = self._now()
            updated = self._reservations.transition(reservation_id, ("held", "consumed"), "released",
                                                    {"reason": reason, "updated_at": now})
            if not updated:
                row = self._reservations.get(reservation_id)
                if row is not None and row["status"] == "released":
                    return reservation_from_row(row)
                raise ReservationConflict("state", f"Резерв уже изменился: {reservation_id}")
            self._append_journal(reservation_id=reservation_id, from_status=existing.status,
                                 to_status="released", actor=actor, reason=reason, at=now)
            return reservation_from_row(self._reservations.get(reservation_id))

    def reconcile_projection(self, broker_snapshot: BrokerSnapshot, *,
                             extra_findings: tuple[ReconcileFinding, ...] = ()) -> ReconcileResult:
        if broker_snapshot.account_id != self.account_id:
            raise ValueError(f"Чужой счёт в снимке брокера: {broker_snapshot.account_id}")
        with self.db.transaction():
            state = self._latest_state()
            now = self._now()
            run_id = f"run-{uuid.uuid4().hex}"
            findings: list[ReconcileFinding] = list(extra_findings)
            symbols = sorted(set(state.positions) | set(broker_snapshot.positions))
            for symbol in symbols:
                local = float(state.positions.get(symbol, 0.0))
                broker = float(broker_snapshot.positions.get(symbol, 0.0))
                if abs(local - broker) > EPS:
                    findings.append(ReconcileFinding(
                        finding_id=f"finding-{uuid.uuid4().hex}", account_id=self.account_id,
                        kind="position_mismatch", symbol=symbol, expected=str(local), actual=str(broker),
                        details={"local": local, "broker": broker}, created_at=now,
                    ))
            if abs(state.cash - float(broker_snapshot.cash)) > EPS:
                findings.append(ReconcileFinding(
                    finding_id=f"finding-{uuid.uuid4().hex}", account_id=self.account_id,
                    kind="cash_mismatch", symbol=None, expected=str(state.cash),
                    actual=str(broker_snapshot.cash),
                    details={"local": state.cash, "broker": broker_snapshot.cash}, created_at=now,
                ))
            next_version = int(state.version) + 1
            self._reconcile.insert_run({
                "run_id": run_id, "account_id": self.account_id, "started_at": now, "finished_at": now,
                "source": broker_snapshot.source, "version": next_version, "status": "completed",
                "discrepancies": len(findings), "payload": {"as_of": as_utc(broker_snapshot.as_of).isoformat()},
            })
            for finding in findings:
                self._reconcile.insert_finding({
                    "finding_id": finding.finding_id, "run_id": run_id, "account_id": self.account_id,
                    "kind": finding.kind, "symbol": finding.symbol, "expected": finding.expected,
                    "actual": finding.actual, "details": finding.details, "created_at": now,
                    "severity": finding.severity,
                })
            self._portfolio.save_snapshot({
                "account_id": self.account_id, "version": next_version, "as_of": broker_snapshot.as_of,
                "source": self.source, "cash": broker_snapshot.cash, "equity": broker_snapshot.equity,
                "positions": broker_snapshot.positions, "stale": broker_snapshot.stale,
            })
            return ReconcileResult(
                account_id=self.account_id, as_of=as_utc(broker_snapshot.as_of), source=self.source,
                version=next_version, discrepancies=tuple(findings),
                updated_positions=dict(broker_snapshot.positions), cash=float(broker_snapshot.cash),
                run_id=run_id,
            )
