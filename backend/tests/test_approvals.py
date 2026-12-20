"""Согласования этапа 4: задача, TTL, привязка к мандату, lease, unknown, журнал."""
import threading
from datetime import datetime, timedelta

import pytest

from finvex.core.models import MSK
from finvex.gateway.approvals import ApprovalError, ApprovalStore
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.factory import DemoClock
from finvex.gateway.gateway import Gateway, GatewayError
from finvex.gateway.prices import StaticPriceSource

T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)


class Ack:
    def __init__(self, status="accepted"):
        self.status = status


class FakeExecutor:
    def __init__(self, status="accepted", fail=False):
        self.calls = []
        self.status = status
        self.fail = fail

    def submit(self, req):
        self.calls.append(req)
        if self.fail:
            raise TimeoutError("нет ответа брокера")
        return Ack(self.status)


def mk(tmp=None, executor=None, enabled=False, demo=False, mode="shadow"):
    clock = DemoClock(T)
    gw = Gateway(tmp, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=clock,
                 executor=executor, execution_enabled=enabled)
    gw.demo = demo
    ag, _ = gw.agents.create("bot", mode)
    return gw, clock, ag


def intent(**kw):
    base = dict(symbol="SBER", side="buy", quantity=10,
                rationale="Пробой уровня на объёме, стоп под минимумом недели", confidence=0.7)
    base.update(kw)
    return base


def make_mandate(gw, clock, ag, **changes):
    structure = {"symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 5,
                 "valid_from": clock().isoformat(), "valid_until": "2026-12-31T23:59:00+03:00",
                 "agents": [ag.id], "require_approval": True}
    structure.update(changes)
    m = gw.mandates.create("оператор", "Покупки SBER с подтверждением", structure)
    return gw.mandates.activate(m["id"], "оператор")


def pending(gw, clock, ag, **kw):
    m = make_mandate(gw, clock, ag)
    v = gw.propose(ag, intent(mandate_id=m["id"], **kw))
    assert v["decision"] == "needs_approval"
    return m, v


def test_needs_approval_creates_task_without_execution():
    gw, clock, ag = mk()
    _, v = pending(gw, clock, ag)
    card = gw.approval_card(v["approval_id"])
    assert card["task_id"] == v["task_id"]
    assert card["status"] == "awaiting_approval"
    assert card["steps"] == {"approval": "pending", "execution": "blocked"}
    assert card["intent"]["symbol"] == "SBER"
    assert len(card["params_hash"]) == 64 and card["action_fingerprint"] != card["params_hash"]
    assert card["broker_idempotency_key"] == v["approval_id"]
    assert card["expires_at"] and card["ttl_s"] == 900
    assert v["executed"] is False
    assert gw.ledger.verify()["ok"]
    assert gw.list_verdicts(decision="needs_approval")[0]["approval_id"] == v["approval_id"]


def test_plain_allow_creates_no_task():
    gw, clock, ag = mk(demo=True)
    m = make_mandate(gw, clock, ag, require_approval=False)
    v = gw.propose(ag, intent(mandate_id=m["id"]))
    assert v["decision"] == "allow" and v["approval_id"] == ""
    assert gw.list_approvals()["items"] == []


def test_approve_in_demo_executes_once_and_logs():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    card = gw.approve_approval(v["approval_id"], "оператор")
    assert card["status"] == "executed" and card["broker_ref"].startswith("demo:")
    assert card["steps"] == {"approval": "approved", "execution": "executed"}
    assert gw.approvals.verify()["ok"]
    assert [entry["to"] for entry in card["log"]][:2] == ["awaiting_approval", "approved"]
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_state"


def test_ttl_expires_before_decision():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    clock.t += timedelta(seconds=901)
    card = gw.approval_card(v["approval_id"])
    assert card["status"] == "expired" and card["steps"]["approval"] == "expired"
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_expired"


