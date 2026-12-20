"""Реестр проверок: модули находятся по манифесту, guard их не импортирует."""
from __future__ import annotations

from dataclasses import dataclass, field

from .checks import Check, CheckResult


@dataclass
class RunResult:
    checks: list[CheckResult] = field(default_factory=list)
    decision: str = "allow"
    suggested_quantity: float | None = None
    data: dict = field(default_factory=dict)


def _worse(a: str, b: str | None) -> str:
    rank = {"allow": 0, "needs_approval": 1, "revise": 2, "deny": 3}
    if not b:
        return a
    return b if rank.get(b, 0) > rank.get(a, 0) else a


class CheckRegistry:
    """Проверки с приоритетом. Обязательные объявляет политика через context['required_checks']."""

    def __init__(self) -> None:
        self._checks: list[Check] = []
        self._loaded: set[str] = set()

    def register(self, check: Check) -> None:
        self._checks = [c for c in self._checks if c.id != check.id]
        self._checks.append(check)

    @property
    def ids(self) -> list[str]:
        return [c.id for c in self._checks]

    def run(self, intent, context: dict) -> RunResult:
        required = set(context.get("required_checks") or ())
        found = {c.id for c in self._checks}
        results: list[CheckResult] = []
        decision = "allow"
        suggested = None
        data: dict = {}
        for miss in sorted(required - found):
            results.append(CheckResult(f"check_missing_{miss}", "Проверка", "fail",
                                       f"обязательная проверка {miss} не зарегистрирована", "block", decision="deny"))
            decision = "deny"
        for check in self._checks:
            try:
                result = check.evaluate(intent, context)
            except Exception as exc:  # fail-closed: сломанная проверка не пропускает действие
                results.append(CheckResult(f"check_error_{check.id}", "Проверка", "fail",
                                           f"проверка {check.id} завершилась ошибкой: {str(exc)[:160]}", "block",
                                           decision="deny"))
                decision = "deny"
                continue
            batch = result.checks
            results.extend(batch)
            decision = _worse(decision, result.decision or _decision_from(batch))
            if result.suggested_quantity is not None:
                suggested = result.suggested_quantity
            data.update(result.data or {})
        return RunResult(checks=results, decision=decision, suggested_quantity=suggested, data=data)

    def mandate_replay(self, stored: dict, **kwargs):
        for check in self._checks:
            replay = getattr(check, "replay", None)
            if callable(replay):
                return replay(stored, **kwargs)
        raise RuntimeError("проверка мандата не зарегистрирована")


def _decision_from(checks: list[CheckResult]) -> str | None:
    if any(c.status == "fail" and c.severity == "block" for c in checks):
        return "deny"
    if any(c.status == "fail" for c in checks):
        return "revise"
    return None
