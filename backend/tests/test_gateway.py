import json
import subprocess
import sys
import threading
import types
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from finvex.core.models import MSK
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.factory import DemoClock, build
from finvex.gateway.gateway import Gateway, GatewayError
from finvex.gateway.ledger import Ledger
from finvex.gateway.prices import StaticPriceSource

T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)


def mk(tmp=None, executor=None, enabled=False, pf=None):
    clock = DemoClock(T)
    gw = Gateway(tmp, StaticPriceSource(), pf or PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=clock,
                 executor=executor, execution_enabled=enabled)
    return gw, clock


def intent(**kw):
    base = dict(symbol="SBER", side="buy", quantity=10, rationale="Пробой SMA50 на росте объёма, стоп под минимумом", confidence=0.7)
    base.update(kw)
    return base


def test_allow_and_rationale_revise():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    assert gw.propose(ag, intent())["decision"] == "allow"
    v = gw.propose(ag, intent(symbol="GAZP", rationale=""))
    assert v["decision"] == "allow" and "Замечания" in v["agent_message"]   # обоснование не блокирует, если остальное верно


def test_revise_gives_safe_quantity():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    v = gw.propose(ag, intent(quantity=5000))
    assert v["decision"] in ("revise", "deny")
    if v["decision"] == "revise":
        assert 0 < v["suggested_quantity"] < 5000


def test_short_sell_and_session_and_typo():
    gw, clock = mk()
    ag, _ = gw.agents.create("a")
    assert gw.propose(ag, intent(side="sell", quantity=500))["decision"] == "revise"
    v = gw.propose(ag, intent(symbol="GAZP", order_type="limit", limit_price=13.0))
    assert v["decision"] == "revise" and any("опечатк" in r for r in v["reasons"])
    clock.t = clock.t.replace(hour=22)
    v2 = gw.propose(ag, intent(symbol="MTSS"))
    assert v2["decision"] == "revise" and v2["retry_after"] > 0 and "повторите через" in v2["agent_message"]   # ошибки нет, нужно подождать
    assert gw.propose(ag, intent(symbol="BTCUSDT", quantity=0.05))["decision"] == "allow"


def test_unknown_symbol_fails_closed():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    v = gw.propose(ag, intent(symbol="ZZZZ"))
    assert v["decision"] == "deny" and "Нет проверенных данных" in v["reasons"][0]


def test_idempotent_client_id():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    a = gw.propose(ag, intent(client_id="x1"))
    b = gw.propose(ag, intent(client_id="x1"))
    assert a["id"] == b["id"] and b["duplicate"] and len(gw.list_verdicts()) == 1


def test_bad_input_and_auth():
    gw, _ = mk()
    ag, key = gw.agents.create("a")
    for bad in (intent(quantity=-1), intent(side="hold"), intent(symbol="a b"), intent(order_type="limit")):
        with pytest.raises(GatewayError):
            gw.propose(ag, bad)
    assert gw.authenticate(key).id == ag.id
    with pytest.raises(GatewayError):
        gw.authenticate("bad")
    gw.agents.update(ag.id, revoked=True)
    with pytest.raises(GatewayError):
        gw.authenticate(key)


def test_cooldown_only_after_allowed():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    assert gw.propose(ag, intent(client_id="1"))["decision"] == "allow"
    v = gw.propose(ag, intent(client_id="2"))
    assert v["decision"] == "revise" and 0 < v["retry_after"] <= 300 and "cooldown" in v["codes"]


def test_ledger_persist_and_tamper(tmp_path):
    gw, _ = mk(tmp_path)
    ag, _ = gw.agents.create("a")
    gw.propose(ag, intent(client_id="1"))
    gw.propose(ag, intent(symbol="MTSS", client_id="2"))
    assert gw.ledger.verify()["ok"]
    gw2, _ = mk(tmp_path)
    assert len(gw2.list_verdicts()) == 2 and gw2.agents.get(ag.id)
    gw.db.execute("UPDATE ledger SET data=replace(data, '\"allow\"', '\"deny\"') WHERE seq=1")
    assert not mk(tmp_path)[0].ledger.verify()["ok"]


def test_ledger_jsonl_file_mode_still_detects_tampering(tmp_path):
    p = tmp_path / "ledger.jsonl"
    led = Ledger(p)
    led.append({"decision": "allow"})
    led.append({"decision": "deny"})
    assert led.verify()["ok"]
    p.write_text(p.read_text(encoding="utf-8").replace('"allow"', '"deny"', 1), encoding="utf-8")
    assert not Ledger(p).verify()["ok"]


def test_rules_roundtrip_and_validation(tmp_path):
    gw, _ = mk(tmp_path)
    r = gw.rules
    r["max_order_value"]["value"] = 1000
    gw.set_rules(r)
    assert mk(tmp_path)[0].rules["max_order_value"]["value"] == 1000
    with pytest.raises(ValueError):
        gw.set_rules({"max_order_value": {"enabled": True, "value": "abc"}})
    with pytest.raises(ValueError):
        gw.set_rules({"nope": {"enabled": True}})


