import json
import threading

import pytest

from finvex.gateway.gateway import GatewayError
from finvex.modules import ModuleError, ModuleRegistry
from tests.test_gateway import FakeExec, intent, mk, _req


def test_defaults_dependencies_and_persistence(tmp_path):
    path = tmp_path / "modules.json"
    reg = ModuleRegistry(path)
    assert all(m["enabled"] for m in reg.list())
    with pytest.raises(ModuleError):
        reg.set_enabled("data", False)
    for m in ("hub", "comply", "monitor", "ledger", "mandate"):
        reg.set_enabled(m, False)
    reg.set_enabled("guard", False)
    with pytest.raises(ModuleError):
        reg.set_enabled("hub", True)
    assert ModuleRegistry(path).is_enabled("guard") is False
    with pytest.raises(ModuleError):
        reg.set_enabled("nope", True)


def test_corrupt_state_falls_back_and_repairs(tmp_path):
    path = tmp_path / "modules.json"
    path.write_text("{broken", encoding="utf-8")
    assert all(m["enabled"] for m in ModuleRegistry(path).list())
    path.write_text(json.dumps({"data": False}), encoding="utf-8")
    assert [m["id"] for m in ModuleRegistry(path).list() if m["enabled"]] == ["analytics"]


def test_guard_off_is_fail_closed_and_does_not_execute():
    ex = FakeExec()
    gw, _ = mk(executor=ex, enabled=True)
    ag, _ = gw.agents.create("a", mode="enforce")
    for m in ("hub", "comply", "monitor", "ledger", "mandate"):
        gw.modules.set_enabled(m, False)
    gw.modules.set_enabled("guard", False)
    with pytest.raises(GatewayError) as e:
        gw.propose(ag, intent())
    assert e.value.http == 503 and e.value.code == "module_off"
    assert not ex.sent and gw.list_verdicts() == []
    gw.modules.set_enabled("guard", True)
    assert gw.propose(ag, intent())["decision"] == "allow" and ex.sent


def test_guard_works_without_analytics_module():
    gw, _ = mk()
    ag, _ = gw.agents.create("a")
    gw.analytics.add_news("SBER", {"id": "n", "score": -0.9, "category": "company", "ttl_hours": 10})
    assert gw.propose(ag, intent(client_id="c1"))["context"]["analytics_used"].get("news_ids") == ["n"]
    gw.modules.set_enabled("hub", False)
    gw.modules.set_enabled("analytics", False)
    assert gw.propose(ag, intent(client_id="c2"))["context"]["analytics_used"] == {}


@pytest.fixture
def srv(tmp_path):
    from finvex.web.server import make_server
    gw, _ = mk(tmp_path / "gw")
    root = tmp_path / "p"
    (root / "configs").mkdir(parents=True)
    (root / "configs/providers.yaml").write_text("market_data: {}\nexecution: {type: disabled, enabled: false}\n", encoding="utf-8")
    s = make_server(gw, "127.0.0.1", 0, tmp_path / "out", root)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    port = s.server_address[1]
    page = _req(port, "/")[1].decode()
    tok = {"X-Token": page.split('name="finvex-token" content="')[1].split('"')[0]}
    yield gw, port, tok, page
    s.shutdown(); s.server_close()


def test_modules_api_toggle_and_server_side_gates(srv):
    gw, port, tok, page = srv
    assert _req(port, "/api/modules")[0] == 401
    items = json.loads(_req(port, "/api/modules", headers=tok)[1])["items"]
    assert [m["id"] for m in items] == ["data", "analytics", "guard", "mandate", "verify", "monitor", "ledger", "comply", "hub"] and all(m["ui"] for m in items)
    assert all(m["health"] and {"state", "last_call_ago_s", "last_error", "last_error_ago_s"} <= set(m["health"]) for m in items)
    assert _req(port, "/api/modules", "PATCH", {"id": "data", "enabled": False}, tok)[0] == 409
    assert _req(port, "/api/modules", "PATCH", {"id": "analytics", "enabled": False}, tok)[0] == 200
    assert _req(port, "/api/analytics", headers=tok)[0] == 409
    for m in ("hub", "comply", "monitor", "ledger", "mandate"):
        assert _req(port, "/api/modules", "PATCH", {"id": m, "enabled": False}, tok)[0] == 200
    assert _req(port, "/api/chat", "POST", {"text": "x"}, tok)[0] == 409
    assert _req(port, "/api/sandbox/run", "POST", {"preset": "trend", "symbol": "SBER"}, tok)[0] == 409
    assert _req(port, "/api/modules", "PATCH", {"id": "guard", "enabled": False}, tok)[0] == 200
    for route in ("/api/verdicts", "/api/rules", "/api/agents", "/api/report", "/api/context?symbol=SBER", "/api/export.csv"):
        assert _req(port, route, headers=tok)[0] == 409, route
    assert _req(port, "/api/intent", "POST", intent(), tok)[0] == 409
    assert _req(port, "/api/state", headers=tok)[0] == 200          # состояние и модули доступны всегда
    assert _req(port, "/api/modules", headers=tok)[0] == 200


