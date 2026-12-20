"""TTL и «зависшие» резервы этапа 5 без автоматического исполнения заявок.

Lifecycle только читает состояние и освобождает резервы через PortfolioPort.
Он не вызывает submit/cancel/reconcile и не меняет заявки/позиции.
"""
from __future__ import annotations

import logging
import threading
from datetime import datetime
from typing import Callable, Optional

from finvex.core.portfolio import (
    HangingReservation,
    ReservationLifecycleReport,
    as_utc,
)
from finvex.core.background import BackgroundLease, stop_worker
from finvex.utils.time_utils import utcnow

logger = logging.getLogger(__name__)

TERMINAL_ORDER_STATUSES = ("filled", "rejected", "cancelled", "failed")
LIVE_ORDER_STATUSES = ("open", "partially_filled", "unknown")


def format_lifecycle_report(report: ReservationLifecycleReport) -> str:
    """Короткий отчёт для оператора."""
    lines = [f"Резервы, проверка {report.as_of.isoformat()}:",
             f"  TTL-освобождено: {len(report.expired_released)}",
             f"  зависших найдено: {len(report.hanging)}",
             f"  зависших освобождено: {len(report.hanging_released)}",
             f"  пропущено (unknown/live): {len(report.skipped)}"]
    for item in report.hanging:
        lines.append(f"  - {item.reservation_id}: {item.kind} ({item.order_status or item.status})")
    for error in report.errors:
        lines.append(f"  ! {error}")
    return "\n".join(lines)


class ReservationLifecycle:
    """Периодическая проверка резервов с внедряемыми часами.

    ``sweep()`` вызывается вручную или из фонового потока ``start()``.
    Запрещено использовать этот сервис для отправки/отмены заявок.
    """

    def __init__(self, portfolio, broker=None, *, clock: Optional[Callable[[], datetime]] = None,
                 interval_s: float = 30.0) -> None:
        if interval_s <= 0:
            raise ValueError("interval_s должна быть > 0")
        self.portfolio = portfolio
        self.broker = broker
        self._clock = clock or utcnow
        self.interval_s = float(interval_s)
        self.last_report: Optional[ReservationLifecycleReport] = None
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._lease = BackgroundLease(
            f"lifecycle:{getattr(portfolio, 'account_id', 'paper')}", self)

    def _now(self) -> datetime:
        return as_utc(self._clock())

    def _order_for(self, reservation) -> object:
        if self.broker is None or not reservation.order_id:
            return None
        getter = getattr(self.broker, "order_by_id", None)
        if getter is None:
            return None
        try:
            return getter(reservation.order_id)
        except Exception:
            return None

    def _release(self, reservation, reason: str, errors: list[str]) -> bool:
        try:
            self.portfolio.release(reservation.reservation_id, reason, actor="lifecycle")
            return True
        except Exception as exc:
            errors.append(f"{reservation.reservation_id}: release не выполнен: {exc}")
            return False

    def sweep(self, *, now: Optional[datetime] = None) -> ReservationLifecycleReport:
        current = as_utc(now if now is not None else self._clock())
        expired: list[str] = []
        hanging: list[HangingReservation] = []
        hanging_released: list[str] = []
        skipped: list[str] = []
        errors: list[str] = []

        for reservation in self.portfolio.list_reservations():
            if reservation.status == "released":
                continue
            order = self._order_for(reservation)

            if reservation.status == "held":
                if not reservation.order_id and reservation.expires_at <= current:
                    if self._release(reservation, "ttl_expired", errors):
                        expired.append(reservation.reservation_id)
                    continue
                if not reservation.approval_id and not reservation.task_id:
                    item = HangingReservation(reservation_id=reservation.reservation_id,
                                              kind="held_without_task", status=reservation.status)
                    hanging.append(item)
                    if self._release(reservation, "hanging:held_without_task", errors):
                        hanging_released.append(reservation.reservation_id)
                continue

            if reservation.status != "consumed":
                continue

            if not reservation.order_id:
                item = HangingReservation(reservation_id=reservation.reservation_id,
                                          kind="consumed_without_order", status=reservation.status)
                hanging.append(item)
                if self._release(reservation, "hanging:consumed_without_order", errors):
                    hanging_released.append(reservation.reservation_id)
                continue
            if self.broker is None:
                # Не знаем состояние заявки: fail-closed, не освобождаем.
                skipped.append(reservation.reservation_id)
                continue
            if order is None:
                item = HangingReservation(reservation_id=reservation.reservation_id,
                                          kind="consumed_without_order", status=reservation.status,
                                          order_id=reservation.order_id)
                hanging.append(item)
                if self._release(reservation, "hanging:consumed_without_order", errors):
                    hanging_released.append(reservation.reservation_id)
                continue
            order_status = getattr(order, "status", "")
            if order_status in TERMINAL_ORDER_STATUSES:
                item = HangingReservation(reservation_id=reservation.reservation_id,
                                          kind="terminal_order_not_released",
                                          status=reservation.status, order_id=reservation.order_id,
                                          order_status=order_status)
                hanging.append(item)
                if self._release(reservation, "hanging:terminal_order_not_released", errors):
                    hanging_released.append(reservation.reservation_id)
            elif order_status in LIVE_ORDER_STATUSES:
                # unknown и живая заявка не трогаются до сверки.
                skipped.append(reservation.reservation_id)
            else:
                skipped.append(reservation.reservation_id)

        report = ReservationLifecycleReport(
            as_of=current, expired_released=tuple(expired),
            hanging_released=tuple(hanging_released), hanging=tuple(hanging),
            skipped=tuple(skipped), errors=tuple(errors),
        )
        self.last_report = report
        return report

    def _run(self) -> None:
        while not self._stop.wait(self.interval_s):
            if not self._lease.valid():
                return
            try:
                self.sweep()
            except Exception:
                logger.exception("reservation lifecycle sweep failed")

    def start(self) -> bool:
        if self._thread is not None and self._thread.is_alive():
            return True
        if not self._lease.acquire():
            return False
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="finvex-reservation-lifecycle",
                                        daemon=True)
        self._thread.start()
        return True

    def stop(self, timeout: float = 2.0) -> bool:
        if not stop_worker(self._stop, self._thread, timeout):
            return False
        self._thread = None
        self._lease.release()
        return True
