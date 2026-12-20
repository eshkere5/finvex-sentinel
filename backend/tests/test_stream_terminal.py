import http.client
import json
import threading
import time

from finvex.gateway.events import EventBus
from tests.test_gateway import _req, intent, mk
from tests.test_modules import srv  # noqa: F401  (фикстура сервера)


def test_bus_ids_replay_wait_and_activity():
    t = [1000.0]
    bus = EventBus(cap=5, clock=lambda: t[0])
    empty = bus.activity(["guard"])["guard"]
    assert empty["last_ago_s"] is None and empty["per_min"] == 0 and empty["buckets"] == [0] * 12
    assert empty["bucket_sec"] == 5 and empty["bucket_count"] == 12 and empty["window_sec"] == 60
    ids = [bus.publish("verdict", {"n": i}, module="guard") for i in range(8)]
    assert ids == list(range(1, 9)) and [e["id"] for e in bus.since(0)] == [4, 5, 6, 7, 8]               # буфер ограничен
    assert [e["id"] for e in bus.since(6)] == [7, 8] and bus.since(8) == []
    t[0] += 7
    a = bus.activity(["guard", "ledger"])
    assert a["guard"]["last_ago_s"] == 7.0 and a["guard"]["per_min"] == 8 and sum(a["guard"]["buckets"]) == 8 and a["ledger"]["last_ago_s"] is None
    t[0] += 100
    assert bus.activity(["guard"])["guard"]["per_min"] == 0                                              # старше минуты в нагрузку не входит
    got = []
    th = threading.Thread(target=lambda: got.extend(bus.wait(8, 3.0)))
    th.start()
    time.sleep(0.1)
    bus.publish("verify", {})
    th.join(2)
    assert [e["kind"] for e in got] == ["verify"]


def test_module_event_contract_and_health():
    t = [2000.0]
    bus = EventBus(clock=lambda: t[0])
    bus.publish("module", {"action": "verdicts", "method": "GET"}, module="guard", ms=1.5, action="verdicts", correlation_id="corr-1")
    event = bus.since(0)[-1]
    assert event["module"] == "guard" and event["action"] == "verdicts" and event["duration_ms"] == 1.5 and event["correlation_id"] == "corr-1"
    bus.fail("guard", "boom")
    health = bus.health(["guard", "ledger"])
    assert health["guard"]["state"] == "error" and health["guard"]["last_error"] == "boom"
    assert health["ledger"]["state"] == "idle" and health["ledger"]["last_error"] is None
    t[0] += 1
    bus.publish("verdict", {}, module="guard")
    assert bus.health(["guard"])["guard"]["state"] == "active"
    history = bus.history("guard", 2)
    assert len(history) == 2 and history[0]["ts"] >= history[1]["ts"]


def test_terminal_state_is_built_only_from_real_verdicts():
    gw, _ = mk()
    s = gw.terminal_state("SBER")
    assert s["markers"] == [] and s["logs"] == [] and all(m["state"] in ("IDLE", "OFF") and m["last_ago_s"] is None for m in s["modules"]) and s["stats"]["avg_confidence"] is None
    ag, _ = gw.agents.create("deepseek")
    gw.propose(ag, intent(client_id="a", quantity=10))
    gw.propose(ag, intent(client_id="b", quantity=100000))
    gw.propose(ag, intent(client_id="c", symbol="GAZP"))
    s = gw.terminal_state("SBER")
    assert len(s["markers"]) == 2 and {m["decision"] for m in s["markers"]} >= {"allow"} and all(m["price"] for m in s["markers"])      # GAZP в маркеры SBER не попал
    mods = {m["id"]: m for m in s["modules"]}
    assert mods["guard"]["state"] == "ACTIVE" and mods["ledger"]["per_min"] == 3 and mods["data"]["last_ago_s"] is not None and mods["verify"]["per_min"] == 0
    tags = [l["tag"] for l in s["logs"]]
    assert tags.count("VERDICT") == 3 and "THOUGHT" in tags                                               # рассуждение агента показано как есть
    assert s["stats"]["window"] == 3 and s["stats"]["avg_confidence"] == 0.7
    assert any(l["kind"] == "corridor" for l in s["levels"]) and s["tick"]["price"] > 0
    gw.verify({"text": "SBER 300 руб."})
    assert any(l["tag"] == "VERIFY" for l in gw.terminal_state("SBER")["logs"])
    gw.modules.set_enabled("hub", False)
    assert {m["id"]: m for m in gw.terminal_state("SBER")["modules"]}["hub"]["state"] == "OFF"


def test_duplicate_client_id_does_not_create_event():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    gw.propose(ag, intent(client_id="same"))
    n = gw.bus.last_id
    assert gw.propose(ag, intent(client_id="same"))["duplicate"] is True and gw.bus.last_id == n          # повтор не создаёт события


def _read_events(conn, want, timeout=6.0):
    resp, out, buf, end = conn.getresponse(), [], b"", time.time() + timeout
    assert resp.status == 200 and resp.getheader("Content-Type").startswith("text/event-stream")
    while time.time() < end and len(out) < want:
        ch = resp.fp.readline()
        if ch in (b"\n", b"\r\n"):
            blk, buf = buf.decode(), b""
            if "data:" in blk:
                kv = dict(l.split(": ", 1) for l in blk.strip().split("\n") if ": " in l)
                out.append((kv.get("event"), kv.get("id"), json.loads(kv["data"])))
        else:
            buf += ch
    return out


def test_sse_streams_real_verdict_and_resumes_by_last_event_id(srv):   # noqa: F811
    gw, port, tok, page = srv
    t = tok["X-Token"]
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.request("GET", "/api/stream?symbol=SBER")
    assert c.getresponse().status == 401                                                                  # без токена потока нет
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.request("GET", f"/api/stream?symbol=SBER&t={t}")
    ag, _ = gw.agents.create("a")
    threading.Timer(0.4, lambda: gw.propose(ag, intent(client_id="s1"))).start()
    evs = _read_events(c, 2)
    c.close()
    kinds = [e[0] for e in evs]
    assert "tick" in kinds and "verdict" in kinds
    v = next(e for e in evs if e[0] == "verdict")
    assert v[2]["data"]["symbol"] == "SBER" and v[2]["data"]["level"] in ("DEFAULT", "WARNING", "ERROR") and v[2]["data"]["lines"]
    gw.propose(ag, intent(client_id="s2", quantity=100000))                                               # пока клиент отключён
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.request("GET", f"/api/stream?symbol=SBER&t={t}", headers={"Last-Event-ID": v[1]})
    evs = _read_events(c, 2)
    c.close()
    ids = [int(e[1]) for e in evs if e[1]]
    assert ids and ids[0] == int(v[1]) + 1                                                                # дочитал пропущенное, без повтора


def test_ui_polling_does_not_count_as_module_work_but_actions_do(srv):   # noqa: F811
    gw, port, tok, page = srv
    for _ in range(5):
        _req(port, "/api/verdicts", headers=tok)
    assert gw.bus.activity(["guard"])["guard"]["per_min"] == 0
    _req(port, "/api/modules", "PATCH", {"id": "hub", "enabled": False}, tok)
    assert any(e["kind"] == "module" for e in gw.bus.since(0))


def test_terminal_api_and_static(srv):   # noqa: F811
    gw, port, tok, page = srv
    assert _req(port, "/api/terminal?symbol=SBER")[0] == 401
    r = _req(port, "/api/terminal?symbol=SBER", headers=tok)
    assert r[0] == 200 and json.loads(r[1])["symbol"] == "SBER"