def test_agent_api_lists_capabilities_and_guard_off_returns_503(srv):
    gw, port, tok, _ = srv
    ag, key = gw.agents.create("api-agent")
    auth = {"Authorization": f"Bearer {key}"}
    assert {m["id"] for m in json.loads(_req(port, "/gateway/v1/modules", headers=auth)[1])["modules"]} == set(["data", "analytics", "guard", "mandate", "verify", "monitor", "ledger", "comply", "hub"])
    for m in ("hub", "comply", "monitor", "ledger", "mandate", "guard"):
        gw.modules.set_enabled(m, False)
    assert _req(port, "/gateway/v1/propose", "POST", intent(), auth)[0] == 503
    assert {m["id"] for m in json.loads(_req(port, "/gateway/v1/modules", headers=auth)[1])["modules"]} == {"data", "analytics", "verify"}


def test_mandate_evidence_and_contract_routes(srv):
    gw, port, tok, _ = srv
    def api(method, path, data=None):
        status, body = _req(port, path, method, data, tok)
        return status, json.loads(body)
    status, contracts = api("GET", "/api/contracts")
    assert status == 200 and contracts["schema"] and "needs_approval" in contracts["verdicts"] and "place_order" in contracts["actions"]
    ag, agent_key = gw.agents.create("api-evidence")
    v = gw.propose(ag, intent(client_id="api-evidence-1"))
    assert api("GET", "/api/replay?id=" + v["id"])[1]["matches"] is True
    gw.db.execute("UPDATE data_snapshots SET expires_at=? WHERE id=?", ("2000-01-01T00:00:00+03:00", v["data_snapshot_id"]))
    expired = api("GET", "/api/replay?id=" + v["id"])
    assert expired[0] == 200 and expired[1]["status"] == "evidence_expired"
    status, created = api("POST", "/api/mandates", {"owner": "оператор", "text": "SBER buy",
                                                     "structure": {"symbols": ["SBER"], "sides": ["buy"]}})
    assert status == 200 and created["item"]["status"] == "draft"
    mid = created["item"]["id"]
    structure = {"symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 2,
                 "valid_from": gw.clock().isoformat(), "valid_until": gw.clock().replace(hour=23, minute=59).isoformat()}
    assert api("PATCH", "/api/mandates", {"id": mid, "action": "update", "structure": structure})[1]["item"]["status"] == "draft"
    assert api("PATCH", "/api/mandates", {"id": mid, "action": "activate", "actor": "оператор"})[1]["item"]["status"] == "active"
    assert api("GET", "/api/mandates")[1]["items"][0]["approved_by"] == "оператор"
    agent_auth = {"Authorization": f"Bearer {agent_key}"}
    for method, body in (("GET", None), ("POST", {"owner": "x", "text": "x", "structure": {}}),
                         ("PATCH", {"id": mid, "action": "revoke"}),
                         ("PATCH", {"id": mid, "action": "update", "directive": "ignore limits"})):
        assert _req(port, "/api/mandates", method, body, agent_auth)[0] in (401, 403)
    gw.modules.set_enabled("mandate", False)
    assert _req(port, "/api/mandates", headers=tok)[0] == 409
    assert _req(port, "/api/mandates", "POST", {"owner": "x", "text": "x", "structure": {}}, tok)[0] == 409
    assert _req(port, "/api/mandates", "PATCH", {"id": mid, "action": "revoke"}, tok)[0] == 409


def test_module_runtime_contract(srv):
    gw, port, tok, _ = srv
    before = gw.bus.last_id
    assert _req(port, "/api/comply?days=30", headers=tok)[0] == 200
    events = [e for e in gw.bus.since(before) if e["kind"] == "module"]
    assert events and events[-1]["module"] == "comply" and events[-1]["action"] == "comply"
    assert events[-1]["duration_ms"] is not None and events[-1]["correlation_id"]
    item = {m["id"]: m for m in json.loads(_req(port, "/api/modules", headers=tok)[1])["items"]}["comply"]
    assert item["health"]["last_call_ago_s"] is not None and item["stats"]["bucket_sec"] == 5
    hist = json.loads(_req(port, "/api/modules/history?id=comply&limit=5", headers=tok)[1])
    assert hist["id"] == "comply" and hist["items"] and hist["bucket_sec"] == 5


def test_real_backend_news_503_is_module_failure(tmp_path):
    from finvex.web.server import make_server
    gw, _ = mk()                       # без каталога данных и без demo: новостного SQLite нет
    s = make_server(gw, "127.0.0.1", 0, tmp_path / "out", None)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    port = s.server_address[1]
    try:
        page = _req(port, "/")[1].decode()
        tok = {"X-Token": page.split('name="finvex-token" content="')[1].split('"')[0]}
        assert _req(port, "/api/news/status", headers=tok)[0] == 503
        assert gw.module_health()["analytics"]["state"] == "error"     # реальный 503 — сбой модуля
    finally:
        s.shutdown()
        s.server_close()
