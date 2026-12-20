"""Общие типы контрактов между модулями шлюза.

Модули не должны импортировать друг друга ради типов: эти определения живут
в core и доступны всем слоям.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Optional, Protocol, TypedDict, runtime_checkable

DecisionKind = Literal["allow", "revise", "deny", "needs_approval"]
CheckStatus = Literal["pass", "fail", "warn", "skip"]


class RuleMeta(TypedDict, total=False):
    id: str
    title: str
    kind: str
    unit: str
    default: object
    desc: str
    effect: str


class CheckView(TypedDict):
    rule_id: str
    name: str
    status: CheckStatus
    message: str
    severity: str


@dataclass(frozen=True)
class Intent:
    """Намерение агента в терминах контракта, без привязки к models.Intent."""
    symbol: str
    side: str
    quantity: float
    order_type: str = "market"
    limit_price: Optional[float] = None
    rationale: str = ""
    confidence: Optional[float] = None


@dataclass
class Verdict:
    """Итог проверки в терминах контракта; модели шлюза сериализуют его сами."""
    decision: DecisionKind
    codes: list[str] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)
    checks: list[CheckView] = field(default_factory=list)
    suggested_quantity: Optional[float] = None
    executed: bool = False


@runtime_checkable
class Check(Protocol):
    id: str
    priority: int
    required: bool

    def evaluate(self, intent: Intent, context: dict) -> "CheckResult":
        ...
