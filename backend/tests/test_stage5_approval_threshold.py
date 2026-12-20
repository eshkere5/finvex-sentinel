"""Этап 5, шаг 4: порог approval_above_notional."""
from __future__ import annotations

import copy
from datetime import datetime

import pytest

from finvex.core.models import MSK
from finvex.gateway.clock import DemoClock
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.gateway import Gateway
from finvex.gateway.prices import StaticPriceSource

T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)


def mk(demo=True):
    clock = DemoClock(T)
    gw = Gateway(None, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=clock)
    gw.demo = demo
    rules = copy.deepcopy(gw.rules)
    rules["cooldown"]["enabled"] = False
    gw.set_rules(rules)
    ag, _ = gw.agents.create("threshold-bot", "shadow")
    return gw, clock, ag


def intent(quantity=5, **kw):
    base = dict(symbol="SBER", side="buy", quantity=quantity,
                rationale="Проверка порога суммы согласования на сделке", confidence=0.7)
    base.update(kw)
    return base


def mandate(gw, clock, ag, **changes):
    structure = {"symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10,
                 "max_orders_per_day": 10, "valid_from": clock().isoformat(),
                 "valid_until": "2026-12-31T23:59:00+03:00", "agents": [ag.id],
                 "require_approval": False}
    structure.update(changes)
    created = gw.mandates.create("оператор", "Проверка порога согласования", structure)
    return gw.mandates.activate(created["id"], "оператор")


def test_mandate_threshold_boundary_needs_approval_at_equal_notional():
    gw, clock, ag = mk()
    m = mandate(gw, clock, ag, approval_above_notional=1500)
    below = gw.propose(ag, intent(4, mandate_id=m["id"], client_id="below"))
    assert below["decision"] == "allow" and below["approval_id"] == ""
    equal = gw.propose(ag, intent(5, mandate_id=m["id"], client_id="equal"))
    assert equal["decision"] == "needs_approval"
    assert "approval_above_notional" in equal["codes"]
    assert equal["approval_id"]
    assert gw.approval_card(equal["approval_id"])["status"] == "awaiting_approval"
    assert gw.replay_verdict(equal["id"])["matches"] is True
    above = gw.propose(ag, intent(6, mandate_id=m["id"], client_id="above"))
    assert above["decision"] == "needs_approval"
    assert above["approval_id"]


def test_rule_threshold_works_without_mandate():
    gw, clock, ag = mk()
    rules = copy.deepcopy(gw.rules)
    rules["approval_above_notional"] = {"enabled": True, "value": 1500}
    gw.set_rules(rules)
    below = gw.propose(ag, intent(4, client_id="rule-below"))
    assert below["decision"] == "allow"
    equal = gw.propose(ag, intent(5, client_id="rule-equal"))
    assert equal["decision"] == "needs_approval"
    assert "approval_above_notional" in equal["codes"]
    assert equal["approval_id"]


def test_auto_mode_cannot_bypass_threshold():
    gw, clock, ag = mk()
    m = mandate(gw, clock, ag, approval_above_notional=1500, approval_mode="auto")
    result = gw.propose(ag, intent(5, mandate_id=m["id"], client_id="auto-mode"))
    assert result["decision"] == "needs_approval"
    assert result["approval_id"]


def test_threshold_without_price_fails_closed():
    from types import SimpleNamespace

    gw, _, _ = mk()
    probe = SimpleNamespace(order_type="market", limit_price=None, quantity=5)
    info = Gateway._approval_threshold({}, {"approval_above_notional": 100}, probe, {})
    assert info is not None
    assert info["triggered"] is True
    assert info["reason"] == "no_price"


def test_kill_switch_denies_before_threshold():
    gw, clock, ag = mk()
    m = mandate(gw, clock, ag, approval_above_notional=1500)
    rules = copy.deepcopy(gw.rules)
    rules["kill_switch"]["enabled"] = True
    gw.set_rules(rules)
    result = gw.propose(ag, intent(5, mandate_id=m["id"], client_id="killed"))
    assert result["decision"] == "deny"
    assert result["approval_id"] == ""


def test_paused_agent_defers_threshold_approval_until_resume():
    gw, clock, ag = mk(demo=True)
    m = mandate(gw, clock, ag, approval_above_notional=1500)
    result = gw.propose(ag, intent(5, mandate_id=m["id"], client_id="paused"))
    assert result["decision"] == "needs_approval"
    gw.set_agent_revoked(ag.id, True)
    card = gw.approve_approval(result["approval_id"], "оператор")
    assert card["status"] == "approved"
    assert "приостановлен" in card["execution_note"]
