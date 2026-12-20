"""Согласования (этап 4): задача на действие, TTL, lease, одноразовость и журнал.

Задача фиксирует действие агента и доказательства на момент вердикта. Согласование
действительно только для тех же action_id/params_hash/policy_hash и той же версии
мандата; переходы пишутся в append-only журнал с цепочкой хэшей. Исполнение идёт
через lease с монотонным fencing_token, поэтому два исполнителя не отправят заявку
дважды. Контракт: contracts/RUNTIME_APPROVALS.md.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import threading
import uuid
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

from .contracts import canonical_json, digest
from finvex.storage.repositories import ApprovalRepository, utc_iso
from finvex.utils.errors import DuplicateError

APPROVAL_TTL_DEFAULT = 900
APPROVAL_TTL_MIN, APPROVAL_TTL_MAX = 60, 3600
LEASE_DEFAULT = 30
LEASE_MIN, LEASE_MAX = 1, 120
GENESIS = "0" * 64

STATUSES = ("awaiting_approval", "approved", "denied", "expired", "executing", "executed", "failed", "unknown", "cancelled")
TRANSITIONS = {
    "awaiting_approval": ("approved", "denied", "expired", "cancelled"),
    "approved": ("executing", "expired", "cancelled"),
    "executing": ("executed", "failed", "unknown"),
    "unknown": ("executed", "failed"),
}
ACTIVE_STATUSES = ("approved", "executing", "executed", "unknown")
TASK_FIELDS = ("task_id", "approval_id", "verdict_id", "action_id", "agent_id", "mandate_id", "mandate_version",
               "params_hash", "policy_hash", "policy_version", "mandate_structure_hash", "directive_hash",
               "data_snapshot_id", "action_fingerprint", "broker_idempotency_key", "fencing_token", "intent",
               "status", "created_at", "expires_at", "approved_by", "approved_at", "consumed_at",
               "lease_owner", "lease_until", "broker_ref", "unknown_since", "reason")


from finvex.core.errors import ApprovalError


def _clamp(value: int, low: int, high: int) -> int:
    return max(low, min(high, int(value)))


def _env_seconds(name: str, default: int, low: int, high: int) -> int:
    try:
        return _clamp(int(float(os.environ.get(name, default))), low, high)
    except (TypeError, ValueError):
        return default


def _num(value):
    """Нормализация числа для хэша: целые как int, null и отсутствие поля одинаковы."""
    if value in (None, ""):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return value
    if not math.isfinite(number):
        return value
    return int(number) if number == int(number) else round(number, 10)


def params_hash(intent: dict) -> str:
    """Канонический хэш только параметров действия, без обоснования и claims."""
    intent = intent or {}
    return digest({
        "action": str(intent.get("action") or "place_order").lower(),
        "symbol": str(intent.get("symbol") or "").strip().upper(),
        "side": str(intent.get("side") or "").strip().lower(),
        "quantity": _num(intent.get("quantity")),
        "order_type": str(intent.get("order_type") or "market").strip().lower(),
        "limit_price": _num(intent.get("limit_price")),
        "mandate_id": str(intent.get("mandate_id") or ""),
    })


def approval_fingerprint(agent_id: str, intent: dict, ph: str, evidence: dict, mandate: Optional[dict]) -> str:
    """Композитная привязка согласования: меняется любое из полей — согласование недействительно."""
    mandate = mandate or {}
    evidence = evidence or {}
    return digest({
        "agent_id": agent_id,
        "action_id": str((intent or {}).get("action_id") or ""),
        "params_hash": ph,
        "policy_hash": str(evidence.get("policy_hash") or ""),
        "mandate_version": mandate.get("version"),
        "mandate_structure_hash": str(mandate.get("structure_hash") or ""),
        "directive_hash": str(mandate.get("directive_hash") or ""),
        "data_snapshot_id": str(evidence.get("data_snapshot_id") or ""),
    })


class ApprovalStore:
    """Задачи согласования. С db=... — SQLite, иначе память процесса (demo)."""

    def __init__(self, db=None, *, clock: Optional[Callable[[], datetime]] = None,
                 ttl_s: Optional[int] = None, lease_s: Optional[int] = None) -> None:
        self.db = db
        self.repo = ApprovalRepository(db) if db is not None else None
        self.clock = clock or datetime.now
        self.ttl_s = ttl_s if ttl_s is not None else _env_seconds("FINVEX_APPROVAL_TTL_S", APPROVAL_TTL_DEFAULT, APPROVAL_TTL_MIN, APPROVAL_TTL_MAX)
        self.lease_s = lease_s if lease_s is not None else _env_seconds("FINVEX_EXECUTION_LEASE_S", LEASE_DEFAULT, LEASE_MIN, LEASE_MAX)
        self._lock = threading.RLock()
        self._tasks: dict[str, dict] = {}
        self._log: list = []
        self._last = GENESIS
        if self.db is not None:
            self._load()

    # ---- служебное -------------------------------------------------------
    def _load(self) -> None:
        for row in self.repo.list_tasks():
            self._tasks[row["approval_id"]] = self._row_to_task(row)
        self._log = self.repo.list_log()
        self._last = self._log[-1]["hash"] if self._log else GENESIS

    @staticmethod
    def _iso(dt: datetime) -> str:
        return utc_iso(dt)

    @classmethod
    def _created_key(cls, task: dict):
        dt = cls._dt(task.get("created_at"))
        if dt is None:
            return datetime.min.replace(tzinfo=timezone.utc)
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)

    @staticmethod
    def _dt(value: str) -> Optional[datetime]:
        try:
            return datetime.fromisoformat(str(value))
        except (TypeError, ValueError):
            return None

    def _row_to_task(self, row: dict) -> dict:
        task = {k: row.get(k) for k in TASK_FIELDS}
        raw = row.get("intent")
        task["intent"] = json.loads(raw) if isinstance(raw, str) else (raw or {})
        return task

    def _save(self, task: dict) -> None:
        if self.db is not None:
            self.repo.update_task(task)
        self._tasks[task["approval_id"]] = dict(task)

    def _read(self, approval_id: str) -> Optional[dict]:
        task = self._tasks.get(approval_id)
        return dict(task) if task else None

    def _require(self, approval_id: str) -> dict:
        task = self._read(approval_id)
        if task is None:
            raise ApprovalError("approval_not_found", "согласование не найдено", 404)
        return task

    def _expire_if_needed(self, task: dict) -> dict:
        if task["status"] in ("awaiting_approval", "approved") and self._dt(task["expires_at"]) and self._dt(task["expires_at"]) <= self.clock():
            task["reason"] = "истёк срок согласования"
            self._transition(task, "expired", "время", task["reason"])
        return task

    def _transition(self, task: dict, to: str, actor: str, reason: str = "", token: Optional[int] = None) -> None:
        current = task["status"]
        if to not in TRANSITIONS.get(current, ()):
            raise ApprovalError("approval_state", f"переход {current} → {to} невозможен", 409)
        updated = dict(task)
        updated["status"] = to
        if reason:
            updated["reason"] = str(reason)[:400]
        if to == "approved":
            updated["approved_by"] = str(actor or "")[:120]
            updated["approved_at"] = self._iso(self.clock())
        if self.db is not None:
            fields = {k: updated.get(k) for k in ("approved_by", "approved_at", "consumed_at", "lease_owner",
                                                  "lease_until", "broker_ref", "unknown_since", "reason", "fencing_token")}
            if not self.repo.transition(task["task_id"], current, to, fields):
                raise ApprovalError("approval_state", f"переход {current} → {to} невозможен: состояние изменилось", 409)
            self._tasks[updated["approval_id"]] = updated
        else:
            self._tasks[updated["approval_id"]] = updated
        task.update(updated)
        updated_task = self._tasks[updated["approval_id"]]
        self._append_log(updated_task, "approval", current, to, actor, reason, token)

    def _append_log(self, task: dict, step: str, from_status: Optional[str], to_status: str,
                    actor: str, reason: str = "", token: Optional[int] = None, manual: bool = False) -> str:
        seq = len(self._log) + 1
        body = {
            "task_id": task["task_id"], "approval_id": task["approval_id"], "step": step,
            "from": from_status, "to": to_status, "actor": str(actor or "")[:120],
            "ts": self._iso(self.clock()), "reason": str(reason or "")[:400],
            "manual": bool(manual),
            "action_id": task["action_id"], "params_hash": task["params_hash"],
            "action_fingerprint": task["action_fingerprint"], "policy_hash": task["policy_hash"],
            "mandate_version": task.get("mandate_version"),
            "mandate_structure_hash": task.get("mandate_structure_hash") or "",
            "directive_hash": task.get("directive_hash") or "",
            "data_snapshot_id": task.get("data_snapshot_id") or "",
            "fencing_token": token if token is not None else int(task.get("fencing_token") or 0),
        }
        entry = {"seq": seq, "prev": self._last, "data": body}
        entry["hash"] = hashlib.sha256((self._last + canonical_json(entry)).encode("utf-8")).hexdigest()
        if self.db is not None:
            self.repo.append_chain(entry)
        self._log.append(entry)
        self._last = entry["hash"]
        return entry["hash"]

    # ---- создание и чтение ----------------------------------------------
    def create(self, *, agent_id: str, intent: dict, mandate: Optional[dict], evidence: dict,
               verdict_id: str = "", now: Optional[datetime] = None) -> dict:
        with self._lock:
            now = now or self.clock()
            ph = params_hash(intent)
            fingerprint = approval_fingerprint(agent_id, intent, ph, evidence, mandate)
            existing = self.find_active(str((intent or {}).get("action_id") or ""), fingerprint)
            if existing:
                return self.public(existing)
            suffix = uuid.uuid4().hex[:12]
            approval_id = "apr_" + suffix
            task = {
                "task_id": "task_" + suffix, "approval_id": approval_id, "verdict_id": verdict_id,
                "action_id": str((intent or {}).get("action_id") or ""), "agent_id": agent_id,
                "mandate_id": (mandate or {}).get("id") or str((intent or {}).get("mandate_id") or ""),
                "mandate_version": (mandate or {}).get("version"),
                "params_hash": ph, "policy_hash": str((evidence or {}).get("policy_hash") or ""),
                "policy_version": str((evidence or {}).get("policy_version") or ""),
                "mandate_structure_hash": str((mandate or {}).get("structure_hash") or ""),
                "directive_hash": str((mandate or {}).get("directive_hash") or ""),
                "data_snapshot_id": str((evidence or {}).get("data_snapshot_id") or ""),
                "action_fingerprint": fingerprint, "broker_idempotency_key": approval_id,
                "fencing_token": 0, "intent": dict(intent or {}), "status": "awaiting_approval",
                "created_at": self._iso(now), "expires_at": self._iso(now + timedelta(seconds=self.ttl_s)),
                "approved_by": None, "approved_at": None, "consumed_at": None,
                "lease_owner": None, "lease_until": None, "broker_ref": None, "unknown_since": None, "reason": None,
            }
            try:
                if self.db is not None and not self.repo.insert_if_absent(task):
                    raise ApprovalError("approval_conflict", "по этому действию уже есть активное согласование", 409)
            except ApprovalError:
                raise
            except DuplicateError as exc:
                raise ApprovalError("approval_conflict", "по этому действию уже есть активное согласование", 409) from exc
            self._tasks[approval_id] = dict(task)
            self._append_log(task, "create", None, "awaiting_approval", f"агент {agent_id}", "задача создана")
            return self.public(task)

    def get(self, approval_id: str) -> Optional[dict]:
        with self._lock:
            task = self._read(approval_id)
            if task is None:
                return None
            return self.public(self._expire_if_needed(task))

    def find_active(self, action_id: str, fingerprint: str) -> Optional[dict]:
        if not action_id:
            return None
        with self._lock:
            for task in self._tasks.values():
                if task["action_id"] == action_id and task["action_fingerprint"] == fingerprint and task["status"] in ACTIVE_STATUSES:
                    return self._expire_if_needed(dict(task))
            return None

    def list(self, status: str = "", limit: int = 200) -> list:
        with self._lock:
            items = [self._expire_if_needed(dict(t)) for t in self._tasks.values()]
        items.sort(key=lambda t: self._created_key(t), reverse=True)
        if status:
            items = [t for t in items if t["status"] == status]
        return [self.public(t) for t in items[:max(1, min(int(limit or 200), 500))]]

    def public(self, task: dict) -> dict:
        """Карточка для API: задача, шаги и журнал переходов."""
        status = task["status"]
        approval_step = {"awaiting_approval": "pending", "denied": "denied", "expired": "expired",
                         "cancelled": "cancelled"}.get(status, "approved")
        execution_step = {"awaiting_approval": "blocked", "approved": "ready", "executing": "executing",
                          "executed": "executed", "failed": "failed", "unknown": "unknown",
                          "cancelled": "blocked", "expired": "blocked", "denied": "blocked"}.get(status, "blocked")
        log = [entry["data"] for entry in self.log(task["approval_id"])]
        demo = str(task.get("broker_ref") or "").startswith("demo:")
        note = str(task.get("reason") or "") if status in ("approved", "unknown", "failed") else ""
        reconciled_manual = any(e.get("step") == "reconcile" and e.get("manual") for e in log)
        return {**task, "steps": {"approval": approval_step, "execution": execution_step},
                "log": log, "ttl_s": self.ttl_s, "lease_s": self.lease_s,
                "demo": demo, "execution_note": note, "reconciled_manual": reconciled_manual}

    def log(self, approval_id: str) -> list:
        with self._lock:
            return [entry for entry in self._log if entry["data"]["approval_id"] == approval_id]

    def verify(self) -> dict:
        """Проверить цепочку хэшей журнала согласований."""
        prev = GENESIS
        for entry in self._log:
            body = {"seq": entry["seq"], "prev": entry["prev"], "data": entry["data"]}
            ok = entry["prev"] == prev and entry["hash"] == hashlib.sha256((prev + canonical_json(body)).encode("utf-8")).hexdigest()
            if not ok:
                return {"ok": False, "checked": entry["seq"], "broken_at": entry["seq"]}
            prev = entry["hash"]
        return {"ok": True, "checked": len(self._log), "head": prev}

    # ---- решения оператора ----------------------------------------------
    def approve(self, approval_id: str, actor: str, reason: str = "") -> dict:
        with self._lock:
            task = self._expire_if_needed(self._require(approval_id))
            if task["status"] == "expired":
                raise ApprovalError("approval_expired", "срок согласования истёк", 410)
            if task["status"] != "awaiting_approval":
                raise ApprovalError("approval_state", f"согласование в статусе {task['status']}", 409)
            actor = str(actor or "").strip()[:120] or "оператор"
            if actor == task["agent_id"]:
                raise ApprovalError("approval_forbidden", "агент не может утверждать собственную задачу", 403)
            self._transition(task, "approved", actor, reason)
            return self.public(task)

    def deny(self, approval_id: str, actor: str, reason: str) -> dict:
        if not str(reason or "").strip():
            raise ApprovalError("bad_request", "для отказа нужна причина", 422)
        with self._lock:
            task = self._expire_if_needed(self._require(approval_id))
            if task["status"] == "expired":
                raise ApprovalError("approval_expired", "срок согласования истёк", 410)
            if task["status"] != "awaiting_approval":
                raise ApprovalError("approval_state", f"согласование в статусе {task['status']}", 409)
            actor = str(actor or "").strip()[:120] or "оператор"
            if actor == task["agent_id"]:
                raise ApprovalError("approval_forbidden", "агент не может отклонять собственную задачу", 403)
            self._transition(task, "denied", actor, reason)
            return self.public(task)

    def cancel(self, approval_id: str, actor: str, reason: str = "") -> dict:
        with self._lock:
            task = self._expire_if_needed(self._require(approval_id))
            if task["status"] in ("executing", "executed", "unknown"):
                raise ApprovalError("approval_state", "задача уже в исполнении: отмена невозможна", 409)
            if task["status"] in ("denied", "expired", "cancelled"):
                return self.public(task)
            self._transition(task, "cancelled", actor, reason or "отменено оператором")
            return self.public(task)

    def invalidate(self, approval_id: str, actor: str, reason: str) -> dict:
        with self._lock:
            task = self._require(approval_id)
            if task["status"] in ("awaiting_approval", "approved"):
                self._transition(task, "cancelled", actor, reason)
            return self.public(task)

    def note(self, approval_id: str, actor: str, reason: str) -> dict:
        """Записать в журнал событие без смены статуса (например, исполнение не подключено)."""
        with self._lock:
            task = self._require(approval_id)
            task["reason"] = str(reason or "")[:400]
            self._save(task)
            self._append_log(task, "execution", task["status"], task["status"], actor, reason)
            return self.public(task)

    # ---- исполнение ------------------------------------------------------
    def claim(self, approval_id: str, owner: str) -> dict:
        """Атомарно захватить lease исполнения и увеличить fencing_token."""
        with self._lock:
            task = self._expire_if_needed(self._require(approval_id))
            if task["status"] == "executing":
                raise ApprovalError("approval_busy", "исполнение уже выполняется другим обработчиком", 409)
            if task["status"] != "approved":
                raise ApprovalError("approval_state", f"согласование в статусе {task['status']}", 409)
            token = int(task.get("fencing_token") or 0) + 1
            now = self.clock()
            lease_until = self._iso(now + timedelta(seconds=self.lease_s))
            if self.db is not None:
                fields = {"fencing_token": token, "lease_owner": owner, "lease_until": lease_until,
                          "consumed_at": self._iso(now)}
                if not self.repo.transition(task["task_id"], "approved", "executing", fields):
                    raise ApprovalError("approval_busy", "lease исполнения уже занят", 409)
            task.update({"status": "executing", "fencing_token": token, "lease_owner": owner,
                         "lease_until": lease_until, "consumed_at": self._iso(now)})
            self._tasks[task["approval_id"]] = dict(task)
            self._append_log(task, "execution", "approved", "executing", owner, "lease захвачен", token)
            return self.public(task)

    def finish(self, approval_id: str, token: int, to: str, *, broker_ref: str = "", reason: str = "") -> dict:
        if to not in ("executed", "failed", "unknown"):
            raise ValueError("итог исполнения: executed, failed или unknown")
        with self._lock:
            task = self._require(approval_id)
            if task["status"] != "executing" or int(task.get("fencing_token") or 0) != int(token):
                raise ApprovalError("approval_state", "результат от устаревшего исполнителя", 409)
            now = self._iso(self.clock())
            task["status"] = to
            task["lease_owner"] = None
            task["lease_until"] = None
            if broker_ref:
                task["broker_ref"] = str(broker_ref)[:120]
            if to == "unknown":
                task["unknown_since"] = now
            task["reason"] = str(reason or "")[:400] or task.get("reason")
            self._save(task)
            self._append_log(task, "execution", "executing", to, "runtime", reason, token)
            return self.public(task)

    def reconcile(self, approval_id: str, to: str, *, broker_ref: str = "", reason: str = "",
                  actor: str = "сверка", manual: bool = False) -> dict:
        """Сверка с брокером: unknown → executed | failed. Автоматического повтора нет."""
        if to not in ("executed", "failed"):
            raise ValueError("сверка: executed или failed")
        if to == "executed" and not str(broker_ref or "").strip() and not manual:
            raise ApprovalError("bad_request", "для сверки в executed нужен broker_ref или подтверждение без брокера", 422)
        with self._lock:
            task = self._require(approval_id)
            if task["status"] != "unknown":
                raise ApprovalError("approval_state", "сверка возможна только для неизвестного исхода", 409)
            task["status"] = to
            if broker_ref:
                task["broker_ref"] = str(broker_ref)[:120]
            task["reason"] = str(reason or "")[:400] or task.get("reason")
            self._save(task)
            self._append_log(task, "reconcile", "unknown", to, str(actor or "сверка")[:120], reason, manual=manual)
            return self.public(task)

    def stats(self) -> dict:
        with self._lock:
            items = [self._expire_if_needed(dict(t)) for t in self._tasks.values()]
        counts = {status: 0 for status in STATUSES}
        for task in items:
            counts[task["status"]] = counts.get(task["status"], 0) + 1
        return {"total": len(items), "by_status": counts}
