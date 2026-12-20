"""Check мандата: изолирует guard от mandates. Регистрируется манифестом mandate."""
from __future__ import annotations

from finvex.core.checks import CheckResult


class MandatePolicyCheck:
    id = "mandate"
    priority = 20
    required = False

    def __init__(self, gateway) -> None:
        self.gateway = gateway

    def evaluate(self, intent, context: dict) -> CheckResult:
        gw = context["gateway"]
        ag = context["agent"]
        now = context["now"]
        ctx = context["ctx"]
        data: dict = {"mandate_public": None, "mandate_structure_hash": "", "directive_hash": "",
                      "mandate_check": None, "auto_block_check": None}
        auto_block: CheckResult | None = None

        if not intent.mandate_id:
            assigned = gw.mandates.assigned(ag.id)
            if assigned:
                if not gw.modules.is_enabled("mandate"):
                    auto_block = CheckResult("mandate_off", "Мандат", "fail",
                                             "агенту назначен мандат, но модуль mandate выключен", "block")
                else:
                    active = [m for m in assigned if m.get("status") == "active"]
                    if not active:
                        auto_block = CheckResult("mandate_required", "Мандат", "fail",
                                                 "агенту назначен мандат, но активной версии нет: черновик, отзыв или истёкший срок", "block")
                    elif len(active) > 1:
                        auto_block = CheckResult("mandate_ambiguous", "Мандат", "fail",
                                                 "агенту назначено несколько активных мандатов: передайте mandate_id явно", "block")
                    else:
                        intent.mandate_id = active[0]["id"]

        if auto_block is not None:
            data["auto_block_check"] = {"code": auto_block.rule_id, "message": auto_block.message}
            return CheckResult("mandate", "Мандат", "pass", decision="deny", checks=[auto_block], data=data)

        if not intent.mandate_id:
            return CheckResult("mandate", "Мандат", "pass", data=data)

        if not gw.modules.is_enabled("mandate"):
            block = CheckResult("mandate_off", "Мандат", "fail",
                                "модуль mandate выключен: действие с мандатом отклонено", "block")
            data["mandate_check"] = {"ok": False, "code": "mandate_off",
                                     "message": "модуль mandate выключен: действие с мандатом отклонено"}
            return CheckResult("mandate", "Мандат", "pass", decision="deny", checks=[block], data=data)

        mandate = gw.mandates.get(intent.mandate_id)
        if mandate:
            data["mandate_public"] = mandate
            data["mandate_structure_hash"] = str(mandate.get("structure_hash") or "")
            data["directive_hash"] = str(mandate.get("directive_hash") or "")
        result = gw.mandates.check(
            intent.mandate_id, agent_id=ag.id, action=intent.action, symbol=intent.symbol,
            side=intent.side, quantity=intent.quantity, ctx=ctx,
            orders_today=gw._mandate_orders_today(intent.mandate_id, now),
        )
        data["mandate_check"] = result
        data["approval_required"] = bool(result.get("approval_required"))
        data["approval_mode"] = str(result.get("approval_mode") or "operator")
        data["approval_above_notional"] = result.get("approval_above_notional")
        if result["ok"]:
            check = CheckResult("mandate", "Мандат", "pass", result["message"])
            return CheckResult("mandate", "Мандат", "pass", checks=[check], data=data)
        check = CheckResult(result["code"], "Мандат", "fail", result["message"], "block")
        return CheckResult("mandate", "Мандат", "pass", decision="deny", checks=[check], data=data)

    def replay(self, stored: dict, **kwargs):
        from .mandates import evaluate_mandate
        return evaluate_mandate(stored, **kwargs)
