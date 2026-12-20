"""Контракт проверки: guard не знает конкретные модули, только Check."""
from __future__ import annotations

from dataclasses import dataclass, field

from .contracts import Check, CheckStatus, DecisionKind


@dataclass
class CheckResult:
    rule_id: str
    name: str
    status: CheckStatus
    message: str = ""
    severity: str = "block"
    suggested_quantity: float | None = None
    retry_after: float | None = None
    decision: DecisionKind | None = None
    checks: list["CheckResult"] = field(default_factory=list)
    data: dict = field(default_factory=dict)


__all__ = ["Check", "CheckResult"]