def test_deny_needs_reason_and_is_terminal():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    with pytest.raises(GatewayError) as err:
        gw.deny_approval(v["approval_id"], "оператор", "")
    assert err.value.code == "bad_request"
    card = gw.deny_approval(v["approval_id"], "оператор", "объём выше плана")
    assert card["status"] == "denied" and card["reason"] == "объём выше плана"
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_state"


def test_agent_cannot_approve_own_task():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], ag.id)
    assert err.value.code == "approval_forbidden" and err.value.http == 403


def test_cancel_before_execution():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    card = gw.cancel_approval(v["approval_id"], "оператор", "передумал")
    assert card["status"] == "cancelled"
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_state"


def test_directive_change_invalidates_approval():
    gw, clock, ag = mk(demo=True)
    m, v = pending(gw, clock, ag)
    changed = gw.mandates.update(m["id"], {"directive": "Покупай только на сильном откате."}, "оператор")
    assert changed["status"] == "draft"
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_invalidated"
    assert gw.approval_card(v["approval_id"])["status"] == "cancelled"


def test_revoke_invalidates_approval():
    gw, clock, ag = mk(demo=True)
    m, v = pending(gw, clock, ag)
    gw.mandates.revoke(m["id"], "оператор")
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_invalidated"


def test_policy_change_invalidates_approval():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    gw.set_rules({**gw.rules, "max_order_value": {**gw.rules["max_order_value"], "value": 900}})
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_invalidated"


def test_missing_snapshot_invalidates(tmp_path):
    gw, clock, ag = mk(tmp_path / "gw", demo=True)
    _, v = pending(gw, clock, ag)
    gw.db.execute("DELETE FROM data_snapshots")
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_invalidated"


def test_execution_goes_to_broker_once():
    ex = FakeExecutor()
    gw, clock, ag = mk(executor=ex, enabled=True, mode="enforce")
    _, v = pending(gw, clock, ag)
    card = gw.approve_approval(v["approval_id"], "оператор")
    assert card["status"] == "executed" and card["broker_ref"] == "accepted"
    assert len(ex.calls) == 1 and ex.calls[0].client_order_id == v["approval_id"]


def test_shadow_agent_approval_does_not_send():
    ex = FakeExecutor()
    gw, clock, ag = mk(executor=ex, enabled=True, mode="shadow")
    _, v = pending(gw, clock, ag)
    card = gw.approve_approval(v["approval_id"], "оператор")
    assert card["status"] == "approved" and ex.calls == []
    assert "не в режиме исполнения" in card["execution_note"]


def test_broker_timeout_is_unknown_and_not_retried():
    ex = FakeExecutor(fail=True)
    gw, clock, ag = mk(executor=ex, enabled=True, mode="enforce")
    _, v = pending(gw, clock, ag)
    card = gw.approve_approval(v["approval_id"], "оператор")
    assert card["status"] == "unknown" and card["unknown_since"] and len(ex.calls) == 1
    with pytest.raises(GatewayError) as err:
        gw.approve_approval(v["approval_id"], "оператор")
    assert err.value.code == "approval_state" and len(ex.calls) == 1
    reconciled = gw.approvals.reconcile(v["approval_id"], "executed", broker_ref="BR-1", reason="сверка с брокером")
    assert reconciled["status"] == "executed" and reconciled["broker_ref"] == "BR-1"


def test_lease_and_fencing_protect_from_second_executor():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    gw.approvals.approve(v["approval_id"], "оператор")
    first = gw.approvals.claim(v["approval_id"], "runtime:1")
    assert first["fencing_token"] == 1
    with pytest.raises(ApprovalError) as err:
        gw.approvals.claim(v["approval_id"], "runtime:2")
    assert err.value.code == "approval_busy"
    with pytest.raises(ApprovalError) as err:
        gw.approvals.finish(v["approval_id"], 2, "executed")
    assert err.value.code == "approval_state"
    assert gw.approvals.finish(v["approval_id"], 1, "executed")["status"] == "executed"
    with pytest.raises(ApprovalError) as err:
        gw.approvals.claim(v["approval_id"], "runtime:2")
    assert err.value.code == "approval_state"


