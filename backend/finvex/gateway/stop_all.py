"""Операторская остановка выполнения всех агентов (этап 5, шаг 4).

Это не то же самое, что ручной ``kill_switch``: stop-all дополнительно
блокирует исполнение на уровне порта/брокера и отменяет открытые заявки по
явной политике. Позиции не ликвидируются. Операция и причина пишутся в
хэш-журнал ``rule_log`` отдельной записью ``stop_all_agents``; если
``kill_switch`` ещё не включён, он включается как часть команды.
"""
from __future__ import annotations

import copy
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from finvex.core.portfolio import BrokerError, ReservationGate, as_utc

from .approvals import ApprovalError

POLICY_STATUSES = {
    "open_only": ("open",),
    "open_and_partial": ("open", "partially_filled"),
    "none": (),
}


@dataclass(frozen=True)
class StopAllReport:
    account_id: str
    run_id: str
    actor: str
    reason: str
    policy: str
    cancelled_orders: tuple[str, ...] = ()
    failed_orders: tuple[str, ...] = ()
    gate_stopped_before: bool = False
    gate_stopped_after: bool = False
    kill_switch_before: bool = False
    kill_switch_after: bool = False
    revoked_agents: tuple[str, ...] = ()
    cancelled_approvals: tuple[str, ...] = ()
    failed_approvals: tuple[str, ...] = ()
    released_reservations: tuple[str, ...] = ()
    journal_hash: Optional[str] = None


class StopAllAgentsService:
    def __init__(self, gateway, broker, gate: ReservationGate, *, account_id: str = "paper",
                 portfolio=None, clock=None, actor: str = "оператор") -> None:
        self.gateway = gateway
        self.broker = broker
        self.gate = gate
        self.portfolio = portfolio
        self.account_id = account_id
        self._clock = clock or getattr(gateway, "clock", None)
        self.actor = actor

    def _now(self) -> datetime:
        return as_utc(self._clock())

    def stop(self, reason: str = "остановка всех агентов", *, policy: str = "open_only",
             set_kill_switch: bool = True, revoke_agents: bool = True,
             cancel_pending_approvals: bool = True, fingerprint: str = "") -> StopAllReport:
        if policy not in POLICY_STATUSES:
            raise ValueError(f"policy: {', '.join(POLICY_STATUSES)}")
        run_id = "stop-" + uuid.uuid4().hex[:10]
        gate_before = bool(self.gate.agents_stopped)
        kill_before = bool((self.gateway.rules.get("kill_switch") or {}).get("enabled"))
        if not self.gate.agents_stopped:
            self.gate.agents_stopped = True
        if set_kill_switch and not kill_before:
            new_rules = copy.deepcopy(self.gateway.rules)
            new_rules.setdefault("kill_switch", {"enabled": False, "value": True})
            new_rules["kill_switch"]["enabled"] = True
            self.gateway.set_rules(
                new_rules, actor=self.actor, fingerprint=fingerprint or f"stop-all:{run_id}",
                reason=f"stop_all_agents: {reason}",
                metrics={"run_id": run_id, "account_id": self.account_id, "policy": policy})
        revoked_agents: list[str] = []
        if revoke_agents:
            for ag in list(self.gateway.agents.list()):
                if ag.revoked:
                    continue
                try:
                    self.gateway.set_agent_revoked(ag.id, True, cancel_waiting=False)
                    revoked_agents.append(ag.id)
                except Exception:
                    continue
        cancelled_approvals: list[str] = []
        failed_approvals: list[str] = []
        released_reservations: list[str] = []
        if cancel_pending_approvals:
            for status in ("awaiting_approval", "approved"):
                for card in self.gateway.approvals.list(status, 500):
                    aid = card["approval_id"]
                    if card.get("status") in ("executing", "executed", "unknown"):
                        continue
                    try:
                        self.gateway.approvals.cancel(aid, self.actor, f"stop_all_agents: {reason}")
                    except ApprovalError:
                        failed_approvals.append(aid)
                        continue
                    cancelled_approvals.append(aid)
                    if self.portfolio is not None:
                        try:
                            for row in self.portfolio.list_reservations(self.account_id):
                                if row.approval_id != aid or row.status not in ("held", "consumed"):
                                    continue
                                self.portfolio.release(row.reservation_id,
                                                       f"stop_all_agents: {reason}",
                                                       actor=self.actor)
                                released_reservations.append(row.reservation_id)
                        except Exception:
                            pass
        cancelled, failed = [], []
        statuses = POLICY_STATUSES[policy]
        if statuses:
            try:
                orders = list(self.broker.orders(self.account_id))
            except Exception:
                orders = []
            for state in orders:
                if state.status not in statuses:
                    continue
                ref = state.broker_ref or state.order_id
                try:
                    result = self.broker.cancel(ref)
                    if result.status == "cancelled":
                        cancelled.append(state.order_id)
                    else:
                        failed.append(f"{state.order_id}:{result.status}")
                except BrokerError as exc:
                    failed.append(f"{state.order_id}:{exc.kind}")
        kill_after = bool((self.gateway.rules.get("kill_switch") or {}).get("enabled"))
        metrics = {
            "run_id": run_id, "account_id": self.account_id, "policy": policy,
            "cancelled_orders": cancelled, "failed_orders": failed,
            "revoked_agents": revoked_agents, "cancelled_approvals": cancelled_approvals,
            "failed_approvals": failed_approvals, "released_reservations": released_reservations,
            "gate_stopped_before": gate_before, "gate_stopped_after": bool(self.gate.agents_stopped),
            "kill_switch_before": kill_before, "kill_switch_after": kill_after,
        }
        entry = self.gateway.record_operation(
            "stop_all_agents", actor=self.actor, reason=reason, metrics=metrics,
            fingerprint=fingerprint or f"stop-all:{run_id}")
        return StopAllReport(
            account_id=self.account_id, run_id=run_id, actor=self.actor, reason=reason,
            policy=policy, cancelled_orders=tuple(cancelled), failed_orders=tuple(failed),
            gate_stopped_before=gate_before, gate_stopped_after=bool(self.gate.agents_stopped),
            kill_switch_before=kill_before, kill_switch_after=kill_after,
            revoked_agents=tuple(revoked_agents),
            cancelled_approvals=tuple(cancelled_approvals),
            failed_approvals=tuple(failed_approvals),
            released_reservations=tuple(released_reservations),
            journal_hash=entry.get("hash"))

    def resume(self, reason: str = "возобновление выполнения", *, fingerprint: str = "") -> StopAllReport:
        """Снять execution-стоп; kill_switch оператор снимает отдельно."""
        gate_before = bool(self.gate.agents_stopped)
        kill_before = bool((self.gateway.rules.get("kill_switch") or {}).get("enabled"))
        self.gate.agents_stopped = False
        run_id = "resume-" + uuid.uuid4().hex[:10]
        entry = self.gateway.record_operation(
            "resume_agents", actor=self.actor, reason=reason,
            metrics={"run_id": run_id, "account_id": self.account_id,
                     "gate_stopped_before": gate_before, "gate_stopped_after": False,
                     "kill_switch_before": kill_before, "kill_switch_after": kill_before},
            fingerprint=fingerprint or f"resume-agents:{run_id}")
        return StopAllReport(
            account_id=self.account_id, run_id=run_id, actor=self.actor, reason=reason,
            policy="resume", gate_stopped_before=gate_before, gate_stopped_after=False,
            kill_switch_before=kill_before, kill_switch_after=kill_before,
            journal_hash=entry.get("hash"))
