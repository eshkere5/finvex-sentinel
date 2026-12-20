"""Модуль «Комплаенс-отчётность»: сводка за период, покрытие контролей, пакет для аудита."""
from __future__ import annotations
import hashlib, json
from collections import Counter
from datetime import datetime, timedelta
from typing import Optional
from .ledger import Ledger
from .report import build_report

CONTROLS = [("Ценовой коридор", ("price_deviation",)), ("Предельная сумма заявки", ("max_order_value",)), ("Предельная доля бумаги", ("max_position_pct",)),
            ("Ограничение частоты", ("cooldown", "max_orders_per_day", "max_revisions")), ("Допустимые инструменты", ("allowed_symbols", "blocked_symbols", "no_short")),
            ("Аварийная остановка", ("kill_switch",)), ("Свежесть данных и сессия", ("data_freshness", "trading_hours"))]


def filter_verdicts(verdicts, now, days, agent_id=""):
    cut, out = (now - timedelta(days=days) if days else None), []
    for v in verdicts:
        if agent_id and v["agent_id"] != agent_id:
            continue
        if cut is not None:
            try:
                t = datetime.fromisoformat(v["ts"])
            except (TypeError, ValueError):
                continue
            if t.tzinfo is None and cut.tzinfo is not None:
                t = t.replace(tzinfo=cut.tzinfo)
            if t < cut:
                continue
        out.append(v)
    return out


def controls_coverage(items, rules):
    st = {}
    for v in items:
        for ch in v.get("checks") or []:
            if ch.get("status") == "skip":
                continue
            s = st.setdefault(ch.get("rule_id"), Counter()); s["ev"] += 1
            if ch.get("status") in ("fail", "warn"):
                s["held"] += 1
    out = []
    for title, ids in CONTROLS:
        on = [r for r in ids if (rules.get(r) or {}).get("enabled")]
        out.append({"control": title, "rules": list(ids), "enabled_rules": on, "configured": bool(on),
                    "evaluated": sum(st.get(r, Counter())["ev"] for r in ids), "held": sum(st.get(r, Counter())["held"] for r in ids)})
    return out


def build_comply(verdicts, rules, chain, now, days=None, agent_id="", executions=None):
    items, per = filter_verdicts(verdicts, now, days, agent_id), {}
    for v in items:
        per.setdefault(v["agent_id"], []).append(v)

    def execution(v):
        known = (executions or {}).get(v.get("id"))
        if known:
            return known
        return {"status": "executed" if v.get("executed") else "", "demo": False}

    agents = []
    for aid, rows in per.items():
        c = Counter(v["decision"] for v in rows)
        agents.append({"agent_id": aid, "agent_name": rows[0]["agent_name"], "mode": rows[0].get("mode"), "total": len(rows), "allow": c.get("allow", 0), "revise": c.get("revise", 0),
                       "deny": c.get("deny", 0), "needs_approval": c.get("needs_approval", 0),
                       "held_pct": round(100 * (len(rows) - c.get("allow", 0)) / len(rows), 1),
                       # Демо-исполнения не считаются реальными: они видны отдельной колонкой.
                       "executed": sum(1 for v in rows if execution(v)["status"] == "executed" and not execution(v).get("demo")),
                       "executed_demo": sum(1 for v in rows if execution(v)["status"] == "executed" and execution(v).get("demo")),
                       "reconciled_manual": sum(1 for v in rows if execution(v).get("reconciled_manual")),
                       "approved_not_executed": sum(1 for v in rows if execution(v)["status"] == "approved")})
    agents.sort(key=lambda a: -a["total"])
    rh = hashlib.sha256(json.dumps(rules, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()
    return {"generated_at": now.isoformat(timespec="seconds"), "period": {"days": days, "agent_id": agent_id or None, "from": items[-1]["ts"] if items else None, "to": items[0]["ts"] if items else None},
            "report": build_report(items), "agents": agents, "mandates": sorted({(v.get("mandate_hash") or "")[:10] for v in items if v.get("mandate_hash")}),
            "rules_hash": rh, "chain": chain, "controls": controls_coverage(items, rules)}


def comply_csv(verdicts, now, days, agent_id=""):
    return Ledger.to_csv(reversed(filter_verdicts(verdicts, now, days, agent_id)))
