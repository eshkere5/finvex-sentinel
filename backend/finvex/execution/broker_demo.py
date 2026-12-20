"""Demo BrokerPort: детерминированное in-memory исполнение без сети."""
from __future__ import annotations

import threading
import uuid
from dataclasses import replace
from datetime import datetime
from typing import Callable, Optional

from finvex.core.portfolio import (
    BrokerAck,
    BrokerCancelResult,
    BrokerError,
    BrokerFill,
    BrokerOrder,
    BrokerOrderState,
    BrokerSnapshot,
    PortfolioState,
    ReservationGate,
    as_utc,
)
from finvex.utils.time_utils import utcnow

from .stage5_common import normalise_order_type, normalise_side


class DemoBrokerAdapter:
    """BrokerPort для demo: заявки, отмены, fills и позиции в памяти."""

    source = "demo"

    def __init__(self, *, account_id: str = "demo", portfolio=None,
                 clock: Optional[Callable[[], datetime]] = None, auto_fill: bool = False,
                 reject_symbols: Optional[set[str]] = None,
                 unknown_idempotency_keys: Optional[set[str]] = None,
                 transient_idempotency_keys: Optional[set[str]] = None,
                 gate: Optional[ReservationGate] = None) -> None:
        self.account_id = account_id
        self._portfolio = portfolio
        self._clock = clock or utcnow
        self._auto_fill = auto_fill
        self._reject_symbols = {s.upper() for s in (reject_symbols or set())}
        self._unknown_keys = set(unknown_idempotency_keys or set())
        self._transient_keys = set(transient_idempotency_keys or set())
        self._gate = gate
        self._orders: dict[str, BrokerOrderState] = {}
        self._by_idempotency: dict[str, str] = {}
        self._lock = threading.RLock()

    def _now(self) -> datetime:
        return as_utc(self._clock())

    def _ack(self, state: BrokerOrderState, *, reason: str = "") -> BrokerAck:
        status = "unknown" if state.status == "unknown" else ("rejected" if state.status == "rejected" else "ack")
        return BrokerAck(order_id=state.order_id, idempotency_key=self._key_for(state.broker_ref),
                         status=status, broker_ref=state.broker_ref, reason=reason or state.reason)

    def _key_for(self, broker_ref: str) -> str:
        for key, ref in self._by_idempotency.items():
            if ref == broker_ref:
                return key
        return ""

    def _consume_reservation(self, order: BrokerOrder) -> None:
        if not order.reservation_id:
            raise BrokerError("rejected", "Заявка без reservation_id отклонена")
        if self._portfolio is None:
            raise BrokerError("rejected", "Нет PortfolioPort для проверки резерва")
        get_reservation = getattr(self._portfolio, "get_reservation", None)
        if get_reservation is None:
            raise BrokerError("rejected", "Портфель не поддерживает проверку резерва")
        reservation = get_reservation(order.reservation_id)
        if reservation is None or reservation.status != "held":
            raise BrokerError("rejected", f"Резерв не найден или не held: {order.reservation_id}")
        if (reservation.account_id != order.account_id
                or reservation.symbol.upper() != order.symbol.upper()
                or reservation.side != normalise_side(order.side)
                or float(reservation.quantity) + 1e-9 < float(order.quantity)):
            raise BrokerError("rejected", "Резерв не покрывает счёт, символ, сторону и количество")
        try:
            self._portfolio.consume(order.reservation_id, order.order_id)
        except Exception as exc:
            raise BrokerError("rejected", f"Не удалось потребить резерв: {exc}") from exc

    def _apply_portfolio_fill(self, state: BrokerOrderState, quantity: float, price: float) -> None:
        apply_fill = getattr(self._portfolio, "apply_fill", None)
        if apply_fill is not None and quantity > 0:
            apply_fill(state.symbol, state.side, quantity, price)

    def _release_reservation(self, order: BrokerOrder, reason: str) -> None:
        if self._portfolio is None or not order.reservation_id:
            return
        release = getattr(self._portfolio, "release", None)
        if release is None:
            return
        try:
            release(order.reservation_id, reason, actor="broker")
        except Exception:
            # Исходная ошибка submit важнее: резерв уже не held/consumed,
            # поэтому повторная попытка release безопасна и идемпотентна.
            pass

    def _fill_internal(self, state: BrokerOrderState, quantity: float, price: float) -> BrokerOrderState:
        remaining = max(0.0, state.quantity - state.filled_qty)
        quantity = min(float(quantity), remaining)
        if quantity <= 0:
            return state
        fill = BrokerFill(fill_id=f"fill-{uuid.uuid4().hex}", broker_ref=state.broker_ref,
                          order_id=state.order_id, account_id=state.account_id, symbol=state.symbol,
                          side=state.side, quantity=quantity, price=float(price), ts=self._now())
        previous_notional = (state.avg_price or 0.0) * state.filled_qty
        new_filled = state.filled_qty + quantity
        avg_price = (previous_notional + quantity * float(price)) / new_filled if new_filled else None
        status = "filled" if new_filled >= state.quantity - 1e-9 else "partially_filled"
        return replace(state, status=status, filled_qty=new_filled, avg_price=avg_price,
                       fills=tuple(state.fills) + (fill,), updated_at=self._now())

    def submit(self, order: BrokerOrder) -> BrokerAck:
        key = order.idempotency_key
        with self._lock:
            ref = self._by_idempotency.get(key)
            if ref is not None:
                state = self._orders[ref]
                if state.status == "unknown":
                    raise BrokerError("unknown", "Повторная отправка заявки в unknown запрещена", ref)
                if (state.order_id != order.order_id or state.account_id != order.account_id
                        or state.symbol.upper() != order.symbol.upper()
                        or state.side != normalise_side(order.side)
                        or abs(state.quantity - float(order.quantity)) > 1e-9
                        or state.order_type != normalise_order_type(order.order_type)
                        or state.limit_price != order.limit_price
                        or state.reference_price != order.reference_price):
                    raise BrokerError("conflict", "idempotency key уже связан с другой заявкой", ref)
                return self._ack(state, reason="idempotent replay")
            if order.order_id in {s.order_id for s in self._orders.values()}:
                raise BrokerError("conflict", f"order_id уже существует: {order.order_id}")
            if order.account_id != self.account_id:
                raise BrokerError("rejected", f"Чужой счёт: {order.account_id}")
            if order.order_type == "limit" and (order.limit_price is None or order.limit_price <= 0):
                raise BrokerError("rejected", "Для limit-заявки нужен limit_price")
            if self._gate is not None:
                blocked = self._gate.blocked_reason()
                if blocked:
                    raise BrokerError("rejected", f"Отправка заявки заблокирована: {blocked}")
            self._consume_reservation(order)
            broker_ref = f"demo:{order.order_id}"
            try:
                if key in self._transient_keys:
                    raise BrokerError("transient", "demo: временный сбой отправки")
                if key in self._unknown_keys:
                    status, reason = "unknown", "demo: неизвестный исход"
                elif order.symbol.upper() in self._reject_symbols:
                    status, reason = "rejected", "demo: символ запрещён"
                else:
                    status, reason = "open", ""
                now = self._now()
                state = BrokerOrderState(
                    broker_ref=broker_ref, order_id=order.order_id, account_id=order.account_id,
                    symbol=order.symbol.upper(), side=normalise_side(order.side), quantity=float(order.quantity),
                    order_type=normalise_order_type(order.order_type), limit_price=order.limit_price,
                    reference_price=order.reference_price, status=status, filled_qty=0.0, avg_price=None,
                    fills=(), created_at=now, updated_at=now, reason=reason,
                    reservation_id=order.reservation_id,
                )
                self._orders[broker_ref] = state
                self._by_idempotency[key] = broker_ref
            except BrokerError as exc:
                if exc.kind != "unknown":
                    self._release_reservation(order, f"submit failed: {exc.kind}")
                raise
            except Exception:
                self._release_reservation(order, "submit failed")
                raise
            if status == "rejected":
                self._release_reservation(order, "broker rejected")
            if status == "open" and self._auto_fill:
                price = order.limit_price or order.reference_price
                if price is not None:
                    portfolio_before = None
                    if self._portfolio is not None and hasattr(self._portfolio, "snapshot"):
                        portfolio_before = self._portfolio.snapshot(state.account_id)
                    previous = state
                    try:
                        state = self._fill_internal(state, state.quantity, float(price))
                        self._orders[broker_ref] = state
                        self._apply_portfolio_fill(state, state.filled_qty, float(price))
                    except Exception:
                        self._orders[broker_ref] = previous
                        restore = getattr(self._portfolio, "restore_state", None)
                        if restore is not None and portfolio_before is not None:
                            restore(portfolio_before)
                        raise
            return self._ack(state, reason=reason)

    def cancel(self, broker_ref: str) -> BrokerCancelResult:
        with self._lock:
            state = self._orders.get(broker_ref)
            if state is None:
                return BrokerCancelResult(broker_ref=broker_ref, status="unknown", reason="demo: заявка не найдена")
            if state.status in ("cancelled",):
                return BrokerCancelResult(broker_ref=broker_ref, status="cancelled", reason=state.reason)
            if state.status in ("filled", "rejected"):
                return BrokerCancelResult(broker_ref=broker_ref, status="rejected", reason="терминальная заявка")
            if state.status == "unknown":
                return BrokerCancelResult(broker_ref=broker_ref, status="unknown", reason=state.reason)
            self._orders[broker_ref] = replace(state, status="cancelled", updated_at=self._now(),
                                              reason="отменена")
            return BrokerCancelResult(broker_ref=broker_ref, status="cancelled")

    def order_status(self, broker_ref: str) -> BrokerOrderState:
        with self._lock:
            state = self._orders.get(broker_ref)
            if state is None:
                raise BrokerError("unknown", f"Заявка не найдена: {broker_ref}", broker_ref)
            return state

    def order_by_id(self, order_id: str) -> Optional[BrokerOrderState]:
        with self._lock:
            return next((s for s in self._orders.values() if s.order_id == order_id), None)

    def orders(self, account_id: str) -> list[BrokerOrderState]:
        with self._lock:
            return [s for s in self._orders.values() if s.account_id == account_id]

    def snapshot(self, account_id: str) -> BrokerSnapshot:
        state = self.positions(account_id)
        return BrokerSnapshot(
            account_id=account_id, positions=dict(state.positions), cash=float(state.cash),
            equity=float(state.equity), as_of=state.as_of, source=self.source,
            version=int(state.version), open_orders=tuple(self.open_orders(account_id)),
            stale=bool(state.stale),
        )

    def open_orders(self, account_id: str) -> list[BrokerOrderState]:
        with self._lock:
            return [s for s in self._orders.values() if s.account_id == account_id
                    and s.status in ("open", "partially_filled", "unknown")]

    def positions(self, account_id: str) -> PortfolioState:
        if self._portfolio is not None:
            return self._portfolio.snapshot(account_id)
        return PortfolioState(account_id=account_id, positions={}, cash=0.0, equity=0.0,
                              as_of=self._now(), source=self.source, version=1, stale=False)

    def fills(self, account_id: str, since: Optional[datetime] = None) -> list[BrokerFill]:
        lower = as_utc(since) if since is not None else None
        with self._lock:
            rows = [f for s in self._orders.values() if s.account_id == account_id for f in s.fills]
            return [f for f in rows if lower is None or f.ts >= lower]

    def settle_unknown(self, order_id: str, outcome: str = "filled", *,
                       price: Optional[float] = None,
                       quantity: Optional[float] = None) -> BrokerOrderState:
        """Детерминированно завершить unknown-заявку memory-demo брокера."""
        with self._lock:
            state = next((s for s in self._orders.values() if s.order_id == order_id), None)
            if state is None:
                raise BrokerError("unknown", f"Заявка не найдена: {order_id}")
            if state.status != "unknown":
                return state
            normalized = outcome.lower()
            if normalized in ("filled", "executed", "partially_filled", "partial"):
                remaining = max(0.0, state.quantity - state.filled_qty)
                qty = remaining if normalized in ("filled", "executed") or quantity is None else float(quantity)
                qty = min(float(qty), remaining)
                px = price if price is not None else state.limit_price or state.reference_price
                if px is None:
                    raise ValueError("Нужна цена для завершения unknown исполнением")
                if qty <= 0:
                    return state
                return self._fill_internal(state, qty, float(px))
            if normalized in ("failed", "rejected", "cancelled"):
                updated = replace(state, status=normalized, reason=f"demo: {normalized}",
                                  updated_at=self._now())
                self._orders[state.broker_ref] = updated
                return updated
            raise ValueError(f"Неизвестный исход unknown: {outcome}")

    def simulate_fill(self, broker_ref: str, quantity: Optional[float] = None,
                      price: Optional[float] = None) -> BrokerOrderState:
        with self._lock:
            state = self.order_status(broker_ref)
            remaining = max(0.0, state.quantity - state.filled_qty)
            qty = remaining if quantity is None else float(quantity)
            px = state.limit_price if price is None else float(price)
            if px is None:
                px = state.reference_price
            if px is None:
                raise ValueError("Нельзя смоделировать исполнение без цены")
            applied = min(float(qty), remaining)
            updated = self._fill_internal(state, qty, float(px))
            portfolio_before = None
            if self._portfolio is not None and hasattr(self._portfolio, "snapshot"):
                portfolio_before = self._portfolio.snapshot(state.account_id)
            try:
                self._orders[broker_ref] = updated
                self._apply_portfolio_fill(state, applied, float(px))
            except Exception:
                self._orders[broker_ref] = state
                restore = getattr(self._portfolio, "restore_state", None)
                if restore is not None and portfolio_before is not None:
                    restore(portfolio_before)
                raise
            return updated