class FakeExec:
    def __init__(self):
        self.sent = []

    def submit(self, order):
        self.sent.append(order)
        return types.SimpleNamespace(status="accepted")


def test_execution_only_allowed_enforce_enabled():
    ex = FakeExec()
    gw, clock = mk(executor=ex, enabled=True)
    shadow, _ = gw.agents.create("s")
    enf, _ = gw.agents.create("e", mode="enforce")
    assert gw.propose(shadow, intent(client_id="1"))["executed"] is False
    assert gw.propose(enf, intent(symbol="MTSS", client_id="2", quantity=10))["executed"] is True
    assert gw.propose(enf, intent(symbol="GAZP", client_id="3", side="sell", quantity=1000))["executed"] is False
    assert len(ex.sent) == 1
    gw2, _ = mk(executor=ex, enabled=False)
    e2, _ = gw2.agents.create("e", mode="enforce")
    v = gw2.propose(e2, intent(client_id="4"))
    assert v["decision"] == "allow" and not v["executed"] and "не подключено" in v["execution_note"]


def test_context_profiles():
    gw, _ = mk()
    mn, _ = gw.agents.create("m", profile="minimal")
    fu, _ = gw.agents.create("f", profile="full")
    assert "rsi14" not in gw.get_context(mn, "SBER") and "positions" in gw.get_context(fu, "SBER")


def test_extras_plugin():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    gw.context.register_extra("news", lambda s: {"risk": 0.2})
    assert gw.get_context(ag, "SBER")["extras"]["news"]["risk"] == 0.2


def test_demo_scenario():
    gw = build(".", demo=True)
    st = gw.stats()
    assert st["total"] >= 20 and st["allow"] and st["deny"] and st["revise"] and st["ledger"]["ok"]


def test_demo_analytics_and_telemetry_stay_in_memory():
    gw = build(".", demo=True)
    items = gw.analytics.all()
    assert "SBER" in items and items["SBER"]["news"] and "kronos" not in items["SBER"]     # TSFM в демо не выдумывается
    mods = {m["id"]: m for m in gw.terminal_state("SBER")["modules"]}
    assert mods["guard"]["calls_1h"] > 0 and max(mods["guard"]["buckets"]) > 0
    assert gw.module_history("guard", 5)["items"]
    assert gw.db is None and all(a.last_seen for a in gw.agents.list())


@pytest.fixture()
def server(tmp_path):
    from finvex.web.server import make_server
    gw = build(".", demo=True)
    srv = make_server(gw, "127.0.0.1", 0, tmp_path)
    port = srv.server_address[1]
    srv.RequestHandlerClass  # noqa
    import finvex.web.server as S
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield gw, port
    srv.shutdown()
    srv.server_close()


def _req(port, path, method="GET", body=None, headers=None):
    h = {"Host": f"127.0.0.1:{port}", **(headers or {})}
    data = json.dumps(body).encode() if body is not None else None
    if data:
        h["Content-Type"] = "application/json"
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def test_demo_news_tabs_use_memory_data(server):
    gw, port = server
    page = _req(port, "/")[1].decode()
    tok = {"X-Token": page.split('name="finvex-token" content="')[1].split('"')[0]}
    status = json.loads(_req(port, "/api/news/status", headers=tok)[1])
    assert status["demo"] is True and status["db"]["in_memory"] is True
    assert status["counts"].get("analyzed", 0) >= 1
    sources = json.loads(_req(port, "/api/news/sources", headers=tok)[1])["items"]
    assert sources and sources[0]["last_status"] == "ok" and sources[0]["last_count"] >= 1
    board = json.loads(_req(port, "/api/news/board?view=all", headers=tok)[1])["items"]
    assert board and board[0]["stage"] == "analyzed" and board[0]["analyst"]["category"]
    test = json.loads(_req(port, "/api/news/sources/test", "POST", {"id": sources[0]["id"]}, tok)[1])
    assert test["ok"] is True and test["count"] >= 1
    assert gw.module_health()["analytics"]["state"] != "error"


