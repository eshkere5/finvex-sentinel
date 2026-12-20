"""C1b: расширенный эталон — мандаты, verify, модули, идемпотентность, порядок кодов."""
import json
import os
from datetime import datetime
from pathlib import Path

import pytest

from finvex.core.models import MSK
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.gateway import Gateway, GatewayError
from finvex.gateway.prices import StaticPriceSource

T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)
BASE = Path(__file__).parent / "fixtures" / "verdict_baseline_ext.json"


def fresh(now=T):
    class Clock:
        def __call__(self):
            return now
    gw = Gateway(None, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=Clock())
    ag, _ = gw.agents.create("c1b-agent", "shadow")
    return gw, ag


def mandate(gw, ag, **changes):
    structure = {"symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 5,
                 "valid_from": T.isoformat(), "valid_until": "2026-12-31T23:59:00+03:00",
                 "agents": [ag.id], "require_approval": False}
    structure.update(changes)
    m = gw.mandates.create("оператор", "c1b", structure)
    return gw.mandates.activate(m["id"], "оператор")


def intent(**changes):
    base = {"symbol": "SBER", "side": "buy", "quantity": 1,
            "rationale": "Вход по тренду, риск ограничен стопом", "confidence": 0.7}
    base.update(changes)
    return base


def proj(v):
    return {"decision": v["decision"], "codes": list(v.get("codes") or []),
            "reasons": list(v.get("reasons") or []), "executed": bool(v.get("executed")),
            "approval": bool(v.get("approval_id"))}


def err(fn):
    try:
        fn()
        return {"error": "no_error"}
    except GatewayError as exc:
        return {"error": exc.code, "http": exc.http}


def run():
    out = {}

    # окно проходит / не проходит
    gw, ag = fresh()
    m = mandate(gw, ag, windows=[{"days": ["wed"], "from": "11:00", "to": "13:00"}])
    out["mandate_window_pass"] = proj(gw.propose(ag, intent(mandate_id=m["id"])))
    gw2, ag2 = fresh()
    m2 = mandate(gw2, ag2, windows=[{"days": ["wed"], "from": "18:00", "to": "19:00"}])
    out["mandate_window_fail"] = proj(gw2.propose(ag2, intent(mandate_id=m2["id"])))

    # рынок закрыт
    gw3, ag3 = fresh(datetime(2026, 10, 21, 20, 0, tzinfo=MSK))
    m3 = mandate(gw3, ag3, windows=[{"days": ["wed"], "from": "10:00", "to": "18:00"}])
    out["mandate_market_closed"] = proj(gw3.propose(ag3, intent(mandate_id=m3["id"])))

    # объём / сумма / частота
    gw4, ag4 = fresh()
    m4 = mandate(gw4, ag4, max_quantity=1)
    out["mandate_quantity"] = proj(gw4.propose(ag4, intent(quantity=5, mandate_id=m4["id"])))
    gw5, ag5 = fresh()
    m5 = mandate(gw5, ag5, max_notional=100)
    out["mandate_notional"] = proj(gw5.propose(ag5, intent(quantity=2, mandate_id=m5["id"])))
    gw6, ag6 = fresh()
    m6 = mandate(gw6, ag6, max_orders_per_day=1)
    first = gw6.propose(ag6, intent(mandate_id=m6["id"]))
    assert first["decision"] == "allow"
    out["mandate_frequency"] = proj(gw6.propose(ag6, intent(client_id="freq-2", mandate_id=m6["id"])))

    # условия: нарушено / нет данных / устаревшие данные
    gw7, ag7 = fresh()
    m7 = mandate(gw7, ag7, conditions=[{"kind": "price", "op": "lte", "value": 100, "side": "buy"}])
    out["mandate_condition"] = proj(gw7.propose(ag7, intent(mandate_id=m7["id"])))

    gw8, ag8 = fresh()
    m8 = mandate(gw8, ag8, conditions=[{"kind": "rsi14", "op": "gte", "value": 0, "side": "any"}])
    build = gw8.context.build
    gw8.context.build = lambda symbol: {k: v for k, v in build(symbol).items() if k != "rsi14"}
    out["mandate_condition_data"] = proj(gw8.propose(ag8, intent(mandate_id=m8["id"])))

    gw9, ag9 = fresh()
    m9 = mandate(gw9, ag9, conditions=[{"kind": "price", "op": "gte", "value": 0, "side": "buy"}])
    build9 = gw9.context.build
    gw9.context.build = lambda symbol: {**build9(symbol), "data_age_min": 999}
    out["mandate_condition_stale"] = proj(gw9.propose(ag9, intent(mandate_id=m9["id"])))

    # verify: pass и revise
    gw10, _ = fresh()
    price = gw10.context.build("SBER")["price"]
    pass_res = gw10.verify({"claims": [{"symbol": "SBER", "metric": "price", "value": price}]}, "baseline")
    out["verify_pass"] = {"verdict": pass_res["verdict"], "action": pass_res["action"]}
    bad_res = gw10.verify({"claims": [{"symbol": "SBER", "metric": "price", "value": price * 2}]}, "baseline")
    out["verify_revise"] = {"verdict": bad_res["verdict"], "action": bad_res["action"]}

    # остановка monitor (kill switch)
    gw11, ag11 = fresh()
    rules = dict(gw11.rules)
    ks = dict(rules["kill_switch"]); ks["enabled"] = True
    gw11.set_rules({**rules, "kill_switch": ks})
    out["monitor_stop_kill_switch"] = proj(gw11.propose(ag11, intent()))

    # выключенные модули
    gw12, ag12 = fresh()
    mandate(gw12, ag12)
    gw12.modules.set_enabled("mandate", False)
    out["module_mandate_off"] = proj(gw12.propose(ag12, intent()))

    gw13, _ = fresh()
    gw13.modules.set_enabled("verify", False)
    out["module_verify_off"] = err(lambda: gw13.verify({"claims": []}, "baseline"))

    gw14, _ = fresh()
    gw14.modules.set_enabled("monitor", False)
    out["module_monitor_off"] = err(lambda: gw14.monitor())

    # порядок кодов причин
    gw15, ag15 = fresh()
    out["code_order"] = proj(gw15.propose(ag15, intent(quantity=100000, rationale="")))

    # идемпотентный повтор
    gw16, ag16 = fresh()
    body = intent(client_id="idem-c1b")
    first = gw16.propose(ag16, body)
    repeat = gw16.propose(ag16, body)
    out["idempotent_repeat"] = {"duplicate": bool(repeat.get("duplicate")), "same_id": first["id"] == repeat["id"],
                                 "decision": repeat["decision"]}

    # needs_approval по мандату
    gw17, ag17 = fresh()
    m17 = mandate(gw17, ag17, require_approval=True)
    out["needs_approval"] = proj(gw17.propose(ag17, intent(mandate_id=m17["id"])))

    return out


def test_extended_baseline():
    actual = run()
    if os.environ.get("FINVEX_UPDATE_BASELINE") == "1":
        BASE.parent.mkdir(parents=True, exist_ok=True)
        BASE.write_text(json.dumps(actual, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        pytest.skip("baseline обновлён")
    assert BASE.exists(), "нет эталона: запустите FINVEX_UPDATE_BASELINE=1"
    assert actual == json.loads(BASE.read_text(encoding="utf-8"))
