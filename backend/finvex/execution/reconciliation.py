"""Цикл сверки этапа 5: снимок брокера, заявки, исполнения и резервы.

Сервис никогда не отправляет заявку повторно. Он читает состояние брокера,
идемпотентно принимает исполнения, завершает unknown по уже существующему
broker_ref и записывает находки в общий прогон сверки.
"""
from __future__ import annotations

import logging
import threading
from datetime import datetime
from typing import Optional

from finvex.core.portfolio import (
    BrokerOrderState,
    ReconcileCycleResult,
    ReconcileFinding,
    StaleSnapshotError,
    UnknownResolution,
    as_utc,
    ensure_fresh_snapshot,
)
from finvex.core.background import BackgroundLease, stop_worker
from finvex.execution.stage5_common import (
    EPS,
    broker_fill_row,
    fill_to_dict,
    order_state_from_row,
)
from finvex.storage.repositories import BrokerFillRepository, OrderRepository, ReconcileRepository
from finvex.utils.time_utils import utcnow

TERMINAL = {"filled", "rejected", "failed", "cancelled", "expired"}
logger = logging.getLogger(__name__)


class ReconciliationService:
    def __init__(self, portfolio, broker, *, db=None, clock=None, actor: str = "system",
                 interval_s: float = 30.0, snapshot_max_age_s: float = 120.0) -> None:
        if interval_s <= 0:
            raise ValueError("interval_s должна быть > 0")
        if snapshot_max_age_s <= 0:
            raise ValueError("snapshot_max_age_s должна быть > 0")
        self.portfolio = portfolio
        self.broker = broker
        self.db = db if db is not None else getattr(portfolio, "db", None)
        self._orders = OrderRepository(self.db) if self.db is not None else None
        self._fills = BrokerFillRepository(self.db) if self.db is not None else None
        self._reconcile = ReconcileRepository(self.db) if self.db is not None else None
        self._clock = clock or utcnow
        self.actor = actor
        self.interval_s = float(interval_s)
        self.snapshot_max_age_s = float(snapshot_max_age_s)
        self._last_snapshot_version: dict[str, int] = {}
        self.last_snapshot = None
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._lease = BackgroundLease(
            f"reconcile:{getattr(portfolio, 'account_id', 'paper')}", self)

    def _now(self) -> datetime:
        return as_utc(self._clock())

    def _finding(self, kind: str, *, symbol: Optional[str] = None, expected: Optional[str] = None,
                 actual: Optional[str] = None, details: Optional[dict] = None,
                 now: Optional[datetime] = None, severity: str = "warning") -> ReconcileFinding:
        import uuid
        return ReconcileFinding(
            finding_id=f"finding-{uuid.uuid4().hex}", account_id=getattr(self.portfolio, "account_id", "paper"),
            kind=kind, symbol=symbol, expected=expected, actual=actual,
            details=details or {}, created_at=now or self._now(), severity=severity,
        )

    def _broker_name(self) -> str:
        return str(getattr(self.broker, "source", "broker"))

    @staticmethod
    def _fill_pair_conflicts(left, right) -> bool:
        return ((left.order_id or "") != (right.order_id or "")
                or (left.broker_ref or "") != (right.broker_ref or "")
                or left.symbol.upper() != right.symbol.upper()
                or left.side != right.side
                or abs(float(left.quantity) - float(right.quantity)) > EPS
                or abs(float(left.price) - float(right.price)) > EPS)

    @staticmethod
    def _fill_conflicts(existing: dict, fill) -> bool:
        if (existing.get("order_id") or "") != (fill.order_id or "") or \
                (existing.get("broker_ref") or "") != (fill.broker_ref or ""):
            return True
        if str(existing.get("symbol") or "").upper() != fill.symbol.upper() or \
                str(existing.get("side") or "") != fill.side:
            return True
        return abs(float(existing.get("quantity") or 0.0) - float(fill.quantity)) > EPS or \
            abs(float(existing.get("price") or 0.0) - float(fill.price)) > EPS

    def _local_orders(self, account_id: str) -> list[BrokerOrderState]:
        if self._orders is not None:
            return [order_state_from_row(row) for row in self._orders.list(account_id)]
        return list(self.portfolio.orders(account_id))

    @staticmethod
    def _matches(local: BrokerOrderState, broker_by_ref: dict, broker_by_id: dict):
        if local.broker_ref:
            candidates = broker_by_ref.get(local.broker_ref)
            if candidates:
                if len(candidates) == 1:
                    return candidates[0]
                return None
        return broker_by_id.get(local.order_id)

    @staticmethod
    def _remote_matches(local: BrokerOrderState, broker: BrokerOrderState) -> bool:
        return (local.broker_ref and local.broker_ref == broker.broker_ref) or local.order_id == broker.order_id

    def _update_local_order(self, order_id: str, fields: dict) -> None:
        if self._orders is not None:
            self._orders.update(order_id, fields)

    def _apply_broker_fill(self, fill, now: datetime) -> bool:
        if self._orders is None or self._fills is None:
            return False
        row = self._orders.get(fill.order_id)
        if row is None and fill.broker_ref:
            row = self._orders.get_by_broker_ref(fill.broker_ref)
        if row is None:
            return False
        state = order_state_from_row(row)
        fills = list(state.fills) + [fill]
        new_filled = state.filled_qty + float(fill.quantity)
        avg = ((state.avg_price or 0.0) * state.filled_qty + float(fill.quantity) * float(fill.price)) / new_filled
        status = "filled" if new_filled >= state.quantity - EPS else "partially_filled"
        self._orders.update(state.order_id, {
            "status": status, "filled_qty": new_filled, "avg_price": avg,
            "fills": [fill_to_dict(item) for item in fills], "updated_at": now,
        })
        apply_fill = getattr(self.portfolio, "apply_fill", None)
        if apply_fill is not None:
            apply_fill(fill.symbol, fill.side, fill.quantity, fill.price)
        return True

    def run(self, account_id: Optional[str] = None) -> ReconcileCycleResult:
        account = account_id or getattr(self.portfolio, "account_id", "paper")
        if self.db is not None:
            with self.db.transaction():
                return self._run(account)
        return self._run(account)

    def run_once(self, account_id: Optional[str] = None) -> ReconcileCycleResult:
        return self.run(account_id)

    def _run_forever(self) -> None:
        while not self._stop.wait(self.interval_s):
            if not self._lease.valid():
                return
            try:
                self.run()
            except Exception:
                logger.exception("reconciliation cycle failed")

    def start(self) -> bool:
        if self._thread is not None and self._thread.is_alive():
            return True
        if not self._lease.acquire():
            return False
        self._stop.clear()
        self._thread = threading.Thread(target=self._run_forever, name="finvex-reconciliation",
                                        daemon=True)
        self._thread.start()
        return True

    def stop(self, timeout: float = 2.0) -> bool:
        if not stop_worker(self._stop, self._thread, timeout):
            return False
        self._thread = None
        self._lease.release()
        return True

    def _run(self, account_id: str) -> ReconcileCycleResult:
        now = self._now()
        snapshot = self.broker.snapshot(account_id)
        if snapshot.account_id != account_id:
            raise StaleSnapshotError("stale_snapshot", "снимок относится к другому счёту")
        ensure_fresh_snapshot(snapshot, now, max_age_s=self.snapshot_max_age_s,
                              min_version=self._last_snapshot_version.get(account_id))
        self.last_snapshot = snapshot
        local_orders = self._local_orders(account_id)
        broker_orders = list(self.broker.orders(account_id))
        broker_fills = list(self.broker.fills(account_id))
        findings: list[ReconcileFinding] = []
        resolutions: list[UnknownResolution] = []
        ingested: list[str] = []
        duplicates: list[str] = []
        conflicted_orders: set[str] = set()

        broker_by_id = {state.order_id: state for state in broker_orders}
        broker_by_ref: dict[str, list[BrokerOrderState]] = {}
        for state in broker_orders:
            if state.broker_ref:
                broker_by_ref.setdefault(state.broker_ref, []).append(state)
        local_by_id = {state.order_id: state for state in local_orders}
        unknown_before = {state.order_id for state in local_orders if state.status == "unknown"}

        for local in local_orders:
            remote = self._matches(local, broker_by_ref, broker_by_id)
            if remote is None:
                findings.append(self._finding(
                    "order_mismatch", symbol=local.symbol, expected=local.order_id,
                    actual="broker order missing",
                    details={"order_id": local.order_id, "local_status": local.status,
                             "reason": "broker_order_missing"}, now=now,
                ))
                continue
            if local.status != remote.status or abs(local.filled_qty - remote.filled_qty) > EPS:
                details = {"order_id": local.order_id, "local_filled": local.filled_qty,
                           "broker_filled": remote.filled_qty,
                           "broker_ref": remote.broker_ref}
                if local.status == "unknown" and remote.status in TERMINAL:
                    details["resolution"] = remote.status
                findings.append(self._finding(
                    "order_mismatch", symbol=local.symbol, expected=local.status, actual=remote.status,
                    details=details, now=now,
                ))
        for remote in broker_orders:
            if not any(self._remote_matches(local, remote) for local in local_orders):
                findings.append(self._finding(
                    "order_mismatch", symbol=remote.symbol, expected="local order missing",
                    actual=remote.status,
                    details={"order_id": remote.order_id, "broker_ref": remote.broker_ref,
                             "reason": "local_order_missing"}, now=now, severity="critical",
                ))

        broker_name = self._broker_name()
        local_rows = self._fills.list(account_id) if self._fills is not None else []
        local_table = {(row["broker"], row["fill_id"]): row for row in local_rows}
        order_fill_ids = {fill.fill_id for state in local_orders for fill in state.fills}
        local_fill_ids = set(order_fill_ids) | {
            row["fill_id"] for row in local_rows if row["broker"] == broker_name}
        broker_fill_ids = {fill.fill_id for fill in broker_fills}
        for fill_id in sorted(local_fill_ids - broker_fill_ids):
            findings.append(self._finding(
                "execution_mismatch", expected=fill_id, actual="broker fill missing",
                details={"fill_id": fill_id, "reason": "broker_fill_missing"}, now=now,
            ))

        batch_first: dict[str, object] = {}
        batch_conflicts: set[str] = set()
        for fill in broker_fills:
            previous = batch_first.get(fill.fill_id)
            if previous is None:
                batch_first[fill.fill_id] = fill
            elif (fill.fill_id not in batch_conflicts
                  and self._fill_pair_conflicts(previous, fill)):
                batch_conflicts.add(fill.fill_id)
                conflicted_orders.add(fill.order_id)
                findings.append(self._finding(
                    "execution_mismatch", symbol=fill.symbol,
                    expected="same fill_id replay", actual=fill.fill_id,
                    details={"reason": "fill_conflict", "scope": "batch",
                             "broker": broker_name, "account_id": account_id,
                             "fill_id": fill.fill_id,
                             "existing": {"order_id": previous.order_id,
                                          "quantity": previous.quantity,
                                          "price": previous.price},
                             "incoming": {"order_id": fill.order_id,
                                          "quantity": fill.quantity,
                                          "price": fill.price}},
                    now=now, severity="critical",
                ))

        seen_fills: dict[str, object] = {}
        for fill in broker_fills:
            if fill.fill_id in batch_conflicts:
                continue
            previous = seen_fills.get(fill.fill_id)
            if previous is not None:
                duplicates.append(fill.fill_id)
                continue
            seen_fills[fill.fill_id] = fill
            key = (broker_name, fill.fill_id)
            existing = local_table.get(key)
            if existing is not None:
                if self._fill_conflicts(existing, fill):
                    conflicted_orders.add(fill.order_id or (existing.get("order_id") or ""))
                    findings.append(self._finding(
                        "execution_mismatch", symbol=fill.symbol,
                        expected=str(existing.get("fill_id")), actual=fill.fill_id,
                        details={"reason": "fill_conflict", "broker": broker_name,
                                 "account_id": account_id, "fill_id": fill.fill_id,
                                 "existing": {k: existing.get(k) for k in (
                                     "broker_ref", "order_id", "symbol", "side", "quantity", "price")},
                                 "incoming": {"broker_ref": fill.broker_ref, "order_id": fill.order_id,
                                              "symbol": fill.symbol, "side": fill.side,
                                              "quantity": fill.quantity, "price": fill.price}},
                        now=now, severity="critical",
                    ))
                else:
                    duplicates.append(fill.fill_id)
                continue
            if fill.fill_id in order_fill_ids:
                duplicates.append(fill.fill_id)
                if self._fills is not None and self._fills.get(
                        broker_name, account_id, fill.fill_id) is None:
                    self._fills.insert_if_absent(broker_fill_row(
                        fill, broker=broker_name, received_at=now))
                continue
            if self._orders is None:
                continue
            row = self._orders.get(fill.order_id) or (
                self._orders.get_by_broker_ref(fill.broker_ref) if fill.broker_ref else None)
            if row is None:
                findings.append(self._finding(
                    "execution_mismatch", symbol=fill.symbol, expected="local order missing",
                    actual=fill.fill_id,
                    details={"fill_id": fill.fill_id, "order_id": fill.order_id,
                             "broker_ref": fill.broker_ref, "reason": "local_order_missing"}, now=now,
                    severity="critical",
                ))
                continue
            if self._fills is None or not self._fills.insert_if_absent(broker_fill_row(
                    fill, broker=broker_name, received_at=now)):
                duplicates.append(fill.fill_id)
                continue
            self._apply_broker_fill(fill, now)
            local_fill_ids.add(fill.fill_id)
            ingested.append(fill.fill_id)
            findings.append(self._finding(
                "execution_mismatch", symbol=fill.symbol, expected="not locally recorded",
                actual=fill.fill_id,
                details={"fill_id": fill.fill_id, "order_id": fill.order_id,
                         "quantity": fill.quantity, "price": fill.price,
                         "reason": "broker_fill_missing"}, now=now,
            ))

        if self._orders is not None:
            for local in local_orders:
                if local.order_id not in unknown_before:
                    continue
                if local.order_id in conflicted_orders:
                    continue
                remote = self._matches(local, broker_by_ref, broker_by_id)
                if remote is None or remote.status not in TERMINAL:
                    continue
                target = remote.status
                row = self._orders.get(local.order_id)
                if row is None:
                    continue
                current = order_state_from_row(row)
                if current.status != target:
                    self._orders.update(local.order_id, {"status": target,
                                                         "reason": f"reconcile: {remote.reason or target}",
                                                         "updated_at": now})
                reservation_status = None
                if target in ("rejected", "failed", "cancelled", "expired") and local.reservation_id:
                    try:
                        reservation = self.portfolio.release(local.reservation_id,
                                                             f"reconcile:{target}", actor=self.actor)
                        reservation_status = reservation.status
                    except Exception as exc:
                        findings.append(self._finding(
                            "order_mismatch", symbol=local.symbol, expected=local.reservation_id,
                            actual=f"release failed: {exc}",
                            details={"order_id": local.order_id,
                                     "reason": "reservation_release_failed"}, now=now,
                        ))
                resolutions.append(UnknownResolution(
                    order_id=local.order_id, broker_ref=remote.broker_ref or local.broker_ref,
                    from_status="unknown", to_status=target, reservation_id=local.reservation_id,
                    reservation_status=reservation_status,
                ))

        result = self.portfolio.reconcile_projection(
            snapshot, extra_findings=tuple(findings))
        self._last_snapshot_version[account_id] = max(
            int(snapshot.version), self._last_snapshot_version.get(account_id, 0))
        return ReconcileCycleResult(
            account_id=account_id, run_id=result.run_id,
            findings=tuple(result.discrepancies), resolved_unknown=tuple(resolutions),
            ingested_fills=tuple(ingested), duplicate_fills=tuple(duplicates),
        )
