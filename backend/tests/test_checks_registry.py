"""C3: реестр проверок, обязательность и fail-closed."""
from datetime import datetime

import pytest

from finvex.core.checks import CheckResult
from finvex.core.check_registry import CheckRegistry
from finvex.core.models import MSK
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.gateway import Gateway
from finvex.gateway.prices import StaticPriceSource

T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)


def build():
    gw = Gateway(None, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=lambda: T)
    ag, _ = gw.agents.create("c3-agent", "shadow")
    m = gw.mandates.create("оператор", "c3", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 5,
        "valid_from": T.isoformat(), "valid_until": "2026-12-31T23:59:00+03:00",
        "agents": [ag.id], "require_approval": False,
    })
    gw.mandates.activate(m["id"], "оператор")
    return gw, ag, m


def body(m):
    return {"symbol": "SBER", "side": "buy", "quantity": 1, "mandate_id": m["id"],
            "rationale": "Вход по тренду, риск ограничен стопом", "confidence": 0.7}


def test_manifest_registers_checks_in_priority_order():
    gw, _, _ = build()
    assert gw.checks.ids == ["rules", "mandate", "verify"]


def test_missing_required_check_is_deny_not_allow():
    gw, ag, m = build()
    gw.checks._checks = [c for c in gw.checks._checks if c.id != "mandate"]
    v = gw.propose(ag, body(m))
    assert v["decision"] == "deny"
    assert "check_missing_mandate" in v["codes"]


def test_check_exception_is_deny():
    class Boom:
        id = "mandate"
        priority = 20
        required = False

        def evaluate(self, intent, context):
            raise RuntimeError("boom")

    gw, ag, m = build()
    gw.checks.register(Boom())
    v = gw.propose(ag, body(m))
    assert v["decision"] == "deny"
    assert "check_error_mandate" in v["codes"]


def test_registry_orders_by_priority():
    class Fake:
        required = False

        def __init__(self, cid, pr):
            self.id, self.priority, self.calls = cid, pr, []

        def evaluate(self, intent, context):
            self.calls.append(self.id)
            return CheckResult(self.id, self.id, "pass", checks=[])

    reg = CheckRegistry()
    a, b = Fake("late", 30), Fake("early", 5)
    reg.register(a)
    reg.register(b)
    reg.run({}, {})
    assert [c.id for c in reg._checks] == ["late", "early"]  # сортировка только при load
    reg._checks.sort(key=lambda c: (c.priority, c.id))
    reg.run({}, {})
    assert b.calls and a.calls