def test_http_gateway_and_ui(server):
    gw, port = server
    ag, key = gw.agents.create("http-agent")
    auth = {"Authorization": f"Bearer {key}"}
    assert _req(port, "/gateway/v1/limits")[0] == 401
    code, body = _req(port, "/gateway/v1/propose", "POST", intent(client_id="h1", symbol="MTSS"), auth)
    assert code == 200 and json.loads(body)["decision"] == "allow"
    assert _req(port, "/gateway/v1/context?symbol=SBER", headers=auth)[0] == 200
    assert _req(port, "/api/state")[0] == 401
    page = _req(port, "/")[1].decode()
    token = page.split('name="finvex-token" content="')[1].split('"')[0]
    code, body = _req(port, "/api/state", headers={"X-Token": token})
    assert code == 200 and json.loads(body)["stats"]["total"] >= 20
    assert _req(port, "/api/state", headers={"X-Token": token, "Host": "evil.com"})[0] == 403
    assert _req(port, "/api/rules", "PUT", {"rules": {}}, {"X-Token": token, "Origin": "http://evil.com"})[0] == 403
    dev_origin = {"X-Token": token, "Origin": "http://127.0.0.1:5173"}
    assert _req(port, "/api/intent", "POST", intent(client_id="dev-origin", symbol="GMKN"), dev_origin)[0] == 200
    for bad_origin in ("http://127.0.0.1.evil.com:5173", "http://[::1]:5173", "http://localhost.evil.com:5173"):
        assert _req(port, "/api/intent", "POST", intent(client_id="bad-origin", symbol="GMKN"), {"X-Token": token, "Origin": bad_origin})[0] == 403
    code, body = _req(port, "/api/asset?symbol=SBER&range=1w", headers={"X-Token": token})
    assert code == 200 and len(json.loads(body)["points"]) > 10
    assert _req(port, "/api/asset?symbol=ZZZ&range=1w", headers={"X-Token": token})[0] == 404
    code, body = _req(port, "/api/intent", "POST", intent(client_id="u1", symbol="GMKN"), {"X-Token": token})
    assert code == 200 and json.loads(body)["agent_name"] == "Ручная проверка"
    assert _req(port, f"/api/export.csv?t={token}")[0] == 200


def test_mcp_end_to_end(server):
    gw, port = server
    ag, key = gw.agents.create("mcp-agent")
    msgs = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "propose_order", "arguments": intent(symbol="MTSS", client_id="m1")}}]
    p = subprocess.run([sys.executable, "-m", "finvex.gateway.mcp", "--url", f"http://127.0.0.1:{port}", "--key", key],
                       input="\n".join(json.dumps(m) for m in msgs) + "\n", capture_output=True, encoding="utf-8", timeout=30)
    out = [json.loads(x) for x in p.stdout.splitlines()]
    assert [o["id"] for o in out] == [1, 2, 3] and len(out[1]["result"]["tools"]) == 4
    assert json.loads(out[2]["result"]["content"][0]["text"])["decision"] == "allow"


def test_chat_bridge_with_fake_market_agent(tmp_path, monkeypatch):
    ma = types.ModuleType("market_agent")

    class Session:
        def __init__(self, out_dir, use_kronos=True):
            self.out_dir, self.turn_images = out_dir, []

    class Sandbox:
        def __init__(self, sess): pass

    class Agent:
        def __init__(self, sess, verbose=False): self.sess = sess

        def ask(self, text):
            (self.sess.out_dir / "c1.png").write_bytes(b"\x89PNG")
            self.sess.turn_images = [self.sess.out_dir / "c1.png"]
            return "ответ: " + text

    ma.Session, ma.Sandbox, ma.Agent = Session, Sandbox, Agent
    import finvex
    monkeypatch.setattr(finvex, "market_agent", ma, raising=False)
    monkeypatch.setitem(sys.modules, "finvex.market_agent", ma)
    from finvex.web.chat import Chat
    chat = Chat(tmp_path)
    assert chat.available
    res = chat.ask("s1", "привет")
    assert res["answer"] == "ответ: привет" and res["images"] == ["c1.png"]
    assert chat.image_path("s1", "c1.png") and chat.image_path("s1", "../x.png") is None


def test_real_market_agent_imports_and_builds_session(tmp_path):
    """Реальный чат-агент импортируется (раньше падал без market_stats) и создаёт сессию без сети."""
    from finvex.web.chat import Chat
    chat = Chat(tmp_path)
    assert chat.available, chat.note
    assert chat._session("s1")[1] is not None


def test_analyst_system_bridge_connects_simulation_and_fact_check(tmp_path):
    """Чат-аналитик видит систему, прогоняет песочницу и проверяет факты настоящим Verifier."""
    from finvex.web.analyst_system import AnalystSystem
    from finvex.web.sandbox import Sandbox

    class Settings:
        def has_key(self):
            return False

    gw, _ = mk(tmp_path / "gw")
    bridge = AnalystSystem(gw, Sandbox(gw, Settings()))

    snap = bridge.snapshot()
    assert snap["mode"] == "real"
    assert len(snap["modules"]) == 9 and all("enabled" in m for m in snap["modules"])
    assert "verify" in snap

    price = gw.context.build("SBER")["price"]
    checked = bridge.verify(f"SBER {price:.2f}")
    assert checked["verdict"] == "ok" and checked["counts"]["confirmed"] == 1

    sim = bridge.simulate("SBER")
    assert sim["ok"] and sim["symbol"] == "SBER" and sim["source"] == "analyst"
    assert "decision" in sim and "action" in sim
    assert sim["price"] is not None and sim["regime"] is not None

    rules = bridge.simulate("SBER", mode="rules")
    assert rules["ok"] and len(rules["items"]) >= 4


