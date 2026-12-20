"""Детерминированный стенд проверки правил на фикстурах.

Не является продуктовым модулем: используется Lab/CI, не пишет в рабочую БД
и не вызывает LLM. Цель — сравнить две версии правил на одном наборе сценариев.
"""
from __future__ import annotations

import copy
from dataclasses import dataclass
from datetime import datetime
from typing import Callable, Optional

from finvex.core.models import MSK
from finvex.gateway import rules as R
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.clock import DemoClock
from finvex.gateway.gateway import Gateway
from finvex.gateway.prices import StaticPriceSource


@dataclass(frozen=True)
class Scenario:
    name: str
    intent: dict


def _gateway(rules: dict, now: datetime, portfolio: Optional[PaperPortfolio]) -> tuple[Gateway, DemoClock]:
    clock = DemoClock(now)
    gw = Gateway(None, StaticPriceSource(), portfolio or PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=clock)
    gw.set_rules(R.normalize(rules))
    return gw, clock


def run_suite(rules: dict, scenarios: list[Scenario], *, now: Optional[datetime] = None,
              portfolio: Optional[PaperPortfolio] = None) -> dict:
    gw, _ = _gateway(rules, now or datetime(2026, 10, 21, 12, 0, tzinfo=MSK), portfolio)
    ag, _ = gw.agents.create("eval", "shadow", "full")
    out = []
    for i, sc in enumerate(scenarios):
        raw = {**sc.intent, "client_id": sc.intent.get("client_id") or f"eval-{i}-{sc.name[:24]}"}
        try:
            v = gw.propose(ag, raw)
            out.append({"name": sc.name, "status": "verdict", "decision": v["decision"],
                        "codes": list(v.get("codes") or []), "reasons": list(v.get("reasons") or []),
                        "verdict_id": v.get("id")})
        except Exception as exc:  # некорректный сценарий — это результат, а не падение стенда
            out.append({"name": sc.name, "status": "error", "decision": "error", "codes": [], "reasons": [str(exc)[:240]]})
    counts = {k: sum(1 for x in out if x["decision"] == k) for k in ("allow", "revise", "deny", "error")}
    return {"scenarios": out, "counts": counts, "total": len(out)}


def compare_versions(base_rules: dict, candidate_rules: dict, scenarios: list[Scenario], *,
                     now: Optional[datetime] = None, portfolio: Optional[PaperPortfolio] = None) -> dict:
    base = run_suite(base_rules, scenarios, now=now, portfolio=portfolio)
    candidate = run_suite(candidate_rules, scenarios, now=now, portfolio=portfolio)
    changes = []
    for a, b in zip(base["scenarios"], candidate["scenarios"]):
        if a["decision"] != b["decision"] or set(a["codes"]) != set(b["codes"]):
            changes.append({"name": a["name"], "base": a["decision"], "candidate": b["decision"],
                            "base_codes": a["codes"], "candidate_codes": b["codes"]})
    return {"base": base, "candidate": candidate, "changes": changes,
            "changed": len(changes), "stable": not changes}


def candidate_rules(base: dict, **changes) -> dict:
    """Удобная копия правил: candidate_rules(rules, max_order_value={'enabled': False})."""
    out = copy.deepcopy(base)
    for rid, patch in changes.items():
        if rid in out and isinstance(patch, dict):
            out[rid].update(patch)
    return out