def test_two_parallel_approvals_send_one_order():
    ex = FakeExecutor()
    gw, clock, ag = mk(executor=ex, enabled=True, mode="enforce")
    _, v = pending(gw, clock, ag)
    barrier, results = threading.Barrier(2), []

    def call():
        barrier.wait()
        try:
            results.append(("ok", gw.approve_approval(v["approval_id"], "оператор")["status"]))
        except GatewayError as exc:
            results.append(("err", exc.code))

    threads = [threading.Thread(target=call) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(ex.calls) == 1
    assert sorted(r[0] for r in results) == ["err", "ok"]


def test_task_survives_restart(tmp_path):
    gw, clock, ag = mk(tmp_path / "gw", demo=True)
    _, v = pending(gw, clock, ag)
    restarted = Gateway(tmp_path / "gw", StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}),
                        clock=DemoClock(T))
    card = restarted.approval_card(v["approval_id"])
    assert card["status"] == "awaiting_approval" and len(card["log"]) >= 1
    assert restarted.approvals.verify()["ok"]


def test_approval_journal_tamper_detected(tmp_path):
    gw, clock, ag = mk(tmp_path / "gw", demo=True)
    _, v = pending(gw, clock, ag)
    gw.approve_approval(v["approval_id"], "оператор")
    assert gw.approvals.verify()["ok"]
    gw.db.execute("UPDATE approval_log SET body=replace(body, '\"executed\"', '\"failed\"') WHERE to_status='executed'")
    restarted = Gateway(tmp_path / "gw", StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}),
                        clock=DemoClock(T))
    assert not restarted.approvals.verify()["ok"]


def test_same_action_id_returns_same_task():
    gw, clock, ag = mk(demo=True)
    m = make_mandate(gw, clock, ag)
    first = gw.propose(ag, intent(mandate_id=m["id"], action_id="act_fixed_1"))
    again = gw.propose(ag, intent(mandate_id=m["id"], action_id="act_fixed_1"))
    assert again["duplicate"] and first["approval_id"] == again["approval_id"]
    assert len(gw.list_approvals()["items"]) == 1
    with pytest.raises(GatewayError) as err:
        gw.propose(ag, intent(mandate_id=m["id"], action_id="act_fixed_1", quantity=5))
    assert err.value.code == "idempotency_conflict"


def test_replay_of_needs_approval_matches():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    replay = gw.replay_verdict(v["id"])
    assert replay["ok"] and replay["replay_decision"] == "needs_approval" and replay["matches"] is True


def test_ttl_and_lease_env_clamped(monkeypatch):
    monkeypatch.setenv("FINVEX_APPROVAL_TTL_S", "5")
    monkeypatch.setenv("FINVEX_EXECUTION_LEASE_S", "999")
    store = ApprovalStore(None, clock=lambda: T)
    assert store.ttl_s == 60 and store.lease_s == 120


def test_list_filters_statuses():
    gw, clock, ag = mk(demo=True)
    m = make_mandate(gw, clock, ag)
    first = gw.propose(ag, intent(mandate_id=m["id"], client_id="c1"))
    second = gw.propose(ag, intent(mandate_id=m["id"], client_id="c2", quantity=5))
    gw.deny_approval(first["approval_id"], "оператор", "не сейчас")
    listed = gw.list_approvals("awaiting_approval")
    assert [item["approval_id"] for item in listed["items"]] == [second["approval_id"]]
    assert listed["stats"]["by_status"]["denied"] == 1
    assert listed["journal"]["ok"] is True


def test_auto_mode_approves_without_operator():
    gw, clock, ag = mk(demo=True)
    m = make_mandate(gw, clock, ag, approval_mode="auto")
    v = gw.propose(ag, intent(mandate_id=m["id"]))
    assert v["decision"] == "allow" and v["approval_id"].startswith("apr_")
    assert v["executed"] is True
    card = gw.approval_card(v["approval_id"])
    assert card["status"] == "executed" and card["approved_by"] == "автосогласование"
    assert gw.approvals.verify()["ok"]
    assert any(entry["actor"] == "автосогласование" for entry in card["log"])
    assert gw.replay_verdict(v["id"])["matches"] is True


