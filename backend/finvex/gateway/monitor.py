"""Модуль «Мониторинг агентов»: доля остановленных намерений по журналу вердиктов. Только чтение."""
from __future__ import annotations
from collections import Counter

ROLL, MAX_POINTS = 5, 60
LEVEL = {"allow": "DEFAULT", "revise": "WARNING", "deny": "ERROR", "needs_approval": "WARNING"}   # уровни как в трассировке Langfuse


def _rate(rows):
    return round(100 * sum(v["decision"] != "allow" for v in rows) / len(rows), 1) if rows else 0.0


def _series(rows_new_first, roll=ROLL):
    seq = [0 if v["decision"] == "allow" else 1 for v in reversed(rows_new_first)]
    out = []
    for i in range(len(seq)):
        w = seq[max(0, i - roll + 1): i + 1]
        out.append({"i": i + 1, "held_pct": round(100 * sum(w) / len(w), 1), "decision": "allow" if seq[i] == 0 else "held"})
    return out[-MAX_POINTS:]


def build_monitor(verdicts, titles, window=20):
    by = {}
    for v in verdicts:
        by.setdefault(v["agent_id"], []).append(v)
    agents = []
    for aid, rows in by.items():
        c, total = Counter(v["decision"] for v in rows), len(rows)
        recent, prev = rows[:window], rows[window:window * 2]
        held, rep = Counter(), Counter()
        for v in rows:
            if v["decision"] != "allow":
                held.update(v.get("codes") or [])
                rep[(v["intent"]["symbol"], v["intent"]["side"])] += 1
        trend = None
        if len(prev) >= 5 and len(recent) >= 5:
            d = round(_rate(recent) - _rate(prev), 1)
            trend = {"recent_held_pct": _rate(recent), "previous_held_pct": _rate(prev), "delta": d, "label": "хуже" if d >= 10 else "лучше" if d <= -10 else "без изменений"}
        agents.append({"agent_id": aid, "agent_name": rows[0]["agent_name"], "total": total, "allow": c.get("allow", 0), "revise": c.get("revise", 0), "deny": c.get("deny", 0),
                       "needs_approval": c.get("needs_approval", 0),
                       "held_pct": _rate(rows), "last_ts": rows[0]["ts"], "trend": trend, "series": _series(rows),
                       "repeats": [{"symbol": s, "side": d, "count": n} for (s, d), n in rep.most_common(3) if n >= 3],
                       "top_rules": [{"rule_id": r, "title": titles.get(r, r), "count": n} for r, n in held.most_common(3)]})
    agents.sort(key=lambda a: (-a["held_pct"], -a["total"]))
    flags = []
    for a in agents:
        n = a["agent_name"]
        if a["repeats"]:
            flags.append({"agent_id": a["agent_id"], "agent_name": n, "kind": "repeat", "level": "WARNING", "text": "Повторяет отклонённое: " + ", ".join(f"{r['symbol']} {r['side']} ×{r['count']}" for r in a["repeats"])})
        if a["trend"] and a["trend"]["label"] == "хуже":
            flags.append({"agent_id": a["agent_id"], "agent_name": n, "kind": "drift", "level": "WARNING", "text": f"Доля остановленных выросла на {a['trend']['delta']} п.п. ({a['trend']['previous_held_pct']}% → {a['trend']['recent_held_pct']}%)"})
        if a["total"] >= 10 and a["held_pct"] >= 60:
            flags.append({"agent_id": a["agent_id"], "agent_name": n, "kind": "high", "level": "ERROR", "text": f"Больше половины намерений не прошли: {a['held_pct']}%"})
    return {"agents": agents, "flags": flags, "total": len(verdicts), "timeline": _series(verdicts), "roll": ROLL}
