"""Модуль «Журнал и аудит»: проверка хэш-цепочки и лента записей. Читает только Ledger."""
from __future__ import annotations
from .ledger import GENESIS, Ledger


def build_audit(ledger: Ledger, tail: int = 15, strip: int = 48) -> dict:
    chain, rows = ledger.verify(), ledger.rows()
    ent = []
    for r in reversed(rows[-max(1, min(tail, 100)):]):
        d = r["data"]; i = d.get("intent") or {}
        ent.append({"seq": r["seq"], "ts": d.get("ts"), "kind": d.get("kind") or "verdict", "agent": d.get("agent_name"), "decision": d.get("decision"),
                    "symbol": i.get("symbol"), "side": i.get("side"), "hash": r["hash"][:16]})
    br = chain.get("broken_at")
    blocks = [{"seq": r["seq"], "kind": r["data"].get("kind") or "verdict", "decision": r["data"].get("decision"), "bad": br is not None and r["seq"] >= br} for r in rows[-strip:]]
    return {"chain": chain, "count": len(rows), "head": chain.get("head") or (rows[-1]["hash"] if rows else GENESIS),
            "purges": sum(r["data"].get("kind") == "purge" for r in rows), "first_ts": rows[0]["data"].get("ts") if rows else None,
            "last_ts": rows[-1]["data"].get("ts") if rows else None, "entries": ent, "blocks": blocks}