def test_chat_bridge_exposes_system_tools_only_when_bound(tmp_path):
    """Без шлюза системные инструменты не работают, с мостом — дают трассу."""
    from finvex import market_agent as real_ma

    sess = real_ma.Session(out_dir=tmp_path)
    assert real_ma.tool_finvex_snapshot.__name__ == "tool_finvex_snapshot"
    with pytest.raises(real_ma.ToolError):
        real_ma.tool_finvex_snapshot(sess)

    class System:
        def brief(self): return "тест"
        def snapshot(self): return {"mode": "demo", "modules": [{"id": "data", "enabled": True}]}
        def simulate(self, symbol, note="", mode="analyst"): return {"ok": True, "symbol": symbol, "action": "hold", "decision": None}
        def verify(self, text, tolerance_pct=2.0): return {"verdict": "ok", "counts": {"confirmed": 1, "mismatch": 0}}

    sess.system = System()
    assert real_ma.tool_finvex_snapshot(sess)["mode"] == "demo"
    assert real_ma.tool_finvex_verify(sess, text="SBER 1")["verdict"] == "ok"
    agent = real_ma.Agent(sess, verbose=False)
    sess.turn_tools = []
    agent._trace_tool("finvex_verify", json.dumps({"verdict": "ok", "counts": {"confirmed": 1, "mismatch": 0}}))
    assert sess.turn_tools == [{"name": "finvex_verify", "ok": True, "detail": "ok · подтверждено 1, расхождений 0"}]


def test_action_contract_v1_and_idempotency(tmp_path):
    gw, _ = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("contract")
    first = gw.propose(ag, {**intent(client_id="legacy-1"), "idempotency_key": "idem-1",
                            "task_id": "task-1", "mandate_id": "", "claims": [{"symbol": "SBER", "metric": "price", "value": 300}]})
    assert first["intent"]["task_id"] == "task-1" and first["intent"]["idempotency_key"] == "idem-1"
    assert first["intent"]["claims"][0]["metric"] == "price"
    again = gw.propose(ag, {**intent(client_id="legacy-1"), "idempotency_key": "idem-1",
                            "task_id": "task-1", "claims": []})
    assert again.get("duplicate") is True and again["id"] == first["id"]
    with pytest.raises(GatewayError) as exc:
        gw.propose(ag, {**intent(client_id="legacy-1", quantity=20), "idempotency_key": "idem-1"})
    assert exc.value.code == "idempotency_conflict" and exc.value.http == 409


def test_idempotency_survives_restart_and_expires(tmp_path):
    path = tmp_path / "gw"
    gw, clock = mk(path)
    ag, _ = gw.agents.create("durable-idem")
    first = gw.propose(ag, {**intent(client_id="durable-1"), "idempotency_key": "durable-key"})
    gw2, _ = mk(path)
    again = gw2.propose(ag, {**intent(client_id="durable-1"), "idempotency_key": "durable-key"})
    assert again.get("duplicate") is True and again["id"] == first["id"]

    gw.idempotency_ttl_s = 0
    clock.t += timedelta(seconds=1)
    fresh = gw.propose(ag, {**intent(client_id="durable-1"), "idempotency_key": "durable-key"})
    assert fresh.get("duplicate") is not True and fresh["id"] != first["id"]


def test_evidence_snapshot_and_replay(tmp_path):
    gw, _ = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("evidence")
    v = gw.propose(ag, intent(client_id="evidence-1"))
    assert v["data_snapshot_id"].startswith("snap_") and v["policy_hash"] and v["policy_version"]
    assert v["mandate_hash"] and v["policy_hash"] != v["mandate_hash"]
    assert gw.evidence.stats()["snapshots"] == 1
    replay = gw.replay_verdict(v["id"])
    assert replay["ok"] and replay["status"] == "replayed"
    assert replay["matches"] is True and replay["original_decision"] == v["decision"]


def test_replay_suite_after_rule_change_and_expired_snapshot(tmp_path):
    gw, _ = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("replay-suite")
    items = [
        gw.propose(ag, intent(client_id="r-1", quantity=10)),
        gw.propose(ag, intent(client_id="r-2", quantity=5000)),
        gw.propose(ag, intent(client_id="r-3", quantity=1, confidence=0.1)),
    ]
    assert {v["decision"] for v in items} >= {"allow", "revise"}
    gw.set_rules({"max_order_value": {"enabled": False}})
    for v in items:
        result = gw.replay_verdict(v["id"])
        assert result["ok"] and result["matches"] is True, (v["decision"], result)
    expired = items[0]
    gw.db.execute("UPDATE data_snapshots SET expires_at=? WHERE id=?", ("2000-01-01T00:00:00+03:00", expired["data_snapshot_id"]))
    result = gw.replay_verdict(expired["id"])
    assert result["ok"] is False and result["status"] == "evidence_expired"


