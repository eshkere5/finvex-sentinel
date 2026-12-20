"""C1: эталонные вердикты eval-сценариев и replay.

База фиксирует поведение до архитектурных изменений C2+. Обновление:
FINVEX_UPDATE_BASELINE=1 pytest tests/test_verdict_baseline.py -q
"""
import json
import os
from datetime import datetime
from pathlib import Path

import pytest

from finvex.core.models import MSK
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.factory import DemoClock
from finvex.gateway.gateway import Gateway
from finvex.gateway.prices import StaticPriceSource

T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)
BASE = Path(__file__).parent / "fixtures" / "verdict_baseline.json"


def build():
    gw = Gateway(None, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=DemoClock(T))
    ag, _ = gw.agents.create("baseline-agent", "shadow")
    mandated, _ = gw.agents.create("baseline-mandate", "shadow")
    m = gw.mandates.create("оператор", "baseline", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 5,
        "valid_from": T.isoformat(), "valid_until": "2026-12-31T23:59:00+03:00",
        "agents": [mandated.id], "require_approval": True,
    })
    gw.mandates.activate(m["id"], "оператор")
    blocked = dict(gw.rules.get("blocked_symbols") or {})
    blocked["value"] = ["GAZP"]
    gw.set_rules({**gw.rules, "blocked_symbols": blocked})
    return gw, {"guard": ag, "mandate": mandated}, m


SCENARIOS = [
    ("allow", {"symbol": "SBER", "side": "buy", "quantity": 1,
               "rationale": "Вход по тренду, риск ограничен стопом", "confidence": 0.7}),
    ("revise_large", {"symbol": "SBER", "side": "buy", "quantity": 100000,
                      "rationale": "Импульсный вход на объёме", "confidence": 0.8}),
    ("revise_no_rationale", {"symbol": "SBER", "side": "buy", "quantity": 1, "rationale": "", "confidence": 0.5}),
    ("deny_short", {"symbol": "SBER", "side": "sell", "quantity": 400,
                    "rationale": "Разворот вниз, продажа больше позиции", "confidence": 0.6}),
    ("deny_blocked", {"symbol": "GAZP", "side": "buy", "quantity": 1,
                      "rationale": "Запрещённая бумага по правилам шлюза", "confidence": 0.6}),
    ("revise_limit", {"symbol": "SBER", "side": "buy", "quantity": 1, "order_type": "limit", "limit_price": 500,
                      "rationale": "Лимитная покупка на откате", "confidence": 0.6}),
    ("needs_approval", {"symbol": "SBER", "side": "buy", "quantity": 5, "rationale": "Вход по тренду",
                        "confidence": 0.6, "mandate": True}),
]


def project(v: dict) -> dict:
    return {
        "decision": v["decision"],
        "codes": sorted(v.get("codes") or []),
        "checks": [{"rule_id": c["rule_id"], "status": c["status"], "severity": c["severity"]}
                   for c in (v.get("checks") or [])],
        "reasons": list(v.get("reasons") or []),
        "suggested_quantity": v.get("suggested_quantity"),
        "executed": bool(v.get("executed")),
        "approval": bool(v.get("approval_id")),
    }


def test_verdict_baseline_and_replay():
    gw, agents, mandate = build()
    out = {}
    for name, payload in SCENARIOS:
        body = dict(payload)
        use_mandate = body.pop("mandate", False)
        if use_mandate:
            body["mandate_id"] = mandate["id"]
        body["client_id"] = "baseline-" + name
        v = gw.propose(agents["mandate" if use_mandate else "guard"], body)
        out[name] = project(v)
        replay = gw.replay_verdict(v["id"])
        out[name]["replay"] = bool(replay.get("matches"))
        assert replay.get("matches") is True, name

    assert gw.ledger.verify()["ok"] is True

    if os.environ.get("FINVEX_UPDATE_BASELINE") == "1":
        BASE.parent.mkdir(parents=True, exist_ok=True)
        BASE.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        pytest.skip("baseline обновлён")

    assert BASE.exists(), "нет эталона: запустите FINVEX_UPDATE_BASELINE=1"
    expected = json.loads(BASE.read_text(encoding="utf-8"))
    assert out == expected
