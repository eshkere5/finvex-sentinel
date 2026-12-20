"""Этап 5, шаг 4: закрытие ревью #9 и расширение real-fake."""
from __future__ import annotations

from dataclasses import replace
from datetime import timedelta

import pytest

from finvex.core.portfolio import BrokerFill, BrokerSnapshot, StaleSnapshotError, ensure_fresh_snapshot
from finvex.execution.broker_real_fake import RealFakeBrokerAdapter
from finvex.execution.reconciliation import ReconciliationService
from finvex.execution.stage5_common import broker_fill_row
from finvex.storage.repositories import BrokerFillRepository, ReconcileRepository
from tests.test_stage5_ports import reservation
from tests.test_stage5_reconcile import (
    NOW,
    _local_and_source,
    _order,
    _stack,
    _submit_both,
)


def test_reconcile_rejects_stale_snapshot_without_side_effects(tmp_path):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    try:
        _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, "stale-order")
        source_broker.settle_unknown("stale-order", "filled", price=100.0)
        late = NOW + timedelta(seconds=121)
        with pytest.raises(StaleSnapshotError):
            ReconciliationService(local_portfolio, source_broker, clock=lambda: late,
                                  snapshot_max_age_s=120).run("acc")
        assert BrokerFillRepository(local_db).list("acc") == []
        local_order = next(o for o in local_portfolio.orders("acc") if o.order_id == "stale-order")
        assert local_order.status == "unknown"
        assert local_portfolio.snapshot("acc").positions == {}
    finally:
        local_db.close()
        source_db.close()


def test_fresh_snapshot_checks_stale_flag_and_version():
    snapshot = BrokerSnapshot(account_id="acc", positions={}, cash=1000.0, equity=1000.0,
                              as_of=NOW, source="test", version=1, open_orders=(), stale=False)
    ensure_fresh_snapshot(snapshot, NOW, max_age_s=120)
    with pytest.raises(StaleSnapshotError):
        ensure_fresh_snapshot(replace(snapshot, stale=True), NOW)
    with pytest.raises(StaleSnapshotError):
        ensure_fresh_snapshot(snapshot, NOW + timedelta(seconds=121), max_age_s=120)
    with pytest.raises(StaleSnapshotError):
        ensure_fresh_snapshot(snapshot, NOW, min_version=2)


def test_broker_order_without_local_record_is_critical_and_not_cancelled(tmp_path):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    try:
        source_portfolio.reserve(reservation("source-res", notional=None))
        source_broker.submit(_order("remote-only", idem="idem", reservation_id="source-res"))
        result = ReconciliationService(local_portfolio, source_broker, clock=lambda: NOW).run("acc")
        finding = next(f for f in result.findings
                       if f.kind == "order_mismatch" and f.details.get("reason") == "local_order_missing")
        assert finding.severity == "critical"
        assert source_broker.order_by_id("remote-only").status == "unknown"
        stored = next(row for row in ReconcileRepository(local_db).findings("acc")
                      if row["severity"] == "critical")
        assert stored["kind"] == "order_mismatch"
    finally:
        local_db.close()
        source_db.close()


def test_fill_id_is_scoped_to_broker_and_account(tmp_path):
    from finvex.storage.db import Database

    db = Database(tmp_path / "fills.db")
    try:
        repo = BrokerFillRepository(db)
        fill = BrokerFill(fill_id="same-fill", broker_ref="ref", order_id="order", account_id="acc",
                          symbol="SBER", side="buy", quantity=1.0, price=100.0, ts=NOW)
        assert repo.insert_if_absent(broker_fill_row(fill, broker="paper", received_at=NOW))
        assert repo.insert_if_absent(broker_fill_row(fill, broker="real-fake", received_at=NOW))
        assert len(repo.list("acc")) == 2
        assert repo.get("paper", "acc", "same-fill")["broker"] == "paper"
        assert not repo.insert_if_absent(broker_fill_row(fill, broker="paper", received_at=NOW))
    finally:
        db.close()