def test_mandate_scope_activation_and_guard(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("mandated")
    m = gw.mandates.create("оператор", "Только небольшие покупки SBER", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 15, "max_orders_per_day": 5,
        "valid_from": clock().isoformat(), "valid_until": (clock().replace(hour=23, minute=59)).isoformat(),
        "agents": [ag.id],
    })
    assert m["status"] == "draft"
    active = gw.mandates.activate(m["id"], "оператор")
    assert active["status"] == "active" and active["approved_by"] == "оператор"
    ok = gw.propose(ag, intent(client_id="m-good", quantity=10, mandate_id=m["id"]))
    assert ok["decision"] == "allow" and "mandate" not in (ok["codes"] or [])
    over = gw.propose(ag, intent(client_id="m-over", quantity=20, mandate_id=m["id"]))
    assert over["decision"] == "deny" and "mandate_quantity" in over["codes"]
    replay = gw.replay_verdict(over["id"])
    assert replay["ok"] and replay["matches"] is True and replay["replay_decision"] == "deny"
    wrong = gw.propose(ag, intent(client_id="m-sym", symbol="GAZP", mandate_id=m["id"]))
    assert wrong["decision"] == "deny" and "mandate_symbol" in wrong["codes"]
    gw.modules.set_enabled("mandate", False)
    off = gw.propose(ag, intent(client_id="m-off", mandate_id=m["id"]))
    assert off["decision"] == "deny" and "mandate_off" in off["codes"]
    gw.modules.set_enabled("mandate", True)
    approver_target, _ = gw.agents.create("approval-target")
    approval_m = gw.mandates.create("оператор", "Требует согласования", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 1,
        "valid_from": clock().isoformat(), "valid_until": clock().replace(hour=23, minute=59).isoformat(),
        "require_approval": True, "agents": [approver_target.id],
    })
    gw.mandates.activate(approval_m["id"], "оператор")
    approval = gw.propose(approver_target, intent(client_id="m-approval", quantity=1, mandate_id=approval_m["id"]))
    assert approval["decision"] == "needs_approval"
    assert approval["approval_id"].startswith("apr_") and approval["task_id"].startswith("task_")
    assert gw.approvals.get(approval["approval_id"])["status"] == "awaiting_approval"


def test_mandate_directive_is_advisory_and_versioned(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("directive")
    m = gw.mandates.create("оператор", "SBER buy", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 5, "max_orders_per_day": 2,
        "valid_from": clock().isoformat(), "valid_until": clock().replace(hour=23, minute=59).isoformat(),
        "agents": [ag.id],
    }, directive="Покупай только на откатах, не более одного входа.")
    first_hash = m["directive_hash"]
    structure_hash = m["structure_hash"]
    assert first_hash and structure_hash and first_hash != structure_hash
    active = gw.mandates.activate(m["id"], "оператор")
    assert active["status"] == "active" and active["version"] == 2
    changed = gw.mandates.update(m["id"], {"directive": "Покупай только при сильном откате."}, "оператор")
    assert changed["status"] == "draft" and changed["version"] == 3
    assert changed["approved_by"] is None and changed["directive_hash"] != first_hash
    assert changed["structure_hash"] == structure_hash    # хэш структуры не зависит от директивы
    gw.mandates.activate(m["id"], "оператор")
    v = gw.propose(ag, intent(client_id="directive-1", quantity=10, mandate_id=m["id"]))
    assert v["decision"] == "deny" and "mandate_quantity" in v["codes"]
    assert v["directive_hash"] == changed["directive_hash"]
    snap = gw.evidence.get_snapshot(v["data_snapshot_id"])
    assert snap and snap["body"]["directive_hash"] == changed["directive_hash"]
    assert snap["body"]["state"]["mandate"]["directive"] == "Покупай только при сильном откате."
    limits = gw.limits(ag)
    assert limits["mandates"][0]["directive"].startswith("Покупай") and limits["mandates"][0]["directive_hash"] == changed["directive_hash"]


def test_assigned_mandate_is_mandatory_without_id(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("bound")
    m = gw.mandates.create("оператор", "SBER buy", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 5, "max_orders_per_day": 3,
        "valid_from": clock().isoformat(), "valid_until": "2026-12-31T23:59:00+03:00", "agents": [ag.id],
    }, directive="Проверка автоматического применения.")
    gw.mandates.activate(m["id"], "оператор")
    auto = gw.propose(ag, intent(client_id="auto-ok", quantity=5))
    assert auto["decision"] == "allow" and auto["intent"]["mandate_id"] == m["id"]
    over = gw.propose(ag, intent(client_id="auto-over", quantity=20))
    assert over["decision"] == "deny" and "mandate_quantity" in over["codes"]

    gw.mandates.update(m["id"], {"directive": "Новая директива без повторной активации."}, "оператор")
    draft = gw.propose(ag, intent(client_id="auto-draft", quantity=5))
    assert draft["decision"] == "deny" and "mandate_required" in draft["codes"]
    replay = gw.replay_verdict(draft["id"])
    assert replay["matches"] is True and "mandate_required" in replay["codes"]

    gw.modules.set_enabled("mandate", False)
    off = gw.propose(ag, intent(client_id="auto-off", quantity=5))
    assert off["decision"] == "deny" and "mandate_off" in off["codes"]


