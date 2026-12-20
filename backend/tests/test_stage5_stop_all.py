"""Этап 5, шаг 4: операторская остановка выполнения всех агентов."""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime

import pytest

from finvex.core.models import MSK
from finvex.core.portfolio import BrokerError, PortfolioLimits, ReservationGate, ReservationRejected
from finvex.execution.broker_paper import PaperBrokerAdapter
from finvex.execution.portfolio_paper import PaperPortfolioAdapter
from finvex.gateway.clock import DemoClock
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.gateway import Gateway
from finvex.gateway.prices import StaticPriceSource
from finvex.gateway.stop_all import StopAllAgentsService
from finvex.storage.db import Database
from tests.test_stage5_ports import reservation
from tests.test_stage5_reconcile import _order


def _stack(tmp_path):
    clock = DemoClock(datetime(2026, 10, 21, 12, 0, tzinfo=MSK))
    gateway = Gateway(tmp_path, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}),
                      clock=clock)
    gate = ReservationGate()
    db = Database(tmp_path / "stage5.db")
    portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=100_000.0,
                                      limits=PortfolioLimits(max_notional=100_000.0),
                                      prices={"SBER": 100.0}, clock=clock, gate=gate)
    broker = PaperBrokerAdapter(db, account_id="acc", portfolio=portfolio, clock=clock,
                                gate=gate)
    portfolio.attach_broker(broker)
    return clock, gateway, gate, db, portfolio, broker


def test_stop_all_blocks_submit_cancels_open_orders_and_keeps_positions(tmp_path):
    clock, gateway, gate, db, portfolio, broker = _stack(tmp_path)
    try:
        portfolio.reserve(reservation("open-res", notional=None))
        open_ack = broker.submit(_order("open-order", idem="open-idem",
                                         reservation_id="open-res"))
        portfolio.reserve(reservation("filled-res", notional=None))
        filled_ack = broker.submit(_order("filled-order", idem="filled-idem",
                                           reservation_id="filled-res"))
        broker.simulate_fill(filled_ack.broker_ref)
        portfolio.reserve(reservation("after-res", notional=None))
        before_positions = portfolio.snapshot("acc").positions

        service = StopAllAgentsService(gateway, broker, gate, account_id="acc", clock=clock)
        report = service.stop("плановая остановка", policy="open_only")
        assert report.cancelled_orders == ("open-order",)
        assert report.gate_stopped_before is False
        assert report.gate_stopped_after is True
        assert gate.agents_stopped is True
        assert broker.order_by_id("open-order").status == "cancelled"
        assert broker.order_by_id("filled-order").status == "filled"
        assert portfolio.snapshot("acc").positions == before_positions
        assert gateway.rules["kill_switch"]["enabled"] is True

        # New submit is rejected, but the existing holding reservation is untouched.
        with pytest.raises(BrokerError) as exc:
            broker.submit(_order("after-stop", idem="after-stop", reservation_id="after-res"))
        assert exc.value.kind == "rejected"
        assert portfolio.get_reservation("after-res").status == "held"
        log = gateway.rule_audit_log()
        assert any(e.get("rule") == "stop_all_agents" and e.get("reason") == "плановая остановка"
                   and e.get("actor") == "оператор" for e in log)
        assert gateway.rule_audit_verify()["ok"] is True
    finally:
        db.close()


def test_stop_all_can_be_execution_only_without_kill_switch(tmp_path):
    clock, gateway, gate, db, portfolio, broker = _stack(tmp_path)
    try:
        portfolio.reserve(reservation("exec-only-res", notional=None))
        broker.submit(_order("exec-only-order", idem="exec-only-idem",
                             reservation_id="exec-only-res"))
        service = StopAllAgentsService(gateway, broker, gate, account_id="acc", clock=clock)
        report = service.stop("только исполнение", policy="open_only", set_kill_switch=False)
        assert report.cancelled_orders == ("exec-only-order",)
        assert gate.agents_stopped is True
        assert gateway.rules["kill_switch"]["enabled"] is False
        assert gateway.rule_audit_verify()["ok"] is True
    finally:
        db.close()


def test_stop_all_revokes_agents_and_cancels_pending_approvals(tmp_path):
    clock, gateway, gate, db, portfolio, broker = _stack(tmp_path)
    try:
        ag, _ = gateway.agents.create("stop-bot", "shadow")
        m = gateway.mandates.create("оператор", "остановка", {
            "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10,
            "max_orders_per_day": 5, "valid_from": clock().isoformat(),
            "valid_until": "2026-12-31T23:59:00+03:00", "agents": [ag.id],
            "require_approval": True,
        })
        m = gateway.mandates.activate(m["id"], "оператор")
        v = gateway.propose(ag, {
            "symbol": "SBER", "side": "buy", "quantity": 1,
            "rationale": "Задача для проверки остановки всех агентов", "confidence": 0.7,
            "mandate_id": m["id"], "client_id": "stop-card",
        })
        assert v["decision"] == "needs_approval"
        portfolio.reserve(replace(reservation("approval-res", notional=None),
                                  approval_id=v["approval_id"]))
        service = StopAllAgentsService(gateway, broker, gate, account_id="acc",
                                       portfolio=portfolio, clock=clock)
        report = service.stop("остановка всех", policy="none")
        assert ag.id in report.revoked_agents
        assert v["approval_id"] in report.cancelled_approvals
        assert "approval-res" in report.released_reservations
        assert portfolio.get_reservation("approval-res").status == "released"
        assert gateway.approvals.get(v["approval_id"])["status"] == "cancelled"
        assert gateway.agents.get(ag.id).revoked is True
        assert gateway.rule_audit_verify()["ok"] is True
    finally:
        db.close()


def test_stop_all_rejects_new_reservation_and_resume_reopens_gate(tmp_path):
    clock, gateway, gate, db, portfolio, broker = _stack(tmp_path)
    try:
        service = StopAllAgentsService(gateway, broker, gate, account_id="acc", clock=clock)
        service.stop("остановка", policy="none")
        with pytest.raises(ReservationRejected) as exc:
            portfolio.reserve(reservation("blocked-res", notional=None))
        assert exc.value.code == "agents_stopped"
        report = service.resume("проверка")
        assert report.gate_stopped_after is False
        assert gate.agents_stopped is False
        assert gateway.rules["kill_switch"]["enabled"] is True
        assert gateway.rule_audit_verify()["ok"] is True
    finally:
        db.close()
