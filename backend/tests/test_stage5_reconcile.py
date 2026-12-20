"""Этап 5, шаг 3: сверка, unknown, исполнения и real-fake."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest

from finvex.core.portfolio import (
    BrokerError,
    BrokerOrder,
    BrokerSnapshot,
    PortfolioLimits,
    ReservationGate,
)
from finvex.core.ports import BrokerPort, PortfolioPort
from finvex.execution.broker_demo import DemoBrokerAdapter
from finvex.execution.broker_paper import PaperBrokerAdapter
from finvex.execution.broker_real_fake import RealFakeBrokerAdapter
from finvex.execution.portfolio_demo import DemoPortfolioAdapter
from finvex.execution.portfolio_paper import PaperPortfolioAdapter
from finvex.execution.reconciliation import ReconciliationService
from finvex.storage.db import Database
from finvex.storage.repositories import BrokerFillRepository, ReconcileRepository
from tests.test_stage5_ports import reservation

NOW = datetime(2026, 10, 21, 9, 0, tzinfo=timezone.utc)


def _clock():
    return NOW


def _order(order_id: str, *, idem: str, reservation_id: str) -> BrokerOrder:
    return BrokerOrder(order_id=order_id, account_id="acc", symbol="SBER", side="buy",
                       quantity=1.0, idempotency_key=idem, reference_price=100.0,
                       reservation_id=reservation_id)


def _stack(source, tmp_path, *, gate=None, **broker_kwargs):
    close = None
    if source == "demo":
        portfolio = DemoPortfolioAdapter(account_id="acc", cash=100_000.0,
                                         limits=PortfolioLimits(max_notional=100_000.0),
                                         prices={"SBER": 100.0}, clock=_clock, gate=gate)
        broker = DemoBrokerAdapter(account_id="acc", portfolio=portfolio, clock=_clock,
                                   gate=gate, **broker_kwargs)
    else:
        db = Database(tmp_path / f"contract-{uuid.uuid4().hex}.db")
        portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=100_000.0,
                                          limits=PortfolioLimits(max_notional=100_000.0),
                                          prices={"SBER": 100.0}, clock=_clock, gate=gate)
        cls = RealFakeBrokerAdapter if source == "real-fake" else PaperBrokerAdapter
        broker = cls(db, account_id="acc", portfolio=portfolio, clock=_clock,
                     gate=gate, **broker_kwargs)
        close = db.close
    portfolio.attach_broker(broker)
    return portfolio, broker, close


@pytest.mark.parametrize("source", ["demo", "paper", "real-fake"])
def test_broker_contract_sources(source, tmp_path):
    portfolio, broker, close = _stack(source, tmp_path)
    try:
        assert isinstance(portfolio, PortfolioPort)
        assert isinstance(broker, BrokerPort)
        portfolio.reserve(reservation("probe-res", notional=None))
        assert portfolio.consume("probe-res", "probe-order").status == "consumed"
        assert portfolio.consume("probe-res", "probe-order").status == "consumed"
        assert portfolio.release("probe-res", "done").status == "released"
        portfolio.reserve(reservation("contract-res", notional=None))
        ack = broker.submit(_order("contract-order", idem="contract-idem",
                                   reservation_id="contract-res"))
        assert ack.status == "ack"
        assert broker.submit(_order("contract-order", idem="contract-idem",
                                    reservation_id="contract-res")).broker_ref == ack.broker_ref
        assert broker.order_by_id("contract-order").status == "open"
        assert [o.order_id for o in broker.orders("acc")] == ["contract-order"]
        snap = broker.snapshot("acc")
        assert isinstance(snap, BrokerSnapshot)
        assert snap.version >= 1
        assert broker.simulate_fill(ack.broker_ref).status == "filled"
        assert portfolio.snapshot("acc").positions == {"SBER": 1.0}
        assert broker.fills("acc")
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper", "real-fake"])
def test_broker_submit_is_blocked_by_kill_switch_and_pause(source, tmp_path):
    gate = ReservationGate()
    portfolio, broker, close = _stack(source, tmp_path, gate=gate)
    try:
        portfolio.reserve(reservation("gate-res", notional=None))
        gate.kill_switch = True
        with pytest.raises(BrokerError) as exc:
            broker.submit(_order("blocked-kill", idem="blocked-kill",
                                 reservation_id="gate-res"))
        assert exc.value.kind == "rejected"
        assert portfolio.get_reservation("gate-res").status == "held"
        assert broker.orders("acc") == []
        gate.kill_switch = False
        gate.paused = True
        with pytest.raises(BrokerError):
            broker.submit(_order("blocked-pause", idem="blocked-pause",
                                 reservation_id="gate-res"))
        assert portfolio.get_reservation("gate-res").status == "held"
        gate.paused = False
        assert broker.submit(_order("after-gate", idem="after-gate",
                                    reservation_id="gate-res")).status == "ack"
    finally:
        if close:
            close()


def _local_and_source(tmp_path, *, lost=True, duplicate_fills=False):
    local_db = Database(tmp_path / "local.db")
    local_portfolio = PaperPortfolioAdapter(local_db, account_id="acc", cash=100_000.0,
                                            limits=PortfolioLimits(max_notional=100_000.0),
                                            prices={"SBER": 100.0}, clock=_clock)
    local_broker = PaperBrokerAdapter(local_db, account_id="acc", portfolio=local_portfolio,
                                      clock=_clock, unknown_idempotency_keys={"idem"})
    local_portfolio.attach_broker(local_broker)

    source_db = Database(tmp_path / "source.db")
    source_portfolio = PaperPortfolioAdapter(source_db, account_id="acc", cash=100_000.0,
                                             limits=PortfolioLimits(max_notional=100_000.0),
                                             prices={"SBER": 100.0}, clock=_clock)
    source_broker = RealFakeBrokerAdapter(
        source_db, account_id="acc", portfolio=source_portfolio, clock=_clock,
        lost_response_keys={"idem"} if lost else set(),
        duplicate_fills=duplicate_fills,
    )
    source_portfolio.attach_broker(source_broker)
    return local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker


def _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, order_id):
    local_portfolio.reserve(reservation("local-res", notional=None))
    source_portfolio.reserve(reservation("source-res", notional=None))
    local_broker.submit(_order(order_id, idem="idem", reservation_id="local-res"))
    source_broker.submit(_order(order_id, idem="idem", reservation_id="source-res"))


def test_reconcile_resolves_unknown_filled_and_ingests_fill_idempotently(tmp_path):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path, duplicate_fills=True)
    try:
        _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, "order-fill")
        source_broker.settle_unknown("order-fill", "filled", price=100.0)
        calls = []
        source_broker.submit = lambda order: calls.append(order)  # type: ignore[method-assign]

        service = ReconciliationService(local_portfolio, source_broker, clock=_clock)
        first = service.run("acc")
        assert calls == []
        assert local_portfolio.get_reservation("local-res").status == "consumed"
        local_order = next(o for o in local_portfolio.orders("acc") if o.order_id == "order-fill")
        assert local_order.status == "filled"
        assert local_portfolio.snapshot("acc").positions == {"SBER": 1.0}
        assert local_portfolio.snapshot("acc").cash == 99_900.0
        assert first.resolved_unknown and first.resolved_unknown[0].to_status == "filled"
        assert first.ingested_fills
        kinds = {finding.kind for finding in first.findings}
        assert "order_mismatch" in kinds
        assert "execution_mismatch" in kinds
        stored = ReconcileRepository(local_db).findings("acc")
        assert stored and {"order_mismatch", "execution_mismatch"} <= {row["kind"] for row in stored}

        second = service.run("acc")
        assert second.resolved_unknown == ()
        assert second.ingested_fills == ()
        assert second.duplicate_fills
        assert len(BrokerFillRepository(local_db).list("acc")) == 1
        assert local_portfolio.snapshot("acc").positions == {"SBER": 1.0}
        assert local_portfolio.verify_journal().ok
    finally:
        local_db.close()
        source_db.close()


@pytest.mark.parametrize("outcome", ["rejected", "failed", "cancelled"])
def test_reconcile_resolves_unknown_failed_and_releases_reservation(tmp_path, outcome):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    try:
        _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, "order-fail")
        source_broker.settle_unknown("order-fail", outcome)
        result = ReconciliationService(local_portfolio, source_broker, clock=_clock).run("acc")
        assert local_portfolio.get_reservation("local-res").status == "released"
        local_order = next(o for o in local_portfolio.orders("acc") if o.order_id == "order-fail")
        assert local_order.status == outcome
        assert result.resolved_unknown[0].to_status == outcome
        assert result.resolved_unknown[0].reservation_status == "released"
        journal = local_portfolio.journal_entries()
        assert journal[-1].actor == "system"
        assert journal[-1].reason == f"reconcile:{outcome}"
        assert local_portfolio.verify_journal().ok
    finally:
        local_db.close()
        source_db.close()


def test_reconcile_does_not_execute_partial_unknown(tmp_path):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    try:
        _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, "order-part")
        source_broker.settle_unknown("order-part", "partial", quantity=0.4, price=100.0)
        result = ReconciliationService(local_portfolio, source_broker, clock=_clock).run("acc")
        local_order = next(o for o in local_portfolio.orders("acc") if o.order_id == "order-part")
        assert local_order.status == "partially_filled"
        assert local_order.filled_qty == pytest.approx(0.4)
        assert local_order.status != "filled"
        assert local_portfolio.get_reservation("local-res").status == "consumed"
        assert result.resolved_unknown == ()
        assert local_portfolio.snapshot("acc").positions == {"SBER": pytest.approx(0.4)}
    finally:
        local_db.close()
        source_db.close()


def test_reconcile_keeps_unknown_when_broker_is_unknown(tmp_path):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    try:
        _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, "order-unk")
        result = ReconciliationService(local_portfolio, source_broker, clock=_clock).run("acc")
        local_order = next(o for o in local_portfolio.orders("acc") if o.order_id == "order-unk")
        assert local_order.status == "unknown"
        assert local_portfolio.get_reservation("local-res").status == "consumed"
        assert result.resolved_unknown == ()
    finally:
        local_db.close()
        source_db.close()


def test_reconcile_fill_is_atomic_on_portfolio_failure(tmp_path, monkeypatch):
    local_db, local_portfolio, local_broker, source_db, source_portfolio, source_broker = \
        _local_and_source(tmp_path)
    try:
        _submit_both(local_portfolio, local_broker, source_portfolio, source_broker, "order-atomic")
        source_broker.settle_unknown("order-atomic", "filled", price=100.0)

        def boom(*args, **kwargs):
            raise RuntimeError("portfolio apply failed")

        monkeypatch.setattr(local_portfolio, "apply_fill", boom)
        with pytest.raises(RuntimeError):
            ReconciliationService(local_portfolio, source_broker, clock=_clock).run("acc")
        assert BrokerFillRepository(local_db).list("acc") == []
        local_order = next(o for o in local_portfolio.orders("acc") if o.order_id == "order-atomic")
        assert local_order.status == "unknown" and local_order.filled_qty == 0.0
        assert local_portfolio.snapshot("acc").positions == {}
    finally:
        local_db.close()
        source_db.close()


def test_reconcile_classifies_position_and_cash_findings(tmp_path):
    local_db = Database(tmp_path / "local-pos.db")
    local_portfolio = PaperPortfolioAdapter(local_db, account_id="acc", cash=1000.0,
                                            positions={"SBER": 1.0},
                                            limits=PortfolioLimits(max_notional=100_000.0),
                                            prices={"SBER": 100.0}, clock=_clock)
    source_db = Database(tmp_path / "source-pos.db")
    source_portfolio = PaperPortfolioAdapter(source_db, account_id="acc", cash=900.0,
                                             positions={"SBER": 2.0},
                                             limits=PortfolioLimits(max_notional=100_000.0),
                                             prices={"SBER": 100.0}, clock=_clock)
    source_broker = RealFakeBrokerAdapter(source_db, account_id="acc", portfolio=source_portfolio,
                                          clock=_clock)
    try:
        result = ReconciliationService(local_portfolio, source_broker, clock=_clock).run("acc")
        kinds = {finding.kind for finding in result.findings}
        assert {"position_mismatch", "cash_mismatch"} <= kinds
        assert local_portfolio.snapshot("acc").positions == {"SBER": 2.0}
        assert local_portfolio.snapshot("acc").cash == 900.0
        assert ReconcileRepository(local_db).findings("acc")
    finally:
        local_db.close()
        source_db.close()


def test_real_fake_lost_response_duplicates_and_delay(tmp_path):
    slept: list[float] = []
    portfolio, broker, close = _stack("real-fake", tmp_path, latency_s=0.5,
                                      sleep=lambda seconds: slept.append(seconds),
                                      duplicate_fills=True, lost_response_keys={"lost"})
    try:
        portfolio.reserve(reservation("rf-lost", notional=None))
        ack = broker.submit(_order("rf-lost-order", idem="lost", reservation_id="rf-lost"))
        assert ack.status == "unknown"
        assert slept == [0.5]
        broker.settle_unknown("rf-lost-order", "filled", price=100.0)
        assert len(broker.fills("acc")) == 2
        assert broker.fills("acc")[0].fill_id == broker.fills("acc")[1].fill_id
        assert broker.snapshot("acc").positions == {"SBER": 1.0}
    finally:
        if close:
            close()