def test_auto_mode_does_not_bypass_mandate_limits():
    gw, clock, ag = mk(demo=True)
    m = make_mandate(gw, clock, ag, approval_mode="auto")
    v = gw.propose(ag, intent(mandate_id=m["id"], quantity=20))
    assert v["decision"] == "deny" and "mandate_quantity" in v["codes"]
    assert gw.list_approvals()["items"] == []


def test_approval_mode_is_validated_and_hashed():
    from finvex.gateway.mandates import MandateError

    gw, _, ag = mk()
    with pytest.raises(MandateError):
        gw.mandates.create("оператор", "Режим", {"symbols": ["SBER"], "approval_mode": "ai"})

    def make(mode: str) -> dict:
        return gw.mandates.create("оператор", f"Режим {mode}", {
            "symbols": ["SBER"], "sides": ["buy"], "max_quantity": 10, "max_orders_per_day": 5,
            "valid_from": "2026-01-01T00:00:00+03:00", "valid_until": "2026-12-31T23:59:00+03:00",
            "agents": [ag.id], "require_approval": True, "approval_mode": mode,
        })

    assert make("operator")["structure_hash"] != make("auto")["structure_hash"]
    assert make("operator")["approval_mode"] == "operator"


class ShiftPrice:
    """Обёртка источника цен: сдвигает OHLC на factor, чтобы проверить уход цены."""

    def __init__(self, base, factor: float):
        self.base, self.factor = base, factor

    def candles(self, symbol, tf, bars, now):
        df = self.base.candles(symbol, tf, bars, now).copy()
        for col in ("open", "high", "low", "close"):
            if col in df:
                df[col] = df[col] * self.factor
        return df


def test_kill_switch_defers_approval_and_operator_resolves_after_disable(tmp_path):
    from finvex.gateway.evidence import policy_hash as evidence_policy_hash

    gw, clock, ag = mk(tmp=tmp_path, demo=True)
    m, v1 = pending(gw, clock, ag, client_id="ks-1")
    _, v2 = pending(gw, clock, ag, client_id="ks-2")
    before = evidence_policy_hash(gw._agent_rules(ag))
    rules = {k: dict(val) for k, val in gw.rules.items()}
    rules["kill_switch"] = {**rules["kill_switch"], "enabled": True}
    gw.set_rules(rules, actor="иван", fingerprint="token-fp-1")
    assert evidence_policy_hash(gw._agent_rules(ag)) != before
    # ожидающие согласования не отменяются и не исполняются
    assert gw.approvals.get(v1["approval_id"])["status"] == "awaiting_approval"
    assert gw.approvals.get(v2["approval_id"])["status"] == "awaiting_approval"

    card = gw.approve_approval(v1["approval_id"], "оператор")
    assert card["status"] == "approved" and "аварийная остановка" in card["execution_note"]
    assert gw.approvals.get(v2["approval_id"])["status"] == "awaiting_approval"

    rules["kill_switch"] = {**rules["kill_switch"], "enabled": False}
    gw.set_rules(rules, actor="пётр", fingerprint="token-fp-2")
    # по умолчанию после выключения ничего не исполняется автоматически
    assert gw.approvals.get(v1["approval_id"])["status"] == "approved"
    assert gw.approvals.get(v2["approval_id"])["status"] == "awaiting_approval"
    assert [c["approval_id"] for c in gw.kill_switch_deferred()] == [v1["approval_id"]]

    result = gw.resolve_kill_switch_deferred(True, "оператор")
    assert result["executed"] == [{"approval_id": v1["approval_id"], "status": "executed"}]
    assert result["errors"] == [] and result["remaining"] == 0
    assert gw.approvals.get(v2["approval_id"])["status"] == "awaiting_approval"

    audit = gw.rule_audit_log()
    assert [e["to"] for e in audit] == [True, False]
    assert [e["actor"] for e in audit] == ["иван", "пётр"]
    assert [e["fingerprint"] for e in audit] == ["token-fp-1", "token-fp-2"]
    assert all(e["ts"].endswith("+00:00") and e["rule"] == "kill_switch" for e in audit)
    assert gw.rule_audit_verify()["ok"] is True
    # журнал сохраняется в БД и цепочка проверяется после перезапуска
    gw.db.close()
    gw2, _, _ = mk(tmp=tmp_path)
    assert [e["actor"] for e in gw2.rule_audit_log()] == ["иван", "пётр"]
    assert gw2.rule_audit_verify()["ok"] is True
    gw2._rule_log[0]["data"]["to"] = False
    assert gw2.rule_audit_verify()["ok"] is False
    gw2.db.close()


