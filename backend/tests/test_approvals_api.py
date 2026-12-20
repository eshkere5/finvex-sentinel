"""HTTP-маршруты согласований: токен интерфейса, ключ агента и запрет публичного execute."""
import json
import threading
import urllib.error
import urllib.request

import pytest

from finvex.gateway.factory import build


@pytest.fixture()
def server(tmp_path):
    from finvex.web.server import make_server
    gw = build(".", demo=True)
    srv = make_server(gw, "127.0.0.1", 0, tmp_path)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield gw, srv.server_address[1]
    srv.shutdown()
    srv.server_close()


@pytest.fixture()
def real_server(tmp_path):
    from finvex.web.server import make_server
    from tests.test_gateway import mk
    gw, _ = mk(tmp_path / "gw")
    srv = make_server(gw, "127.0.0.1", 0, tmp_path / "out")
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield gw, srv.server_address[1]
    srv.shutdown()
    srv.server_close()


def req(port, path, method="GET", body=None, headers=None):
    h = {"Host": f"127.0.0.1:{port}", **(headers or {})}
    data = json.dumps(body).encode() if body is not None else None
    if data:
        h["Content-Type"] = "application/json"
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def ui_token(port):
    with urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}/",
                               headers={"Host": f"127.0.0.1:{port}"}), timeout=10) as resp:
        page = resp.read().decode()
    return page.split('name="finvex-token" content="')[1].split('"')[0]


def make_pending(gw, key, agent_id):
    clock = gw.clock
    m = gw.mandates.create("оператор", "API-согласование", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 5,
        "valid_from": clock().isoformat(), "valid_until": "2026-12-31T23:59:00+03:00",
        "agents": [agent_id], "require_approval": True,
    })
    gw.mandates.activate(m["id"], "оператор")
    return m


