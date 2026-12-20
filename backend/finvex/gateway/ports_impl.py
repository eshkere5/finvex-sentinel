"""Реализации портов: журнал как VerdictSink, шина как VerdictObserver."""
from __future__ import annotations


class LedgerSink:
    def __init__(self, ledger) -> None:
        self.ledger = ledger

    def append(self, verdict: dict) -> str:
        return self.ledger.append(verdict)

    def purge_agent(self, agent_id: str, ts: str) -> int:
        return self.ledger.purge_agent(agent_id, ts)


class MonitorBusObserver:
    """Наблюдатель вердиктов: публикует событие и тайминги в шину (monitor читает журнал)."""

    def __init__(self, gateway) -> None:
        self.gateway = gateway

    def on_verdict(self, verdict: dict, timing: dict) -> None:
        self.gateway._announce(verdict, timing)