def test_kill_switch_cancel_and_expired_during_stop(tmp_path):
    gw, clock, ag = mk(tmp=tmp_path, demo=True)
    _, a = pending(gw, clock, ag, client_id="ks-cancel")
    _, b = pending(gw, clock, ag, client_id="ks-expire")
    rules = {k: dict(val) for k, val in gw.rules.items()}
    rules["kill_switch"] = {**rules["kill_switch"], "enabled": True}
    gw.set_rules(rules, actor="иван")

    ga = gw.approve_approval(a["approval_id"], "оператор")
    gb = gw.approve_approval(b["approval_id"], "оператор")
    assert "аварийная остановка" in ga["execution_note"] and "аварийная остановка" in gb["execution_note"]

    # длительная остановка: срок задачи истёк; после выключения она не исполняется
    clock.t = clock.t + timedelta(seconds=gw.approvals.ttl_s + 1)
    rules["kill_switch"] = {**rules["kill_switch"], "enabled": False}
    gw.set_rules(rules, actor="пётр")
    res = gw.resolve_kill_switch_deferred(True, "оператор")
    assert gw.approvals.get(b["approval_id"])["status"] == "expired"
    assert all(x["approval_id"] != b["approval_id"] for x in res["executed"])

    # выбор «отменить» для оставшейся отложенной заявки
    _, c = pending(gw, clock, ag, client_id="ks-cancel-2")
    rules["kill_switch"] = {**rules["kill_switch"], "enabled": True}
    gw.set_rules(rules, actor="иван")
    gw.approve_approval(c["approval_id"], "оператор")
    rules["kill_switch"] = {**rules["kill_switch"], "enabled": False}
    gw.set_rules(rules, actor="пётр")
    res = gw.resolve_kill_switch_deferred(False, "оператор")
    assert res["cancelled"] == [c["approval_id"]]
    assert gw.approvals.get(c["approval_id"])["status"] == "cancelled"


def test_paused_task_expires_after_ttl_not_executed():
    gw, clock, ag = mk(demo=True)
    _, v = pending(gw, clock, ag)
    gw.set_agent_revoked(ag.id, True)
    card = gw.approve_approval(v["approval_id"], "оператор")
    assert card["status"] == "approved" and "приостановлен" in card["execution_note"]

    clock.t = clock.t + timedelta(seconds=gw.approvals.ttl_s + 1)
    _, cancelled, resumed = gw.set_agent_revoked(ag.id, False)
    assert cancelled == [] and resumed == []
    assert gw.approvals.get(v["approval_id"])["status"] == "expired"


def test_price_shift_after_check_invalidates_approval():
    gw, clock, ag = mk()
    _, v = pending(gw, clock, ag)
    card = gw.approval_card(v["approval_id"])
    assert card["price_at_check"] and card["price_now"] == card["price_at_check"]
    assert card["price_shift_pct"] == 0 and card["price_tolerance_pct"] == 0.5

    gw.context.prices = ShiftPrice(gw.context.prices, 1.02)
    with pytest.raises(GatewayError) as e:
        gw.approve_approval(v["approval_id"], "оператор")
    assert e.value.code == "approval_invalidated"
    assert "цена ушла" in str(e.value)
    assert gw.approvals.get(v["approval_id"])["status"] == "cancelled"


