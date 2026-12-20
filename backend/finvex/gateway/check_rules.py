"""Check guard: обёртка над правилами. Модуль guard, регистрируется манифестом."""
from __future__ import annotations

from finvex.core.checks import CheckResult

from . import rules as R


class RulesPolicyCheck:
    id = "rules"
    priority = 10
    required = True

    def __init__(self, gateway) -> None:
        self.gateway = gateway

    def evaluate(self, intent, context: dict) -> CheckResult:
        decision, checks, suggested = R.evaluate(context["policy"], intent, context["state"])
        out = [CheckResult(c.rule_id, c.name, c.status, c.message, c.severity,
                           c.suggested_quantity, c.retry_after) for c in checks]
        return CheckResult("rules", "Правила шлюза", "pass", decision=decision,
                           suggested_quantity=suggested, checks=out)
