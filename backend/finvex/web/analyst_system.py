"""Мост между чат-аналитиком и работающим шлюзом Finvex.

Чату доступны только безопасные операции:
- снимок состояния (модули, агенты, вердикты, монитор);
- прогон решения в песочнице (без записи в рабочий журнал);
- проверка фактов по рыночному контексту.

Песочница и проверка фактов используют настоящие объекты шлюза, поэтому ответы
аналитика опираются на те же правила и данные, что и остальная система.
"""
from __future__ import annotations

from typing import Any


class AnalystSystem:
    def __init__(self, gw: Any, sandbox: Any) -> None:
        self.gw, self.sandbox = gw, sandbox

    def brief(self) -> str:
        """Короткая строка о подключении — попадает в системный промпт."""
        try:
            modules = self.gw.modules.list()
            enabled = sum(1 for m in modules if m.get("enabled"))
            stats = self.gw.stats()
            mode = "демо" if getattr(self.gw, "demo", False) else "рабочий"
            return f"{mode} режим; модулей {enabled} из {len(modules)}; вердиктов в журнале {stats.get('all_time', 0)}."
        except Exception:
            return "шлюз доступен."

    def snapshot(self) -> dict:
        """Компактный снимок системы без ключей и секретов."""
        modules = []
        try:
            modules = [{"id": m.get("id"), "title": m.get("title"), "enabled": bool(m.get("enabled"))}
                       for m in self.gw.modules.list()]
        except Exception:
            pass

        agents = []
        try:
            agents = [{"id": a.id, "name": a.name, "kind": a.kind, "mode": a.mode, "revoked": bool(a.revoked)}
                      for a in self.gw.agents.list()]
        except Exception:
            pass

        recent = []
        try:
            for v in self.gw.list_verdicts(12):
                intent = v.get("intent") or {}
                recent.append({
                    "ts": v.get("ts"),
                    "agent": v.get("agent_name"),
                    "symbol": intent.get("symbol"),
                    "side": intent.get("side"),
                    "quantity": intent.get("quantity"),
                    "decision": v.get("decision"),
                    "reasons": list(v.get("reasons") or [])[:3],
                })
        except Exception:
            pass

        stats = {}
        try:
            stats = self.gw.stats()
        except Exception:
            pass

        monitor = {}
        try:
            raw = self.gw.monitor()
            monitor = {
                "total": raw.get("total"),
                "flags": list(raw.get("flags") or [])[:8],
                "agents": [
                    {"agent": a.get("agent_name"), "total": a.get("total"), "held_pct": a.get("held_pct"),
                     "top_rules": list(a.get("top_rules") or [])[:3]}
                    for a in (raw.get("agents") or [])[:8]
                ],
            }
        except Exception:
            pass

        verify = {}
        try:
            vs = self.gw.verifier.stats()
            verify = {k: vs.get(k) for k in ("runs", "ok", "warn", "fail", "avg_trust", "last_ts")}
        except Exception:
            pass

        return {
            "mode": "demo" if getattr(self.gw, "demo", False) else "real",
            "modules": modules,
            "agents": agents,
            "stats": stats,
            "recent_verdicts": recent,
            "monitor": monitor,
            "verify": verify,
        }

    def simulate(self, symbol: str, note: str = "", mode: str = "analyst") -> dict:
        """Прогнать решение через песочницу: контекст → аналитик → защитный слой."""
        if mode == "rules":
            return self.sandbox.rules_check(symbol)
        out = self.sandbox.run("", str(symbol), str(note or ""), source="analyst")
        decision = out.get("model") or {}
        verdict = out.get("verdict") or {}
        context = out.get("context") or verdict.get("context") or {}
        return {
            "ok": bool(out.get("ok")),
            "symbol": out.get("symbol") or str(symbol).strip().upper(),
            "source": "analyst",
            "action": decision.get("action"),
            "confidence": decision.get("confidence"),
            "rationale": decision.get("rationale"),
            "decision": verdict.get("decision"),
            "reasons": list(verdict.get("reasons") or []),
            "codes": list(verdict.get("codes") or []),
            "checks": [
                {"rule": c.get("rule_id"), "status": c.get("status"), "message": c.get("message")}
                for c in (verdict.get("checks") or [])[:10]
            ],
            "suggested_quantity": verdict.get("suggested_quantity"),
            "agent_message": verdict.get("agent_message") or out.get("note"),
            "price": context.get("price"),
            "regime": context.get("regime"),
            "adx": context.get("adx"),
            "rsi14": context.get("rsi14"),
            "data_age_min": context.get("data_age_min"),
            "timing_ms": out.get("timing_ms"),
            "note": out.get("note") or "Прогон в песочнице: в рабочий журнал не записан, заявка никуда не отправлена.",
        }

    def verify(self, text: str, tolerance_pct: float = 2.0) -> dict:
        """Проверить числовые утверждения по актуальному рыночному контексту."""
        return self.gw.verify({"text": str(text or "")[:4000], "tolerance_pct": tolerance_pct}, "Аналитик Finvex")