def test_price_shift_within_tolerance_approves():
    gw, clock, ag = mk()
    _, v = pending(gw, clock, ag)
    gw.context.prices = ShiftPrice(gw.context.prices, 1.002)
    card = gw.approve_approval(v["approval_id"], "оператор")
    assert card["status"] == "approved"
    assert abs(card["price_shift_pct"]) < 0.5


def test_price_condition_rechecked_at_execution():
    gw, clock, ag = mk()
    m = make_mandate(gw, clock, ag, conditions=[{"kind": "price", "op": "lte", "value": 400, "side": "buy"}])
    v = gw.propose(ag, intent(mandate_id=m["id"]))
    assert v["decision"] == "needs_approval"
    gw.approval_price_tolerance_pct = 100
    gw.context.prices = ShiftPrice(gw.context.prices, 1.2)
    with pytest.raises(GatewayError) as e:
        gw.approve_approval(v["approval_id"], "оператор")
    assert e.value.code == "approval_invalidated"
    assert "условие мандата" in str(e.value)


def test_price_drift_is_directional():
    gw, clock, ag = mk()
    _, v = pending(gw, clock, ag)
    gw.context.prices = ShiftPrice(gw.context.prices, 0.98)   # покупке это выгодно
    card = gw.approve_approval(v["approval_id"], "оператор")
    assert card["status"] == "approved" and card["price_adverse_pct"] < 0

    gw2, clock2, ag2 = mk()
    m2 = make_mandate(gw2, clock2, ag2, sides=["sell"])
    v2 = gw2.propose(ag2, intent(side="sell", mandate_id=m2["id"]))
    assert v2["decision"] == "needs_approval"
    gw2.context.prices = ShiftPrice(gw2.context.prices, 0.98)  # продаже это вредит
    with pytest.raises(GatewayError) as e:
        gw2.approve_approval(v2["approval_id"], "оператор")
    assert e.value.code == "approval_invalidated" and "против сделки" in str(e.value)


def test_limit_order_does_not_use_price_drift():
    gw, clock, ag = mk()
    m = make_mandate(gw, clock, ag)
    v = gw.propose(ag, intent(mandate_id=m["id"], order_type="limit", limit_price=356))
    assert v["decision"] == "needs_approval"
    card = gw.approval_card(v["approval_id"])
    assert card["price_drift_applies"] is False
    gw.context.prices = ShiftPrice(gw.context.prices, 1.05)
    done = gw.approve_approval(v["approval_id"], "оператор")
    assert done["status"] == "approved"


def test_mandate_price_drift_overrides_default():
    gw, clock, ag = mk()
    m = make_mandate(gw, clock, ag, max_price_drift_pct=5)
    v = gw.propose(ag, intent(mandate_id=m["id"]))
    gw.context.prices = ShiftPrice(gw.context.prices, 1.02)
    card = gw.approve_approval(v["approval_id"], "оператор")
    assert card["status"] == "approved" and card["price_tolerance_pct"] == 5

    gw2, clock2, ag2 = mk()
    m2 = make_mandate(gw2, clock2, ag2, max_price_drift_pct=0.1)
    v2 = gw2.propose(ag2, intent(mandate_id=m2["id"]))
    gw2.context.prices = ShiftPrice(gw2.context.prices, 1.002)
    with pytest.raises(GatewayError):
        gw2.approve_approval(v2["approval_id"], "оператор")


class CountingPrice:
    def __init__(self, base):
        self.base, self.calls = base, 0

    def candles(self, symbol, tf, bars, now):
        self.calls += 1
        return self.base.candles(symbol, tf, bars, now)


def test_market_context_cached_per_listing():
    gw, clock, ag = mk()
    m = make_mandate(gw, clock, ag)
    for i in range(3):
        v = gw.propose(ag, intent(client_id=f"list-{i}", quantity=i + 1, mandate_id=m["id"]))
        assert v["decision"] == "needs_approval"
    counter = CountingPrice(gw.context.prices)
    gw.context.prices = counter
    items = gw.list_approvals()["items"]
    assert len(items) == 3
    assert counter.calls == 3, counter.calls   # один context.build: 1h + 1d + дневной ряд
