"""Paper BrokerPort: проекция заявок и fills в SQLite через repositories."""
from __future__ import annotations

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
from finvex.storage.db import Database
from finvex.storage.repositories import BrokerFillRepository, OrderRepository, PortfolioRepository
from finvex.utils.time_utils import utcnow

from .stage5_common import (
    broker_fill_row,
    fill_to_dict,
    normalise_order_type,
    normalise_side,
    order_row,
    order_state_from_row,
    portfolio_state_from_row,
)


class PaperBrokerAdapter:
    """BrokerPort для paper: заявки и fills живут в БД, позиции — в paper-портфеле."""

    source = "paper"

    def __init__(self, db: Database, *, account_id: str = "paper", portfolio=None,
                 clock: Optional[Callable[[], datetime]] = None, auto_fill: bool = False,
                 reject_symbols: Optional[set[str]] = None,
                 unknown_idempotency_keys: Optional[set[str]] = None,
                 transient_idempotency_keys: Optional[set[str]] = None,
                 gate: Optional[ReservationGate] = None) -> None:
        self.db = db
        self.account_id = account_id
        self._portfolio = portfolio
        self._clock = clock or utcnow
        self._auto_fill = auto_fill
        self._reject_symbols = {s.upper() for s in (reject_symbols or set())}
        self._unknown_keys = set(unknown_idempotency_keys or set())
        self._transient_keys = set(transient_idempotency_keys or set())
        self._gate = gate
        self._orders = OrderRepository(db)
        self._fills = BrokerFillRepository(db)
        self._portfolio_repo = PortfolioRepository(db)

    def _now(self) -> datetime:
        return as_utc(self._clock())

    def _state(self, row: dict) -> BrokerOrderState:
        return order_state_from_row(row)

    def _ack(self, row: dict, *, reason: str = "") -> BrokerAck:
        status = "unknown" if row["status"] == "unknown" else ("rejected" if row["status"] == "rejected" else "ack")
        return BrokerAck(order_id=row["order_id"], idempotency_key=row["idempotency_key"], status=status,
                         broker_ref=row.get("broker_ref"), reason=reason or row.get("reason") or "")

    @staticmethod
    def _matches(row: dict, order: BrokerOrder) -> bool:
        return (row["order_id"] == order.order_id and row["account_id"] == order.account_id
                and row["symbol"].upper() == order.symbol.upper()
                and row["side"] == normalise_side(order.side)
                and abs(float(row["quantity"]) - float(order.quantity)) <= 1e-9
                and row["order_type"] == normalise_order_type(order.order_type)
                and row.get("limit_price") == order.limit_price
                and row.get("reference_price") == order.reference_price)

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

    def _apply_fill(self, row: dict, quantity: float, price: float) -> dict:
        quantity = min(float(quantity), max(0.0, float(row["quantity"]) - float(row.get("filled_qty") or 0)))
        if quantity <= 0:
            return row
        fill = BrokerFill(fill_id=f"fill-{uuid.uuid4().hex}", broker_ref=row["broker_ref"],
                          order_id=row["order_id"], account_id=row["account_id"], symbol=row["symbol"],
                          side=row["side"], quantity=quantity, price=float(price), ts=self._now())
        if not self._fills.insert_if_absent(broker_fill_row(fill, broker=self.source,
                                                           received_at=self._now())):
            return row
        existing = self._state(row)
        previous_notional = (existing.avg_price or 0.0) * existing.filled_qty
        new_filled = existing.filled_qty + quantity
        avg_price = (previous_notional + quantity * float(price)) / new_filled if new_filled else None
        status = "filled" if new_filled >= existing.quantity - 1e-9 else "partially_filled"
        fill_dicts = [fill_to_dict(f) for f in existing.fills] + [fill_to_dict(fill)]
        self._orders.update(row["order_id"], {"status": status, "filled_qty": new_filled,
                                              "avg_price": avg_price, "fills": fill_dicts,
                                              "updated_at": self._now()})
        apply_fill = getattr(self._portfolio, "apply_fill", None)
        if apply_fill is not None:
            apply_fill(existing.symbol, existing.side, quantity, float(price))
        return self._orders.get(row["order_id"])

    def submit(self, order: BrokerOrder) -> BrokerAck:
        order_type = normalise_order_type(order.order_type)
        side = normalise_side(order.side)
        if order_type == "limit" and (order.limit_price is None or order.limit_price <= 0):
            raise BrokerError("rejected", "Для limit-заявки нужен limit_price")
        with self.db.transaction():
            existing = self._orders.get_by_idempotency_key(order.idempotency_key)
            if existing is not None:
                if existing["status"] == "unknown":
                    raise BrokerError("unknown", "Повторная отправка заявки в unknown запрещена",
                                      existing.get("broker_ref"))
                if not self._matches(existing, order):
                    raise BrokerError("conflict", "idempotency key уже связан с другой заявкой",
                                      existing.get("broker_ref"))
                return self._ack(existing, reason="idempotent replay")
            if self._orders.get(order.order_id) is not None:
                raise BrokerError("conflict", f"order_id уже существует: {order.order_id}")
            if order.account_id != self.account_id:
                raise BrokerError("rejected", f"Чужой счёт: {order.account_id}")
            if self._gate is not None:
                blocked = self._gate.blocked_reason()
                if blocked:
                    raise BrokerError("rejected", f"Отправка заявки заблокирована: {blocked}")
            self._consume_reservation(order)
            broker_ref = f"paper:{order.order_id}"
            if self._orders.get_by_broker_ref(broker_ref) is not None:
                raise BrokerError("conflict", f"broker_ref уже существует: {broker_ref}")
            if order.idempotency_key in self._transient_keys:
                raise BrokerError("transient", "paper: временный сбой отправки")
            if order.idempotency_key in self._unknown_keys:
                status, reason = "unknown", "paper: неизвестный исход"
            elif order.symbol.upper() in self._reject_symbols:
                status, reason = "rejected", "paper: символ запрещён"
            else:
                status, reason = "open", ""
            now = self._now()
            row = order_row(replace(order, side=side, order_type=order_type), status=status,
                            broker_ref=broker_ref, now=now)
            row["reason"] = reason
            if not self._orders.insert_if_absent(row):
                raise BrokerError("conflict", f"Не удалось создать заявку: {order.order_id}")
            if status == "rejected":
                self._portfolio.release(order.reservation_id, "broker rejected", actor="broker")
            if status == "open" and self._auto_fill:
                price = order.limit_price or order.reference_price
                if price is not None:
                    row = self._apply_fill(row, float(order.quantity), float(price))
            return self._ack(row, reason=reason)

    def cancel(self, broker_ref: str) -> BrokerCancelResult:
        with self.db.transaction():
            row = self._orders.get_by_broker_ref(broker_ref)
            if row is None:
                return BrokerCancelResult(broker_ref=broker_ref, status="unknown", reason="paper: заявка не найдена")
            status = row["status"]
            if status == "cancelled":
                return BrokerCancelResult(broker_ref=broker_ref, status="cancelled", reason=row.get("reason") or "")
            if status in ("filled", "rejected"):
                return BrokerCancelResult(broker_ref=broker_ref, status="rejected", reason="терминальная заявка")
            if status == "unknown":
                return BrokerCancelResult(broker_ref=broker_ref, status="unknown", reason=row.get("reason") or "")
            self._orders.update(row["order_id"], {"status": "cancelled", "reason": "отменена",
                                                  "updated_at": self._now()})
            return BrokerCancelResult(broker_ref=broker_ref, status="cancelled")

    def order_status(self, broker_ref: str) -> BrokerOrderState:
        row = self._orders.get_by_broker_ref(broker_ref)
        if row is None:
            raise BrokerError("unknown", f"Заявка не найдена: {broker_ref}", broker_ref)
        return self._state(row)

    def order_by_id(self, order_id: str) -> Optional[BrokerOrderState]:
        row = self._orders.get(order_id)
        return self._state(row) if row is not None else None

    def orders(self, account_id: str) -> list[BrokerOrderState]:
        return [self._state(row) for row in self._orders.list(account_id)]

    def snapshot(self, account_id: str) -> BrokerSnapshot:
        state = self.positions(account_id)
        return BrokerSnapshot(
            account_id=account_id, positions=dict(state.positions), cash=float(state.cash),
            equity=float(state.equity), as_of=state.as_of, source=self.source,
            version=int(state.version), open_orders=tuple(self.open_orders(account_id)),
            stale=bool(state.stale),
        )

    def open_orders(self, account_id: str) -> list[BrokerOrderState]:
        return [self._state(r) for r in self._orders.list(account_id,
                                                          statuses=("open", "partially_filled", "unknown"))]

    def positions(self, account_id: str) -> PortfolioState:
        if self._portfolio is not None:
            return self._portfolio.snapshot(account_id)
        row = self._portfolio_repo.latest(account_id)
        if row is None:
            return PortfolioState(account_id=account_id, positions={}, cash=0.0, equity=0.0,
                                  as_of=self._now(), source=self.source, version=1, stale=False)
        return portfolio_state_from_row(row)

    def fills(self, account_id: str, since: Optional[datetime] = None) -> list[BrokerFill]:
        lower = as_utc(since) if since is not None else None
        result: list[BrokerFill] = []
        for row in self._orders.list(account_id):
            for fill in self._state(row).fills:
                if lower is None or fill.ts >= lower:
                    result.append(fill)
        return result

    def simulate_fill(self, broker_ref: str, quantity: Optional[float] = None,
                      price: Optional[float] = None) -> BrokerOrderState:
        with self.db.transaction():
            row = self._orders.get_by_broker_ref(broker_ref)
            if row is None:
                raise BrokerError("unknown", f"Заявка не найдена: {broker_ref}", broker_ref)
            if row["status"] not in ("open", "partially_filled"):
                return self._state(row)
            remaining = max(0.0, float(row["quantity"]) - float(row.get("filled_qty") or 0))
            qty = remaining if quantity is None else float(quantity)
            px = row.get("limit_price") if price is None else float(price)
            if px is None:
                px = row.get("reference_price")
            if px is None:
                raise ValueError("Нельзя смоделировать исполнение без цены")
            self._apply_fill(row, qty, float(px))
            return self._state(self._orders.get_by_broker_ref(broker_ref))