def test_fill_conflict_with_same_id_is_critical_finding_not_reapply(tmp_path):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    try:
        _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, "conflict-order")
        source_broker.settle_unknown("conflict-order", "filled", price=100.0)
        service = ReconciliationService(local_portfolio, source_broker, clock=lambda: NOW)
        first = service.run("acc")
        assert first.ingested_fills
        fill_id = first.ingested_fills[0]
        source_broker.amend_fill(fill_id, price=101.0)
        second = service.run("acc")
        conflict = next(f for f in second.findings
                        if f.kind == "execution_mismatch" and f.details.get("reason") == "fill_conflict")
        assert conflict.severity == "critical"
        row = BrokerFillRepository(local_db).get("real-fake", "acc", fill_id)
        assert row["price"] == 100.0
        assert local_portfolio.snapshot("acc").positions == {"SBER": 1.0}
        assert len(BrokerFillRepository(local_db).list("acc")) == 1
    finally:
        local_db.close()
        source_db.close()


def test_fill_conflict_inside_batch_is_critical_and_not_ingested(tmp_path, monkeypatch):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    try:
        _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, "batch-conflict")
        source_broker.settle_unknown("batch-conflict", "filled", price=100.0)
        fill = source_broker.fills("acc")[0]
        monkeypatch.setattr(source_broker, "fills",
                            lambda account_id, since=None: [fill, replace(fill, price=101.0)])
        result = ReconciliationService(local_portfolio, source_broker, clock=lambda: NOW).run("acc")
        conflict = next(f for f in result.findings
                        if f.kind == "execution_mismatch" and f.details.get("reason") == "fill_conflict")
        assert conflict.severity == "critical"
        assert BrokerFillRepository(local_db).list("acc") == []
        local_order = next(o for o in local_portfolio.orders("acc") if o.order_id == "batch-conflict")
        assert local_order.status == "unknown"
    finally:
        local_db.close()
        source_db.close()


def test_background_cycles_are_single_and_fenced(tmp_path):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    first = ReconciliationService(local_portfolio, local_broker, clock=lambda: NOW, interval_s=60)
    second = ReconciliationService(local_portfolio, local_broker, clock=lambda: NOW, interval_s=60)
    try:
        assert first.start() is True
        assert second.start() is False
        old_token = first._lease.token
        first.stop()
        assert second.start() is True
        assert second._lease.token > old_token
        second.stop()
    finally:
        first.stop()
        second.stop()
        local_db.close()
        source_db.close()


def test_real_fake_order_unknown_cancel_correction_and_clock(tmp_path):
    portfolio, broker, close = _stack("real-fake", tmp_path)
    try:
        assert isinstance(broker, RealFakeBrokerAdapter)
        portfolio.reserve(reservation("rf-o1-res", notional=None))
        portfolio.reserve(reservation("rf-o2-res", notional=None))
        broker.submit(_order("rf-o1", idem="rf-e1", reservation_id="rf-o1-res"))
        broker.submit(_order("rf-o2", idem="rf-e2", reservation_id="rf-o2-res"))
        assert broker.submission_order() == ["rf-o1", "rf-o2"]
        broker.mark_unknown("rf-o1")
        assert broker.order_by_id("rf-o1").status == "unknown"
        broker.settle_unknown("rf-o1", "filled", price=100.0)
        fill_id = broker.fills("acc")[0].fill_id
        broker.amend_fill(fill_id, price=101.0)
        assert broker.fills("acc")[0].price == 101.0
        broker.cancel("paper:rf-o2")
        assert broker.order_by_id("rf-o2").status == "cancelled"
        broker.fill_after_cancel("rf-o2", price=100.0)
        assert broker._state(broker._orders.get("rf-o2")).status == "filled"
        assert broker.snapshot("acc").positions == {"SBER": 2.0}
        before = broker._now()
        broker.shift_clock(3600)
        assert broker._now() == before + timedelta(hours=1)
    finally:
        if close:
            close()
