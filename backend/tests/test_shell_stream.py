import http.client
import json
import threading
import time

from finvex.gateway.events import EventBus
from tests.test_gateway import _req, intent, mk
from tests.test_modules import srv  # noqa: F401  (фикстура сервера)


def test_bus_activity_has_latency_and_hourly_calls():
    t = [10_000.0]
    bus = EventBus(clock=lambda: t[0])
    a0 = bus.activity(["guard"])["guard"]
    assert a0["avg_ms"] is None and a0["calls_1h"] == 0                                                    # нет вызовов: None, а не 0 мс
    for ms in (10, 20, 30, 40):
        bus.touch("guard", ms)
    a = bus.activity(["guard"])["guard"]
    assert a["avg_ms"] == 25.0 and a["p95_ms"] == 40.0 and a["calls_1h"] == 4 and a["per_min"] == 4
    t[0] += 1800
    a = bus.activity(["guard"])["guard"]
    assert a["calls_1h"] == 4 and a["per_min"] == 0                                                        # полчаса назад: в часе есть, в минуте нет
    t[0] += 2000
    assert bus.activity(["guard"])["guard"]["calls_1h"] == 0
    ids = [bus.publish("verdict", {"n": i}, module="guard") for i in range(3)]
    assert ids == [1, 2, 3] and [e["id"] for e in bus.since(1)] == [2, 3]
    got = []
    th = threading.Thread(target=lambda: got.extend(bus.wait(3, 3.0)))
    th.start(); time.sleep(0.1); bus.publish("verify", {}); th.join(2)
    assert [e["kind"] for e in got] == ["verify"]


def test_propose_returns_timings_but_ledger_stays_clean():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    v = gw.propose(ag, intent(client_id="t1"))
    assert set(v["timing_ms"]) >= {"data", "guard", "ledger"} and all(x >= 0 for x in v["timing_ms"].values())
    assert "timing_ms" not in json.dumps(gw.ledger.rows()[-1], default=str)
    st = gw.module_stats()
    assert st["guard"]["calls_1h"] == 1 and st["guard"]["avg_ms"] is not None and st["ledger"]["calls_1h"] == 1


def test_terminal_state_has_intents_for_activity_histogram():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    gw.propose(ag, intent(client_id="a"))
    gw.propose(ag, intent(client_id="b", symbol="GAZP", quantity=100000))
    s = gw.terminal_state("SBER")
    assert len(s["intents"]) == 2 and {i[2] for i in s["intents"]} == {"SBER", "GAZP"} and all(i[1] in ("allow", "revise", "deny") for i in s["intents"])
    assert len(s["markers"]) == 1 and {m["id"] for m in s["modules"]} >= {"guard", "ledger", "data"}


def test_modules_api_exposes_stats_and_counts_actions_not_polling(srv):   # noqa: F811
    gw, port, tok, page = srv
    for _ in range(4):
        _req(port, "/api/verdicts", headers=tok)                                                          # фоновый опрос интерфейса
    items = {m["id"]: m for m in json.loads(_req(port, "/api/modules", headers=tok)[1])["items"]}
    assert items["guard"]["stats"]["calls_1h"] == 0 and "avg_ms" in items["guard"]["stats"]
    assert _req(port, "/api/verify", "POST", {"text": "SBER 300 руб."}, tok)[0] == 200
    items = {m["id"]: m for m in json.loads(_req(port, "/api/modules", headers=tok)[1])["items"]}
    assert items["verify"]["stats"]["calls_1h"] >= 1 and items["verify"]["stats"]["avg_ms"] is not None


def _read(conn, want, timeout=6.0):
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


def test_sse_streams_verdict_with_timing_and_resumes(srv):   # noqa: F811
    gw, port, tok, page = srv
    t = tok["X-Token"]
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.request("GET", "/api/stream?symbol=SBER")
    assert c.getresponse().status == 401
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.request("GET", f"/api/stream?symbol=SBER&t={t}")
    ag, _ = gw.agents.create("a")
    threading.Timer(0.4, lambda: gw.propose(ag, intent(client_id="s1"))).start()
    evs = _read(c, 2)
    c.close()
    v = next(e for e in evs if e[0] == "verdict")
    assert v[2]["data"]["symbol"] == "SBER" and "guard" in v[2]["data"]["timing_ms"] and v[2]["data"]["lines"]
    gw.propose(ag, intent(client_id="s2", quantity=100000))
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    c.request("GET", f"/api/stream?symbol=SBER&t={t}", headers={"Last-Event-ID": v[1]})
    ids = [int(e[1]) for e in _read(c, 2) if e[1]]
    c.close()
    assert ids and ids[0] == int(v[1]) + 1


def test_sandbox_run_returns_sane_module_timings():
    from tests.test_sandbox_and_adapters import GOOD, box
    gw, sb, calls = box(GOOD)
    out = sb.run("trend", "SBER")
    tm = out["timing_ms"]
    assert out["verdict"] is not None and set(tm) >= {"context", "agent", "guard", "ledger", "gateway_total"}
    assert all(0 <= v < 60_000 for v in tm.values())                                                       # миллисекунды, а не метки времени


def test_unread_post_body_does_not_break_next_request_on_same_connection(srv):   # noqa: F811
    gw, port, tok, page = srv
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    c.request("POST", "/api/no-such-route", body=b'{"a": 1}', headers={**tok, "Content-Type": "application/json"})
    r1 = c.getresponse(); r1.read()
    c.request("GET", "/api/modules", headers=tok)                                                         # раньше: 501 из-за хвоста тела
    r2 = c.getresponse(); r2.read()
    assert r1.status in (404, 405, 400) and r2.status == 200
    c.close()