def test_global_mandate_is_mandatory_without_id(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("global-bound")
    m = gw.mandates.create("оператор", "Global SBER buy", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 5, "max_orders_per_day": 3,
        "valid_from": clock().isoformat(), "valid_until": "2026-12-31T23:59:00+03:00", "agents": [],
    })
    gw.mandates.activate(m["id"], "оператор")
    auto = gw.propose(ag, intent(client_id="global-ok", quantity=5))
    assert auto["decision"] == "allow" and auto["intent"]["mandate_id"] == m["id"]
    over = gw.propose(ag, intent(client_id="global-over", quantity=20))
    assert over["decision"] == "deny" and "mandate_quantity" in over["codes"]

    gw.mandates.update(m["id"], {"directive": "Глобальный мандат ушёл в черновик."}, "оператор")
    draft = gw.propose(ag, intent(client_id="global-draft", quantity=5))
    assert draft["decision"] == "deny" and "mandate_required" in draft["codes"]
    assert gw.replay_verdict(draft["id"])["matches"] is True


def test_assigned_revoked_or_expired_mandate_blocks_without_id(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("bound-life")
    structure = {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 5, "max_orders_per_day": 3,
        "valid_from": clock().isoformat(), "valid_until": "2026-12-31T23:59:00+03:00", "agents": [ag.id],
    }
    m = gw.mandates.create("оператор", "revoked", structure)
    gw.mandates.activate(m["id"], "оператор")
    gw.mandates.revoke(m["id"], "оператор")
    revoked = gw.propose(ag, intent(client_id="auto-revoked", quantity=5))
    assert revoked["decision"] == "deny" and "mandate_required" in revoked["codes"]

    exp = gw.mandates.create("оператор", "expired", {**structure,
        "valid_from": "2026-01-01T00:00:00+03:00", "valid_until": "2026-10-01T23:59:00+03:00"})
    gw.mandates.activate(exp["id"], "оператор")
    expired = gw.propose(ag, intent(client_id="auto-expired", quantity=5))
    assert expired["decision"] == "deny" and "mandate_required" in expired["codes"]


def test_mandate_condition_side_binding_and_legacy_any(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("sided")
    clock.t = clock.t.replace(hour=11, minute=30)
    base = {
        "symbols": ["SBER"], "sides": ["buy", "sell"], "max_quantity": 20, "max_orders_per_day": 5,
        "valid_from": clock().isoformat(), "valid_until": "2026-12-31T23:59:00+03:00", "agents": [ag.id],
    }
    sell_only = gw.mandates.create("оператор", "sell condition", {**base,
        "conditions": [{"kind": "rsi14", "op": "lte", "value": 10, "side": "sell"}]})
    gw.mandates.activate(sell_only["id"], "оператор")
    buy = gw.propose(ag, intent(client_id="side-buy", quantity=10, mandate_id=sell_only["id"]))
    assert buy["decision"] == "allow" or "mandate_condition" not in buy["codes"]
    sell = gw.propose(ag, intent(client_id="side-sell", side="sell", quantity=10, mandate_id=sell_only["id"]))
    assert sell["decision"] == "deny" and "mandate_condition" in sell["codes"]

    legacy = gw.mandates.create("оператор", "legacy any", {**base,
        "conditions": [{"kind": "rsi14", "op": "lte", "value": 10}]})
    gw.mandates.activate(legacy["id"], "оператор")
    legacy_buy = gw.propose(ag, intent(client_id="legacy-side", quantity=10, mandate_id=legacy["id"]))
    assert legacy_buy["decision"] == "deny" and "mandate_condition" in legacy_buy["codes"]


def _active_mandate(gw, ag, *, text, structure=None):
    base = {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 15, "max_orders_per_day": 10,
        "valid_from": "2026-01-01T00:00:00+03:00", "valid_until": "2026-12-31T23:59:00+03:00",
        "agents": [ag.id],
    }
    base.update(structure or {})
    m = gw.mandates.create("оператор", text, base)
    gw.mandates.activate(m["id"], "оператор")
    return m


def test_mandate_window_inside_allows_and_replays(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("window-inside")
    clock.t = clock.t.replace(hour=10, minute=0)
    m = _active_mandate(gw, ag, text="inside", structure={
        "windows": [{"days": ["mon", "tue", "wed", "thu", "fri"], "from": "10:00", "to": "12:00"}],
    })
    at_open = gw.propose(ag, intent(client_id="win-open", quantity=10, mandate_id=m["id"]))
    assert at_open["decision"] == "allow", at_open["codes"]
    assert gw.replay_verdict(at_open["id"])["matches"] is True

    clock.t = clock.t.replace(hour=11, minute=59)
    inside = gw.propose(ag, intent(client_id="win-inside", quantity=10, mandate_id=m["id"]))
    assert inside["decision"] == "allow", inside["codes"]


def test_mandate_window_outside_denies_and_replays(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("window-outside")
    m = _active_mandate(gw, ag, text="outside", structure={
        "windows": [{"days": ["mon", "tue", "wed", "thu", "fri"], "from": "10:00", "to": "12:00"}],
    })
    clock.t = clock.t.replace(hour=12, minute=0)
    at_close = gw.propose(ag, intent(client_id="win-close", quantity=10, mandate_id=m["id"]))
    assert at_close["decision"] == "deny" and "mandate_window" in at_close["codes"]
    assert gw.replay_verdict(at_close["id"])["matches"] is True

    clock.t = clock.t.replace(hour=12, minute=30)
    late = gw.propose(ag, intent(client_id="win-late", quantity=10, mandate_id=m["id"]))
    assert late["decision"] == "deny" and "mandate_window" in late["codes"]


def test_mandate_window_market_closed_denies(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("window-closed")
    m = _active_mandate(gw, ag, text="closed", structure={
        "windows": [{"days": ["mon", "tue", "wed", "thu", "fri"], "from": "10:00", "to": "12:00"}],
    })
    clock.t = clock.t.replace(year=2026, month=10, day=25, hour=11, minute=30)
    closed = gw.propose(ag, intent(client_id="win-closed", quantity=10, mandate_id=m["id"]))
    assert closed["decision"] == "deny" and "mandate_market_closed" in closed["codes"]
    assert gw.replay_verdict(closed["id"])["matches"] is True


def test_mandate_window_crosses_midnight(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("window-overnight")
    clock.t = clock.t.replace(hour=23, minute=0)
    m = _active_mandate(gw, ag, text="overnight", structure={
        "symbols": ["BTCUSDT"], "max_quantity": 1,
        "windows": [{"days": ["wed"], "from": "22:00", "to": "02:00"}],
    })
    before = gw.propose(ag, intent(symbol="BTCUSDT", client_id="night-before", quantity=0.01, mandate_id=m["id"]))
    assert before["decision"] == "allow", before["codes"]

    clock.t = clock.t.replace(day=22, hour=1, minute=0)
    after_midnight = gw.propose(ag, intent(symbol="BTCUSDT", client_id="night-after", quantity=0.01, mandate_id=m["id"]))
    assert after_midnight["decision"] == "allow", after_midnight["codes"]

    clock.t = clock.t.replace(day=22, hour=3, minute=0)
    late = gw.propose(ag, intent(symbol="BTCUSDT", client_id="night-late", quantity=0.01, mandate_id=m["id"]))
    assert late["decision"] == "deny" and "mandate_window" in late["codes"]


def test_mandate_condition_rsi_denies(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("condition-rsi")
    clock.t = clock.t.replace(hour=11, minute=30)
    m = _active_mandate(gw, ag, text="rsi", structure={
        "conditions": [{"kind": "rsi14", "op": "lte", "value": 10}],
    })
    denied = gw.propose(ag, intent(client_id="rsi-deny", quantity=10, mandate_id=m["id"]))
    assert denied["decision"] == "deny" and "mandate_condition" in denied["codes"]
    assert gw.replay_verdict(denied["id"])["matches"] is True


def test_mandate_condition_price_between(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("condition-price")
    clock.t = clock.t.replace(hour=11, minute=30)
    px = gw.context.build("SBER")["price"]
    inside = _active_mandate(gw, ag, text="price inside", structure={
        "conditions": [{"kind": "price", "op": "between", "value": px - 10, "value2": px + 10}],
    })
    allowed = gw.propose(ag, intent(client_id="price-ok", quantity=1, mandate_id=inside["id"]))
    assert allowed["decision"] == "allow", allowed["codes"]

    outside = _active_mandate(gw, ag, text="price outside", structure={
        "conditions": [{"kind": "price", "op": "between", "value": px + 1000, "value2": px + 2000}],
    })
    denied = gw.propose(ag, intent(client_id="price-deny", quantity=1, mandate_id=outside["id"]))
    assert denied["decision"] == "deny" and "mandate_condition" in denied["codes"]


def test_mandate_condition_stale_data_denies(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("condition-stale")
    clock.t = clock.t.replace(hour=11, minute=30)
    m = _active_mandate(gw, ag, text="stale", structure={
        "conditions": [{"kind": "rsi14", "op": "lte", "value": 100}],
    })
    original = gw.context.build

    def stale(symbol):
        ctx = original(symbol)
        ctx["data_age_min"] = 181
        return ctx

    gw.context.build = stale
    denied = gw.propose(ag, intent(client_id="stale-deny", quantity=10, mandate_id=m["id"]))
    assert denied["decision"] == "deny" and "mandate_condition_stale" in denied["codes"]


def test_mandate_replay_rechecks_conditions_on_snapshot(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("window-replay")
    clock.t = clock.t.replace(hour=11, minute=30)
    m = _active_mandate(gw, ag, text="replay", structure={
        "windows": [{"days": ["mon", "tue", "wed", "thu", "fri"], "from": "10:00", "to": "12:00"}],
        "conditions": [{"kind": "rsi14", "op": "lte", "value": 50}],
    })
    allowed = gw.propose(ag, intent(client_id="replay-ok", quantity=10, mandate_id=m["id"]))
    assert allowed["decision"] == "allow", allowed["codes"]

    clock.t = clock.t.replace(hour=12, minute=30)
    denied = gw.propose(ag, intent(client_id="replay-deny", quantity=10, mandate_id=m["id"]))
    assert denied["decision"] == "deny" and "mandate_window" in denied["codes"]

    clock.t = clock.t.replace(hour=11, minute=30)
    assert gw.replay_verdict(allowed["id"])["matches"] is True
    assert gw.replay_verdict(denied["id"])["matches"] is True


def test_llm_agent_gets_mandate_directive_and_guard_limits_mock(tmp_path):
    from finvex.gateway.decisions import decision_to_intent
    from finvex.gateway.runner import AgentRunner

    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("llm-directive", kind="llm", config={"system_prompt": "Ты тестовый агент."})
    mandate = gw.mandates.create("оператор", "SBER buy", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 5, "max_orders_per_day": 2,
        "valid_from": clock().isoformat(), "valid_until": clock().replace(hour=23, minute=59).isoformat(),
        "agents": [ag.id],
    }, directive="Не покупай больше одного раза; предпочитай откаты.")
    gw.mandates.activate(mandate["id"], "оператор")
    seen = []

    def fake_model(system, user):
        seen.append(system)
        return json.dumps({"action": "buy", "quantity": 100, "order_type": "market",
                           "limit_price": None, "confidence": 0.8, "rationale": "mock model tries to exceed the mandate"})

    runner = AgentRunner(gw, llm_call=fake_model)
    ctx = gw.get_context(ag, "SBER")
    assert ctx["limits"]["mandates"][0]["directive"].startswith("Не покупай")
    dec = runner.decide(ag, ctx)
    assert seen and "НЕ РАСШИРЯЙ ГРАНИЦЫ" in seen[0] and "предпочитай откаты" in seen[0]
    v = gw.propose(ag, {**decision_to_intent(dec, "SBER"), "mandate_id": mandate["id"], "client_id": "llm-mock"})
    assert v["decision"] == "deny" and "mandate_quantity" in v["codes"]


def test_mandate_revoke_and_validation(tmp_path):
    gw, clock = mk(tmp_path / "gw")
    ag, _ = gw.agents.create("mandate-life")
    m = gw.mandates.create("owner", "text", {"symbols": ["SBER"], "sides": ["buy"]})
    with pytest.raises(ValueError):
        gw.mandates.activate(m["id"], "owner")      # не хватает обязательных лимитов и срока
    gw.mandates.update(m["id"], {"structure": {"symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10,
                                               "max_orders_per_day": 2, "valid_from": clock().isoformat(),
                                               "valid_until": (clock().replace(hour=23, minute=59)).isoformat()}}, "owner")
    assert gw.mandates.activate(m["id"], "owner")["status"] == "active"
    assert gw.mandates.revoke(m["id"], "owner")["status"] == "revoked"
    assert gw.mandates.get(m["id"])["status"] == "revoked"


def test_eval_harness_compares_two_rule_versions():
    from finvex.gateway import rules as R
    from finvex.gateway.evaluation import Scenario, candidate_rules, compare_versions

    base = R.default_rules()
    candidate = candidate_rules(base, max_order_value={"enabled": False}, max_position_pct={"enabled": False})
    scenarios = [Scenario("large order", {
        "symbol": "SBER", "side": "buy", "quantity": 10_000,
        "rationale": "Пробой уровня на росте объёма", "confidence": 0.8,
    })]
    result = compare_versions(base, candidate, scenarios)
    assert result["changed"] == 1 and result["changes"][0]["base"] == "revise" and result["changes"][0]["candidate"] == "allow"


def test_chat_agent_executes_system_tool_before_answer(tmp_path):
    """Цикл агента действительно вызывает finvex_verify и возвращает трассу инструмента."""
    from finvex import market_agent as real_ma
    from finvex.web.analyst_system import AnalystSystem
    from finvex.web.sandbox import Sandbox

    class Settings:
        def has_key(self):
            return False

    gw, _ = mk(tmp_path / "gw")
    bridge = AnalystSystem(gw, Sandbox(gw, Settings()))
    session_dir = tmp_path / "session"
    session_dir.mkdir()
    sess = real_ma.Session(out_dir=session_dir)
    sess.system = bridge
    agent = real_ma.Agent(sess, verbose=False)
    price = gw.context.build("SBER")["price"]
    calls = []

    def fake_chat(messages, tools=None):
        calls.append(tools)
        if len(calls) == 1:
            return types.SimpleNamespace(content="", tool_calls=[types.SimpleNamespace(
                id="tc1", function=types.SimpleNamespace(name="finvex_verify", arguments=json.dumps({"text": f"SBER {price:.2f}"})))])
        return types.SimpleNamespace(content="Проверено.", tool_calls=None)

    agent._chat = fake_chat
    assert agent.ask("проверь факты по SBER") == "Проверено."
    assert any(t["function"]["name"] == "finvex_verify" for t in calls[0])
    assert sess.turn_tools and sess.turn_tools[0]["name"] == "finvex_verify" and sess.turn_tools[0]["ok"]

