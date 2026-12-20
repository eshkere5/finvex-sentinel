"""Real-fake брокер: paper-проекция плюс управляемые сбои для сверки.

По умолчанию ведёт себя как paper-брокер. Управляемые сценарии:
``lost_response_keys`` оставляет заявку на стороне брокера в unknown,
``duplicate_fills`` отдаёт дубли исполнений, ``latency_s`` имитирует задержку,
``settle_unknown`` завершает unknown, ``mark_unknown`` переводит заявку в
unknown, ``fill_after_cancel`` моделирует позднее исполнение отменённой
заявки, ``amend_fill`` — поправку исполнения с тем же fill_id, ``shift_clock``
двигает часы брокера, ``submission_order`` сохраняет порядок поступления заявок.
"""
from __future__ import annotations

import json
import time
from datetime import timedelta
from typing import Callable, Iterable, Optional

from finvex.core.portfolio import BrokerError, BrokerOrderState, as_utc
from finvex.storage.db import Database

from .broker_paper import PaperBrokerAdapter
from .stage5_common import EPS


class RealFakeBrokerAdapter(PaperBrokerAdapter):
    source = "real-fake"

    def __init__(self, db: Database, *, latency_s: float = 0.0,
                 sleep: Callable[[float], None] = time.sleep,
                 duplicate_fills: bool = False,
                 duplicate_fill_ids: Optional[Iterable[str]] = None,
                 lost_response_keys: Optional[Iterable[str]] = None,
                 **kwargs) -> None:
        lost = set(lost_response_keys or ()) | set(kwargs.pop("unknown_idempotency_keys", ()) or ())
        super().__init__(db, unknown_idempotency_keys=lost, **kwargs)
        self._latency_s = float(latency_s)
        self._sleep = sleep
        self._duplicate_fills = bool(duplicate_fills)
        self._duplicate_fill_ids = set(duplicate_fill_ids or ())
        self._base_clock = self._clock
        self._clock_shift_s = 0.0
        self._submitted: list[str] = []

    def _now(self):
        return as_utc(self._base_clock()) + timedelta(seconds=self._clock_shift_s)

    def shift_clock(self, seconds: float):
        """Сдвинуть часы брокера (для сессий, TTL и устаревших снимков)."""
        self._clock_shift_s += float(seconds)
        return self._now()

    def submit(self, order):
        if self._latency_s > 0:
            self._sleep(self._latency_s)
        ack = super().submit(order)
        if order.order_id not in self._submitted:
            self._submitted.append(order.order_id)
        return ack

    def submission_order(self) -> list[str]:
        return list(self._submitted)

    def orders(self, account_id: str) -> list[BrokerOrderState]:
        rows = {state.order_id: state for state in super().orders(account_id)}
        ordered = [rows[oid] for oid in self._submitted if oid in rows]
        ordered.extend(state for oid, state in rows.items()
                       if oid not in set(self._submitted))
        return ordered

    def cancel(self, broker_ref: str):
        return super().cancel(broker_ref)

    def fills(self, account_id: str, since=None):
        rows = sorted(super().fills(account_id, since), key=lambda f: (as_utc(f.ts), f.fill_id))
        result = []
        for fill in rows:
            result.append(fill)
            if self._duplicate_fills or fill.fill_id in self._duplicate_fill_ids:
                result.append(fill)
        return result

    def mark_unknown(self, order_id: str, reason: str = "real-fake: unknown") -> BrokerOrderState:
        with self.db.transaction():
            row = self._orders.get(order_id)
            if row is None:
                raise BrokerError("unknown", f"Заявка не найдена: {order_id}")
            if row["status"] in ("filled", "rejected", "cancelled", "failed"):
                raise BrokerError("rejected", "терминальную заявку нельзя сделать unknown")
            if row["status"] != "unknown":
                self._orders.update(order_id, {"status": "unknown", "reason": reason,
                                               "updated_at": self._now()})
            return self._state(self._orders.get(order_id))

    def fill_after_cancel(self, order_id: str, *, price: Optional[float] = None,
                          quantity: Optional[float] = None) -> BrokerOrderState:
        """Позднее исполнение уже отменённой заявки: исполнение остаётся фактом."""
        with self.db.transaction():
            row = self._orders.get(order_id)
            if row is None:
                raise BrokerError("unknown", f"Заявка не найдена: {order_id}")
            if row["status"] != "cancelled":
                raise BrokerError("rejected", "исполнение после отмены требует cancelled-заявки")
            remaining = max(0.0, float(row["quantity"]) - float(row.get("filled_qty") or 0))
            qty = remaining if quantity is None else min(float(quantity), remaining)
            px = price if price is not None else row.get("limit_price") or row.get("reference_price")
            if qty <= 0 or px is None:
                raise ValueError("Нужны количество и цена исполнения после отмены")
            self._apply_fill(row, qty, float(px))
            return self._state(self._orders.get(order_id))

    def amend_fill(self, fill_id: str, *, quantity: Optional[float] = None,
                   price: Optional[float] = None, order_id: Optional[str] = None,
                   broker_ref: Optional[str] = None) -> BrokerOrderState:
        """Поправка брокера с тем же fill_id: данные меняются, идентификатор остаётся."""
        with self.db.transaction():
            for row in self._orders.list(self.account_id):
                fills = json.loads(row.get("fills") or "[]")
                for index, raw in enumerate(fills):
                    if raw.get("fill_id") != fill_id:
                        continue
                    changed = dict(raw)
                    if quantity is not None:
                        changed["quantity"] = float(quantity)
                    if price is not None:
                        changed["price"] = float(price)
                    if order_id is not None:
                        changed["order_id"] = order_id
                    if broker_ref is not None:
                        changed["broker_ref"] = broker_ref
                    fills[index] = changed
                    total = sum(float(item["quantity"]) for item in fills)
                    average = (sum(float(item["quantity"]) * float(item["price"]) for item in fills) / total
                               if total else None)
                    status = "filled" if total >= float(row["quantity"]) - EPS else "partially_filled"
                    self._orders.update(row["order_id"], {
                        "fills": fills, "filled_qty": total, "avg_price": average,
                        "status": status, "updated_at": self._now(),
                    })
                    return self._state(self._orders.get(row["order_id"]))
        raise BrokerError("unknown", f"Исполнение не найдено: {fill_id}")

    def settle_unknown(self, order_id: str, outcome: str = "filled", *,
                       price: Optional[float] = None,
                       quantity: Optional[float] = None) -> BrokerOrderState:
        """Детерминированно завершить unknown-заявку на стороне брокера."""
        with self.db.transaction():
            row = self._orders.get(order_id)
            if row is None:
                raise BrokerError("unknown", f"Заявка не найдена: {order_id}")
            if row["status"] != "unknown":
                return self._state(row)
            normalized = outcome.lower()
            if normalized in ("filled", "executed", "partially_filled", "partial"):
                remaining = max(0.0, float(row["quantity"]) - float(row.get("filled_qty") or 0))
                qty = remaining if normalized in ("filled", "executed") or quantity is None else float(quantity)
                qty = min(qty, remaining)
                px = price if price is not None else row.get("limit_price") or row.get("reference_price")
                if px is None:
                    raise ValueError("Нужна цена для завершения unknown исполнением")
                if qty <= 0:
                    raise ValueError("Количество исполнения должно быть > 0")
                self._apply_fill(row, qty, float(px))
                return self._state(self._orders.get(order_id))
            if normalized in ("failed", "rejected", "cancelled"):
                self._orders.update(order_id, {"status": normalized, "reason": f"real-fake: {normalized}",
                                               "updated_at": self._now()})
                return self._state(self._orders.get(order_id))
            raise ValueError(f"Неизвестный исход unknown: {outcome}")
