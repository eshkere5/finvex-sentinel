import json
import pytest
from finvex.gateway.gateway import GatewayError
from finvex.gateway.verify import extract_claims
from tests.test_gateway import intent, mk


def _off(gw, *ids):
    for m in ids:
        gw.modules.set_enabled(m, False)


def test_verify_actions_and_text():
    gw, _ = mk()
    price = gw.context.build("SBER")["price"]
    ok = gw.verify({"claims": [{"symbol": "SBER", "metric": "price", "value": price * 1.01}]})
    assert ok["action"] == "pass" and ok["trust_score"] == 1.0
    bad = gw.verify({"claims": [{"symbol": "SBER", "metric": "price", "value": price * 1.5}]})
    assert bad["action"] == "revise" and "по данным" in bad["agent_message"]
    assert gw.verify({"claims": [{"symbol": "NOPE", "metric": "price", "value": 1}]})["action"] == "review"
    assert extract_claims("SBER торгуется около 312,5 руб.")[0]["value"] == 312.5
    with pytest.raises(GatewayError):
        gw.verify({})


def test_market_context_and_verify_work_without_guard():
    gw, _ = mk()
    _off(gw, "hub", "comply", "monitor", "ledger", "mandate", "guard")
    assert gw.verify({"text": "SBER 100 руб."})["verdict"] in ("fail", "warn", "ok")
    ctx = gw.market_context("sber")
    assert ctx["price"] > 0 and "equity" not in ctx and "positions" not in ctx
    gw.modules.set_enabled("verify", False)
    with pytest.raises(GatewayError) as e:
        gw.verify({"text": "SBER 100 руб."})
    assert e.value.http == 503


def test_monitor_ledger_comply():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    for i in range(7):
        gw.propose(ag, intent(client_id=f"c{i}", quantity=100000))
    m = gw.monitor()
    assert any(f["kind"] == "repeat" and f["level"] == "WARNING" for f in m["flags"]) and len(m["timeline"]) == 7
    a = gw.ledger_audit()
    assert a["chain"]["ok"] and a["count"] == 7 and a["last_ts"]
    c = gw.comply()
    assert c["report"]["total"] == 7 and any(x["configured"] and x["evaluated"] for x in c["controls"])
    gw.ledger._rows[0]["data"]["decision"] = "allow"
    assert gw.ledger_audit()["chain"]["ok"] is False
    _off(gw, "hub", "comply")
    with pytest.raises(GatewayError):
        gw.comply()


def test_pulse_is_real_and_marks_empty_state():
    gw, _ = mk()
    p = gw.pulse()
    assert p["total"] == 0 and p["last_ts"] is None and p["last_age_s"] is None and len(p["buckets"]) == 6 and p["recent"] == []   # пусто = None, не 0 и не «сейчас»
    ag, _ = gw.agents.create("a")
    for i in range(6):
        gw.propose(ag, intent(client_id=f"c{i}", quantity=10 if i % 2 else 100000))
    p = gw.pulse()
    assert p["total"] == 6 and p["recent"][0]["level"] in ("DEFAULT", "WARNING", "ERROR")
    assert sum(b["allow"] + b["revise"] + b["deny"] for b in p["buckets"]) == 6
    assert p["agents"][0]["count"] == 6 and p["agents"][0]["age_s"] is not None
    assert all(r["pass"] + r["warn"] + r["fail"] + r["skip"] > 0 for r in p["rules"])
    json.dumps(p)
    _off(gw, "hub", "comply", "monitor", "ledger", "mandate", "guard")
    assert gw.pulse()["modules"]["guard"] is False