def test_approval_routes_require_ui_token_and_actor_is_operator(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-bot", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    status, body = req(port, "/gateway/v1/propose", "POST",
                       {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                        "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                       {"Authorization": f"Bearer {key}"})
    assert status == 200 and body["decision"] == "needs_approval"
    approval_id = body["approval_id"]

    assert req(port, "/api/approvals")[0] == 401
    assert req(port, f"/api/approvals/{approval_id}")[0] == 401
    status, listed = req(port, "/api/approvals?status=awaiting_approval", headers={"X-Token": token})
    assert status == 200 and [item["approval_id"] for item in listed["items"]] == [approval_id]
    assert listed["journal"]["ok"] is True and listed["ttl_s"] == 900 and listed["lease_s"] == 30

    status, card = req(port, f"/api/approvals/{approval_id}", headers={"X-Token": token})
    assert status == 200 and card["status"] == "awaiting_approval" and card["steps"]["execution"] == "blocked"

    status, done = req(port, f"/api/approvals/{approval_id}/approve", "POST", {},
                       {"X-Token": token, "X-Operator": "Irina"})
    assert status == 200 and done["status"] == "executed" and done["approved_by"] == "Irina"
    assert done["broker_ref"].startswith("demo:")

    status, err = req(port, f"/api/approvals/{approval_id}/approve", "POST", {}, {"X-Token": token})
    assert status == 409 and err["error"]["code"] == "approval_state"


def test_execute_route_and_agent_key_forbidden(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-bot-2", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    approval_id = body["approval_id"]

    status, err = req(port, f"/api/approvals/{approval_id}/execute", "POST", {}, {"X-Token": token})
    assert status == 403 and err["error"]["code"] == "approval_forbidden"
    # Ключ агента не заменяет сессию оператора: маршрут интерфейса без токена закрыт.
    assert req(port, f"/api/approvals/{approval_id}/approve", "POST", {}, {"Authorization": f"Bearer {key}"})[0] == 401

    status, denied = req(port, f"/api/approvals/{approval_id}/deny", "POST", {"reason": "нет"},
                         {"X-Token": token})
    assert status == 200 and denied["status"] == "denied" and denied["reason"] == "нет"
    status, err = req(port, f"/api/approvals/{approval_id}/deny", "POST", {}, {"X-Token": token})
    assert status == 422 and err["error"]["code"] == "bad_request"


def test_unknown_approval_returns_404(server):
    _, port = server
    token = ui_token(port)
    status, err = req(port, "/api/approvals/apr_missing", headers={"X-Token": token})
    assert status == 404 and err["error"]["code"] == "approval_not_found"
    status, err = req(port, "/api/approvals/apr_missing/approve", "POST", {}, {"X-Token": token})
    assert status == 404 and err["error"]["code"] == "approval_not_found"


def test_agent_can_read_own_task_status_only(server):
    gw, port = server
    ag, key = gw.agents.create("api-status-bot", "shadow", "standard")
    other, other_key = gw.agents.create("api-status-other", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    aid = body["approval_id"]

    status, card = req(port, f"/gateway/v1/approvals/{aid}", headers={"Authorization": f"Bearer {key}"})
    assert status == 200 and card["status"] == "awaiting_approval"
    assert card["task_id"] == body["task_id"] and card["steps"]["execution"] == "blocked"
    assert card["snapshot_state"] == "ok" and card["demo"] is False
    for hidden in ("reason", "log", "approved_by", "invalid_reason", "execution_note"):
        assert hidden not in card, hidden

    assert req(port, f"/gateway/v1/approvals/{aid}", headers={"Authorization": f"Bearer {other_key}"})[0] == 404
    assert req(port, f"/gateway/v1/approvals/{aid}")[0] == 401


def test_reconcile_unknown_manually(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-reconcile-bot", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    aid = body["approval_id"]
    gw.approvals.approve(aid, "оператор")
    claimed = gw.approvals.claim(aid, "runtime:test")
    gw.approvals.finish(aid, int(claimed["fencing_token"]), "unknown", reason="таймаут брокера")

    status, err = req(port, f"/api/approvals/{aid}/reconcile", "POST", {"to": "executed"},
                      {"X-Token": token, "X-Operator": "Irina"})
    assert status == 422 and err["error"]["code"] == "bad_request"

    status, err = req(port, f"/api/approvals/{aid}/reconcile", "POST",
                      {"to": "executed", "reason": "сверено без выписки"},
                      {"X-Token": token, "X-Operator": "Irina"})
    assert status == 422 and err["error"]["code"] == "bad_request"

    status, card = req(port, f"/api/approvals/{aid}/reconcile", "POST",
                       {"to": "executed", "reason": "сверено в кабинете брокера", "broker_ref": "BR-42"},
                       {"X-Token": token, "X-Operator": "Irina"})
    assert status == 200 and card["status"] == "executed" and card["broker_ref"] == "BR-42"
    assert card["reconciled_manual"] is True
    entry = next(x for x in card["log"] if x["step"] == "reconcile")
    assert entry["actor"] == "Irina" and entry["manual"] is True
    status, err = req(port, f"/api/approvals/{aid}/reconcile", "POST",
                      {"to": "failed", "reason": "ещё раз"}, {"X-Token": token})
    assert status == 409 and err["error"]["code"] == "approval_state"


def test_reconcile_without_broker_confirmation_flag(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-reconcile-flag", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    aid = body["approval_id"]
    gw.approvals.approve(aid, "оператор")
    claimed = gw.approvals.claim(aid, "runtime:test")
    gw.approvals.finish(aid, int(claimed["fencing_token"]), "unknown", reason="таймаут брокера")

    status, card = req(port, f"/api/approvals/{aid}/reconcile", "POST",
                       {"to": "executed", "reason": "брокер подтвердил по телефону", "without_broker_confirmation": True},
                       {"X-Token": token, "X-Operator": "Irina"})
    assert status == 200 and card["status"] == "executed" and card["reconciled_manual"] is True
    assert card["broker_ref"] is None


def test_emergency_stop_cancels_waiting_tasks_and_blocks_new(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-emergency-bot", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    aid = body["approval_id"]

    status, out = req(port, "/api/agents", "PATCH", {"id": ag.id, "revoked": True, "emergency": True}, {"X-Token": token})
    assert status == 200 and aid in out["cancelled_approvals"] and out["agent"]["revoked"] is True
    status, card = req(port, f"/api/approvals/{aid}", headers={"X-Token": token})
    assert status == 200 and card["status"] == "cancelled"
    assert "остановлен" in (card["reason"] or "")

    status, err = req(port, "/gateway/v1/propose", "POST",
                      {"symbol": "SBER", "side": "buy", "quantity": 1, "rationale": "повтор после остановки", "confidence": 0.5},
                      {"Authorization": f"Bearer {key}"})
    assert status == 401 and err["error"]["code"] == "unauthorized"


def test_approved_but_not_executed_and_snapshot_state(real_server):
    gw, port = real_server
    token = ui_token(port)
    ag, key = gw.agents.create("api-shadow-bot", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    aid = body["approval_id"]
    status, card = req(port, f"/api/approvals/{aid}/approve", "POST", {}, {"X-Token": token})
    assert status == 200 and card["status"] == "approved"
    assert "не в режиме исполнения" in (card["execution_note"] or "")
    assert card["snapshot_state"] == "ok" and card["invalid_reason"] == ""

    gw.db.execute("DELETE FROM data_snapshots WHERE id=?", (card["data_snapshot_id"],))
    status, card = req(port, f"/api/approvals/{aid}", headers={"X-Token": token})
    assert status == 200 and card["snapshot_state"] == "missing"
    assert "снимок" in card["invalid_reason"]


def test_demo_execution_excluded_from_comply(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-demo-bot", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    status, card = req(port, f"/api/approvals/{body['approval_id']}/approve", "POST", {}, {"X-Token": token})
    assert status == 200 and card["status"] == "executed" and card["demo"] is True

    report = gw.comply()
    row = next(x for x in report["agents"] if x["agent_id"] == ag.id)
    assert row["executed"] == 0 and row["executed_demo"] == 1


def test_pause_keeps_waiting_tasks(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-pause-bot", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    aid = body["approval_id"]

    status, out = req(port, "/api/agents", "PATCH", {"id": ag.id, "revoked": True}, {"X-Token": token})
    assert status == 200 and out["cancelled_approvals"] == [] and out["agent"]["revoked"] is True
    status, card = req(port, f"/api/approvals/{aid}", headers={"X-Token": token})
    assert status == 200 and card["status"] == "awaiting_approval"
    assert req(port, "/gateway/v1/propose", "POST",
               {"symbol": "SBER", "side": "buy", "quantity": 1, "rationale": "после паузы", "confidence": 0.5},
               {"Authorization": f"Bearer {key}"})[0] == 401


def test_deferred_approvals_are_resolved_by_operator_choice(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-deferred-bot", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    aid = body["approval_id"]
    _, current = req(port, "/api/rules", headers={"X-Token": token})
    rules = current["rules"]
    rules["kill_switch"] = {**rules["kill_switch"], "enabled": True}
    req(port, "/api/rules", "PUT", {"rules": rules}, {"X-Token": token})
    _, card = req(port, f"/api/approvals/{aid}/approve", "POST", {}, {"X-Token": token})
    assert card["status"] == "approved" and "аварийная остановка" in card["execution_note"]

    rules["kill_switch"] = {**rules["kill_switch"], "enabled": False}
    req(port, "/api/rules", "PUT", {"rules": rules}, {"X-Token": token})
    _, card = req(port, f"/api/approvals/{aid}", headers={"X-Token": token})
    assert card["status"] == "approved"      # автоматически не исполнилось

    status, out = req(port, "/api/approvals/deferred", "POST", {"execute": False}, {"X-Token": token})
    assert status == 200 and aid in out["cancelled"]
    _, card = req(port, f"/api/approvals/{aid}", headers={"X-Token": token})
    assert card["status"] == "cancelled"


def test_rules_audit_chain_actor_and_token_fingerprint(real_server):
    gw, port = real_server
    token = ui_token(port)
    _, current = req(port, "/api/rules", headers={"X-Token": token})
    rules = current["rules"]
    rules["kill_switch"] = {**rules["kill_switch"], "enabled": True}
    status, out = req(port, "/api/rules", "PUT", {"rules": rules},
                      {"X-Token": token, "X-Operator": "ivan", "X-Session": "sess-1"})
    assert status == 200
    last = out["audit"][-1]
    assert last["actor"] == "ivan" and last["from"] is False and last["to"] is True
    assert len(last["fingerprint"]) == 16
    assert out["audit_verify"]["ok"] is True

    rules["kill_switch"] = {**rules["kill_switch"], "enabled": False}
    status, out = req(port, "/api/rules", "PUT", {"rules": rules},
                      {"X-Token": token, "X-Operator": "petr", "X-Session": "sess-2"})
    assert status == 200 and out["audit"][-1]["actor"] == "petr"
    assert out["audit"][-1]["fingerprint"] != last["fingerprint"]
    assert out["audit_verify"]["ok"] is True


def test_paused_agent_approval_is_deferred_and_resumed(server):
    gw, port = server
    token = ui_token(port)
    ag, key = gw.agents.create("api-paused-exec", "shadow", "standard")
    m = make_pending(gw, key, ag.id)
    _, body = req(port, "/gateway/v1/propose", "POST",
                  {"symbol": "SBER", "side": "buy", "quantity": 10, "mandate_id": m["id"],
                   "rationale": "Пробой уровня на объёме", "confidence": 0.7},
                  {"Authorization": f"Bearer {key}"})
    aid = body["approval_id"]
    req(port, "/api/agents", "PATCH", {"id": ag.id, "revoked": True}, {"X-Token": token})

    status, card = req(port, f"/api/approvals/{aid}/approve", "POST", {}, {"X-Token": token})
    assert status == 200 and card["status"] == "approved"
    assert "приостановлен" in (card["execution_note"] or "")

    status, out = req(port, "/api/agents", "PATCH", {"id": ag.id, "revoked": False}, {"X-Token": token})
    assert status == 200
    assert any(x.get("approval_id") == aid and x.get("status") == "executed" for x in out["resumed_approvals"])
    status, card = req(port, f"/api/approvals/{aid}", headers={"X-Token": token})
    assert status == 200 and card["status"] == "executed"


def test_auto_mandate_approves_without_operator(server):
    gw, port = server
    token = ui_token(port)
    m = gw.mandates.create("оператор", "Автосогласование SBER", {
        "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 5,
        "valid_from": gw.clock().isoformat(), "valid_until": "2026-12-31T23:59:00+03:00",
        "agents": [], "require_approval": True, "approval_mode": "auto",
    })
    gw.mandates.activate(m["id"], "оператор")
    status, body = req(port, "/api/intent", "POST",
                       {"symbol": "SBER", "side": "buy", "quantity": 3, "rationale": "Вход по тренду", "confidence": 0.6},
                       {"X-Token": token})
    assert status == 200 and body["decision"] == "allow" and body["approval_id"].startswith("apr_")
    status, card = req(port, f"/api/approvals/{body['approval_id']}", headers={"X-Token": token})
    assert status == 200 and card["status"] == "executed"
    assert card["approved_by"] == "автосогласование"
    assert any(entry["actor"] == "автосогласование" for entry in card["log"])
