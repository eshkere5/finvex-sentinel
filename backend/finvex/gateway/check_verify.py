"""Check проверки фактов: подключается манифестом verify, priority 30."""
from __future__ import annotations

from finvex.core.checks import CheckResult


class VerifyCheck:
    id = "verify"
    priority = 30
    required = False

    def __init__(self, gateway) -> None:
        self.gateway = gateway

    def evaluate(self, intent, context: dict) -> CheckResult:
        claims = context.get("claims") or getattr(intent, "claims", None) or []
        if not claims or not self.gateway.modules.is_enabled("verify"):
            return CheckResult("verify", "Проверка фактов", "pass", checks=[])
        try:
            result = self.gateway.verifier.check(claims, getattr(intent, "rationale", ""), agent="guard")
        except Exception as exc:
            return CheckResult("verify", "Проверка фактов", "fail",
                               f"факты не проверены: {str(exc)[:160]}", "block",
                               decision="deny", checks=[])
        if result.get("verdict") == "fail":
            return CheckResult("verify", "Проверка фактов", "pass", decision="revise",
                               checks=[CheckResult("verify_facts", "Проверка фактов", "fail",
                                                   str(result.get("agent_message") or "расхождение фактов")[:240],
                                                   "revise")])
        return CheckResult("verify", "Проверка фактов", "pass", checks=[])
