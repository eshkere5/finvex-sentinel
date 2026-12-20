"""Шлюз: принимает намерения агентов, проверяет по правилам и контексту, пишет журнал.

Принципы: fail-closed (любая ошибка означает отказ), агент не получает токен брокера,
исполнение возможно только в режиме enforce и только если подключён включённый адаптер.
"""
from __future__ import annotations

import hashlib
import os
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Callable, Optional

from finvex.core.models import MSK, InstrumentId, OrderRequest, OrderType, Side

from . import rules as R
from .agents import Agent
from finvex.modules import ModuleDisabled

from .models import Check, Intent, Verdict, now_iso
from finvex.core.errors import ApprovalError
from .models import SYMBOL_RE
from .contracts import ENGINE_VERSION, canonical_json
from .evidence import policy_hash as evidence_policy_hash, policy_version as evidence_policy_version
import time
from datetime import datetime, timedelta


class GatewayError(Exception):
    def __init__(self, code: str, message: str, http: int = 400) -> None:
        super().__init__(message)
        self.code, self.http = code, http


LEVEL = {"allow": "DEFAULT", "revise": "WARNING", "deny": "ERROR", "needs_approval": "WARNING"}


class Gateway:
    _compose_hook = None

    def __init__(self, data_dir: "str | Path | None", prices: PriceSource, portfolio: Optional[PaperPortfolio] = None,
                 clock: Optional[Callable[[], datetime]] = None, executor=None, execution_enabled: bool = False,
                 idempotency_ttl_s: Optional[float] = None) -> None:
        self.data_dir = Path(data_dir) if data_dir else None
        self.clock = clock or (lambda: datetime.now(MSK))
        self._tick_cache: dict = {}
        self.executor, self.execution_enabled = executor, execution_enabled
        self.idempotency_ttl_s = float(idempotency_ttl_s if idempotency_ttl_s is not None
                                        else os.environ.get("FINVEX_IDEMPOTENCY_TTL_S", "604800"))
        # Допустимый уход цены от момента проверки при approve → execute, проценты.
        self.approval_price_tolerance_pct = max(0.0, min(100.0, float(os.environ.get("FINVEX_APPROVAL_PRICE_TOLERANCE_PCT", "0.5"))))
        self._lock = threading.RLock()
        self._verdicts: "list[dict]" = []
        self._by_id: dict = {}
        self._by_client: dict = {}
        self._by_idem: dict = {}
        self._by_action: dict = {}
        self._rule_log: list = []
        self.runtime = None
        hook = type(self)._compose_hook
        if hook is None:
            raise RuntimeError("Gateway не скомпонован: импортируйте finvex.gateway или используйте build_gateway")
        hook(self, prices, portfolio)

    def _reindex(self) -> None:
        self._verdicts, self._by_id, self._by_client, self._by_idem, self._by_action = [], {}, {}, {}, {}
        for row in self.ledger.rows():
            if row["data"].get("kind") == "purge":     # контрольная запись об удалении агента: это не вердикт
                continue
            self._index({**row["data"], "ledger_hash": row["hash"]})

    def delete_agent(self, agent_id: str) -> dict:
        """Удаляет агента, его ключи и все его вердикты. В журнале остаётся одна контрольная запись без содержимого."""
        with self._lock:
            if self.agents.get(agent_id) is None:
                raise GatewayError("not_found", "агент не найден", 404)
            removed = self.sink.purge_agent(agent_id, now_iso(self.clock()))
            self.agents.delete(agent_id)
            self._reindex()
            return {"deleted": agent_id, "removed_verdicts": removed}

    def _index(self, v: dict) -> None:
        self._verdicts.append(v)
        self._by_id[v["id"]] = v
        intent = v.get("intent") or {}
        self._by_client[(v["agent_id"], intent.get("client_id"))] = v["id"]
        idem = intent.get("idempotency_key") or intent.get("client_id")
        if idem:
            self._by_idem[(v["agent_id"], idem)] = v["id"]
        if intent.get("action_id"):
            self._by_action[(v["agent_id"], intent["action_id"])] = v["id"]

    def set_rules(self, rules: dict, actor: str = "система", fingerprint: str = "", *,
                  reason: str = "", metrics: Optional[dict] = None) -> dict:
        with self._lock:
            before = dict(self.rules or {})
            after = R.normalize(rules)
            self.rules = after
            R.save_rules(self.rules_path, self.rules)
            was = bool((before.get("kill_switch") or {}).get("enabled"))
            now = bool((after.get("kill_switch") or {}).get("enabled"))
            if was != now:
                prev = self._rule_log[-1]["hash"] if self._rule_log else "0" * 64
                data = {"rule": "kill_switch", "from": was, "to": now,
                        "actor": str(actor or "система")[:120],
                        "fingerprint": str(fingerprint or "")[:64],
                        "ts": now_iso(self.clock())}
                if reason:
                    data["reason"] = str(reason)[:120]
                if metrics:
                    data["metrics"] = metrics
                body = {"seq": len(self._rule_log) + 1, "prev": prev, "data": data}
                entry = {**body, "hash": hashlib.sha256((prev + canonical_json(body)).encode("utf-8")).hexdigest()}
                if self.rule_log is not None:
                    self.rule_log.append_chain(entry)
                self._rule_log.append(entry)
                if was and not now:
                    # По умолчанию отложенные заявки не исполняются автоматически:
                    # оператор выбирает «исполнить» или «отменить».
                    self._last_kill_off_deferred = len(self.kill_switch_deferred())
            return self.rules

    def rule_audit_log(self) -> list:
        with self._lock:
            return [{**entry["data"], "seq": entry["seq"], "hash": entry["hash"]} for entry in self._rule_log]

    def record_operation(self, rule: str, *, actor: str, reason: str = "",
                         metrics: Optional[dict] = None, fingerprint: str = "") -> dict:
        """Записать операцию (не переключение правила) в тот же хэш-журнал."""
        with self._lock:
            prev = self._rule_log[-1]["hash"] if self._rule_log else "0" * 64
            data = {"rule": str(rule)[:64], "actor": str(actor or "система")[:120],
                    "fingerprint": str(fingerprint or "")[:64],
                    "ts": now_iso(self.clock()), "reason": str(reason)[:120]}
            if metrics:
                data["metrics"] = metrics
            body = {"seq": len(self._rule_log) + 1, "prev": prev, "data": data}
            entry = {**body, "hash": hashlib.sha256(
                (prev + canonical_json(body)).encode("utf-8")).hexdigest()}
            if self.rule_log is not None:
                self.rule_log.append_chain(entry)
            self._rule_log.append(entry)
            return {**data, "seq": entry["seq"], "hash": entry["hash"]}

    def rule_audit_verify(self) -> dict:
        """Проверить хэш-цепочку журнала переключений правил."""
        prev = "0" * 64
        for entry in self._rule_log:
            body = {"seq": entry["seq"], "prev": entry["prev"], "data": entry["data"]}
            expected = hashlib.sha256((prev + canonical_json(body)).encode("utf-8")).hexdigest()
            if entry["prev"] != prev or entry["hash"] != expected:
                return {"ok": False, "checked": entry["seq"], "broken_at": entry["seq"]}
            prev = entry["hash"]
        return {"ok": True, "checked": len(self._rule_log), "head": prev}

    def _kill_switch_enabled(self) -> bool:
        return bool((self.rules.get("kill_switch") or {}).get("enabled"))

    @staticmethod
    def _approval_threshold(policy_rules: dict, mandate: Optional[dict], intent, ctx: dict) -> Optional[dict]:
        """Порог mandate/policy; 0/None выключает, а отсутствие цены закрывает в needs_approval."""
        threshold = None
        source = ""
        if isinstance(mandate, dict) and mandate.get("approval_above_notional") is not None:
            try:
                threshold = float(mandate["approval_above_notional"])
                source = "mandate"
            except (TypeError, ValueError):
                threshold = None
        else:
            spec = (policy_rules or {}).get("approval_above_notional") or {}
            if spec.get("enabled"):
                try:
                    threshold = float(spec.get("value") or 0.0)
                    source = "rule"
                except (TypeError, ValueError):
                    threshold = None
        if threshold is None or threshold <= 0:
            return None
        price = None
        if getattr(intent, "order_type", "market") == "limit" and getattr(intent, "limit_price", None) is not None:
            price = float(intent.limit_price)
        elif isinstance(ctx, dict) and ctx.get("price") is not None:
            price = float(ctx["price"])
        if price is None:
            return {"triggered": True, "threshold": threshold, "source": source,
                    "notional": None, "reason": "no_price"}
        notional = float(intent.quantity) * price
        return {"triggered": notional >= threshold, "threshold": threshold, "source": source,
                "notional": notional, "reason": "threshold" if notional >= threshold else "below"}

    @staticmethod
    def _approval_threshold_message(info: dict) -> str:
        if info.get("notional") is None:
            return f"Нет цены для проверки порога согласования {info['threshold']:g}"
        return (f"Сумма заявки {info['notional']:g} не ниже порога согласования "
                f"{info['threshold']:g}: требуется решение оператора")

    def _approval_policy_hash(self, ag: Agent) -> str:
        """Версия политики для проверки согласования: флаг аварийной остановки — исполнение-гейт, не смена правил."""
        policy = dict(self._agent_rules(ag))
        kill = dict(policy.get("kill_switch") or {})
        kill["enabled"] = False
        policy["kill_switch"] = kill
        return evidence_policy_hash(policy)

    def _runtime_deny(self, v: Verdict, message: str) -> None:
        rule = "runtime_reservation"
        v.decision = "deny"
        v.execution_note = "Резерв не создан: заявка не отправлена"
        v.checks.append(Check(rule, "Резерв лимитов", "fail", message).to_dict())
        v.codes.append(rule)
        v.reasons.append(message)
        v.agent_message = f"Отказ: {message}"

    def _resume_deferred(self, marker: str) -> list:
        resumed = []
        for card in self.approvals.list("approved", 500):
            if marker not in str(card.get("reason") or ""):
                continue
            try:
                result = self._run_approved(card, "возобновление после остановки")
                resumed.append({"approval_id": card["approval_id"], "status": result.get("status")})
            except GatewayError as exc:
                resumed.append({"approval_id": card["approval_id"], "error": exc.code})
        return resumed

    def kill_switch_deferred(self) -> list:
        return [card for card in self.approvals.list("approved", 500)
                if "аварийная остановка" in str(card.get("reason") or "")]

    def resolve_kill_switch_deferred(self, execute: bool, actor: str = "оператор") -> dict:
        """После выключения kill_switch оператор выбирает: исполнить или отменить отложенные заявки."""
        if execute and self._kill_switch_enabled():
            raise GatewayError("kill_switch_on", "аварийная остановка ещё включена", 409)
        cards = self.kill_switch_deferred()
        executed, cancelled, errors = [], [], []
        for card in cards:
            aid = card["approval_id"]
            try:
                if execute:
                    result = self._run_approved(card, actor)
                    executed.append({"approval_id": aid, "status": result.get("status")})
                else:
                    self.approvals.cancel(aid, actor, "отменено после аварийной остановки")
                    if self.runtime is not None:
                        self.runtime.release_for_approval(aid, reason="отменено после аварийной остановки",
                                                          actor=actor)
                    cancelled.append(aid)
            except GatewayError as exc:
                errors.append({"approval_id": aid, "error": exc.code})
        return {"executed": executed, "cancelled": cancelled, "errors": errors,
                "remaining": len(self.kill_switch_deferred())}

    def authenticate(self, key: str) -> Agent:
        ag = self.agents.authenticate(key)
        if ag is None:
            raise GatewayError("unauthorized", "неверный или отозванный ключ агента", 401)
        self.agents.touch(ag.id, now_iso(self.clock()))
        return ag

    def _agent_rules(self, ag: Agent) -> dict:
        return R.merge(self.rules, ag.overrides)

    def _guard(self) -> None:
        try:
            self.modules.require("guard")
        except ModuleDisabled as exc:
            raise GatewayError("module_off", f"{exc}: заявки не принимаются", 503)

    def limits(self, ag: Agent) -> dict:
        self._guard()
        rules = self._agent_rules(ag)
        used = self._orders_today(ag.id)
        on = rules["max_orders_per_day"]["enabled"]
        mandates = []
        if self.modules.is_enabled("mandate"):
            mandates = [
                {"id": m["id"], "owner": m["owner"], "version": m["version"], "valid_until": m.get("valid_until"),
                 "symbols": m.get("symbols"), "sides": m.get("sides"), "max_quantity": m.get("max_quantity"),
                 "max_notional": m.get("max_notional"), "max_orders_per_day": m.get("max_orders_per_day"),
                 "require_approval": m.get("require_approval"), "approval_mode": m.get("approval_mode") or "operator",
                 "approval_above_notional": m.get("approval_above_notional"), "windows": m.get("windows") or [],
                 "conditions": m.get("conditions") or [], "directive": m.get("directive") or "",
                 "directive_hash": m.get("directive_hash") or "", "structure_hash": m.get("structure_hash") or ""}
                for m in self.mandates.list("active")
                if not m.get("agents") or ag.id in m.get("agents", [])
            ]
        return {"rules": {k: v for k, v in rules.items() if v["enabled"]}, "orders_today": used,
                "orders_left": max(int(rules["max_orders_per_day"]["value"]) - used, 0) if on else None, "mode": ag.mode,
                "mandates": mandates}

    def get_context(self, ag: Agent, symbol: str) -> dict:
        self._guard()
        symbol = symbol.strip().upper()
        try:
            ctx = self.context.build(symbol)
        except Exception as exc:
            msg = str(exc)
            raise GatewayError("context_unavailable", msg if msg.startswith("нет данных") else f"нет данных по {symbol}: {msg[:120]}", 503)
        return self.context.for_agent(ctx, ag.context_profile, self.limits(ag))

    def _orders_today(self, agent_id: str) -> int:
        today = self.clock().date().isoformat()
        return sum(1 for v in self._verdicts if v["agent_id"] == agent_id and v["ts"][:10] == today)

    def _last_same(self, agent_id: str, intent: Intent) -> Optional[datetime]:
        for v in reversed(self._verdicts):
            i = v["intent"]
            if (v["agent_id"] == agent_id and v["decision"] == "allow"
                    and i["symbol"] == intent.symbol and i["side"] == intent.side):
                return datetime.fromisoformat(v["ts"])
        return None

    def _revisions(self, agent_id: str, intent: Intent, now: datetime, window_s: float = 3600.0) -> int:
        n = 0
        for v in reversed(self._verdicts):
            if (now - datetime.fromisoformat(v["ts"])).total_seconds() > window_s:
                break
            i = v["intent"]
            if v["agent_id"] == agent_id and v["decision"] == "revise" and i["symbol"] == intent.symbol and i["side"] == intent.side:
                n += 1
        return n

    def _mandate_orders_today(self, mandate_id: str, now: datetime) -> int:
        day = now.date().isoformat()
        return sum(1 for v in self._verdicts
                   if (v.get("intent") or {}).get("mandate_id") == mandate_id and str(v.get("ts", ""))[:10] == day)

    def propose(self, ag: Agent, raw: dict) -> dict:
        self._guard()   # fail-closed: без защитного слоя заявки не принимаются и не исполняются
        try:
            intent = Intent.from_dict(raw)
        except ValueError as exc:
            raise GatewayError("bad_intent", str(exc), 422)
        explicit_idem = isinstance(raw, dict) and (
            "idempotency_key" in raw or (isinstance(raw.get("params"), dict) and "idempotency_key" in raw["params"])
        )
        explicit_action = isinstance(raw, dict) and (
            "action_id" in raw or (isinstance(raw.get("params"), dict) and "action_id" in raw["params"])
        )
        with self._lock:
            now = self.clock()
            prior_id = (self._by_idem.get((ag.id, intent.idempotency_key)) if explicit_idem
                        else self._by_client.get((ag.id, intent.client_id)))
            by_action = False
            if not prior_id and explicit_action:
                prior_id = self._by_action.get((ag.id, intent.action_id))
                by_action = bool(prior_id)
            if prior_id and explicit_idem:
                prior = self._by_id[prior_id]
                try:
                    age = (now - datetime.fromisoformat(str(prior.get("ts")))).total_seconds()
                except (TypeError, ValueError):
                    age = 0.0
                if self.idempotency_ttl_s >= 0 and age > self.idempotency_ttl_s:
                    prior_id = None
            if prior_id:
                prior = self._by_id[prior_id]
                if explicit_idem or by_action:
                    try:
                        prior_intent = Intent.from_dict(prior.get("intent") or {})
                        same = prior_intent.fingerprint() == intent.fingerprint()
                    except ValueError:
                        same = False
                    if not same:
                        raise GatewayError("idempotency_conflict",
                                           "action_id уже использован для другого действия", 409)
                return {**prior, "duplicate": True}
            tm: dict = {}
            checks: "list[Check]" = []
            ctx: dict = {}
            an: dict = {}
            decision, suggested = "deny", None
            policy = self._agent_rules(ag)
            policy_h = evidence_policy_hash(policy)
            policy_v = evidence_policy_version(policy_h)
            evidence: dict = {"data_snapshot_id": "", "policy_hash": policy_h, "policy_version": policy_v}
            mandate_public = None
            mandate_structure_hash = ""
            directive_hash = ""
            mandate_check = None
            auto_block_check = None
            approval_required = False
            approval_mode = "operator"
            try:
                orders_today = self._orders_today(ag.id)
                if orders_today >= ag.daily_quota:
                    checks.append(Check("quota", "Суточная квота агента", "fail", f"Квота {ag.daily_quota} исчерпана"))
                    decision = "deny"
                else:
                    _t = time.perf_counter()
                    ctx = self.context.build(intent.symbol)
                    tm["data"] = (time.perf_counter() - _t) * 1000
                    an = self.analytics.snapshot(intent.symbol, now) if self.modules.is_enabled("analytics") else {}
                    last_same = self._last_same(ag.id, intent)
                    revisions = self._revisions(ag.id, intent, now)
                    state = R.State(ctx=ctx, now=now, orders_today=orders_today,
                                    last_same=last_same, position_qty=ctx["position_qty"],
                                    equity=ctx["equity"], analytics=an, revisions=revisions)
                    required = {"rules"}
                    if intent.mandate_id or self.mandates.assigned(ag.id):
                        required.add("mandate")
                    payload = {"gateway": self, "agent": ag, "intent": intent, "state": state,
                               "policy": policy, "ctx": ctx, "now": now, "orders_today": orders_today,
                               "required_checks": required, "modules": self.modules,
                               "claims": getattr(intent, "claims", [])}
                    _t = time.perf_counter()
                    run = self.checks.run(intent, payload)
                    tm["guard"] = (time.perf_counter() - _t) * 1000
                    checks = [Check(c.rule_id, c.name, c.status, c.message, c.severity,
                                    c.suggested_quantity, c.retry_after) for c in run.checks]
                    decision = run.decision
                    suggested = run.suggested_quantity
                    mandate_public = run.data.get("mandate_public")
                    mandate_structure_hash = str(run.data.get("mandate_structure_hash") or "")
                    directive_hash = str(run.data.get("directive_hash") or "")
                    mandate_check = run.data.get("mandate_check")
                    auto_block_check = run.data.get("auto_block_check")
                    approval_required = bool(run.data.get("approval_required"))
                    approval_mode = str(run.data.get("approval_mode") or "operator")
                    evidence = self.evidence.capture(
                        ctx=ctx, analytics=an, now=now, policy=policy,
                        mandate_structure_hash=mandate_structure_hash, directive_hash=directive_hash,
                        state={
                            "now": now_iso(now),
                            "orders_today": orders_today,
                            "mandate_orders_today": self._mandate_orders_today(intent.mandate_id, now) if intent.mandate_id else 0,
                            "last_same": now_iso(last_same) if last_same else None,
                            "revisions": revisions,
                            "position_qty": ctx.get("position_qty"),
                            "equity": ctx.get("equity"),
                            "mandate": mandate_public,
                            "mandate_result": mandate_check,
                            "auto_mandate_block": auto_block_check,
                        },
                    )
            except Exception as exc:
                decision = "deny"
                checks.append(Check("context", "Контекст рынка", "fail", f"Нет проверенных данных: {str(exc)[:160]}"))
            threshold = self._approval_threshold(policy, mandate_public, intent, ctx)
            if decision == "allow" and threshold and threshold.get("triggered"):
                approval_required = True
                decision = "needs_approval"
                checks.append(Check("approval_above_notional", "Порог суммы согласования", "fail",
                                    self._approval_threshold_message(threshold), "warn"))
            # Согласование — не отказ и не разрешение: действие проходит проверки,
            # но заявка не уходит, пока оператор не подтвердит задачу. Режим auto
            # в мандате означает автоматическое решение без участия агента.
            if decision == "allow" and approval_required and approval_mode != "auto":
                decision = "needs_approval"
            reasons = [c.message for c in checks if c.status == "fail"]
            codes = [c.rule_id for c in checks if c.status == "fail"]
            warns = [c.message for c in checks if c.status == "warn"]
            retry = max((c.retry_after for c in checks if c.status == "fail" and c.retry_after), default=None) if decision == "revise" else None
            keys = ("price", "price_time", "data_age_min", "regime", "adx", "position_qty", "equity")
            v = Verdict(id="vd_" + uuid.uuid4().hex[:10], ts=now_iso(now), agent_id=ag.id, agent_name=ag.name,
                        mode=ag.mode, decision=decision, intent=intent.to_dict(), checks=[c.to_dict() for c in checks],
                        reasons=reasons, suggested_quantity=suggested, context=({**{k: ctx.get(k) for k in keys}, "analytics_used": {k: an[k] for k in ("news_score", "news_ids", "kronos_score", "kronos_valid_until", "kronos_generated_at", "kronos_model_version", "kronos_stale") if k in an}} if ctx else {}),
                        retry_after=retry,
                        codes=codes, mandate_hash=R.mandate_hash(policy),
                        policy_hash=evidence.get("policy_hash", policy_h),
                        policy_version=evidence.get("policy_version", policy_v),
                        mandate_structure_hash=mandate_structure_hash,
                        directive_hash=directive_hash,
                        data_snapshot_id=evidence.get("data_snapshot_id", ""),
                        agent_message=self._message(decision, reasons, warns, suggested, retry))
            auto_approved = False
            if approval_required and decision in ("allow", "needs_approval"):
                try:
                    card = self.approvals.create(agent_id=ag.id, intent=intent.to_dict(), mandate=mandate_public,
                                                 evidence=evidence, verdict_id=v.id, now=now)
                except ApprovalError as exc:
                    raise GatewayError(exc.code, str(exc), exc.http)
                v.approval_id, v.task_id = card["approval_id"], card["task_id"]
                if self.runtime is not None:
                    try:
                        self.runtime.reserve_for_intent(
                            ag, intent, v, approval_id=v.approval_id, task_id=v.task_id)
                    except Exception as exc:
                        try:
                            self.approvals.cancel(card["approval_id"], "система",
                                                  f"резерв не создан: {str(exc)[:120]}")
                        except Exception:
                            pass
                        self._runtime_deny(v, f"резерв не создан: {str(exc)[:160]}")
                        decision = "deny"
                if decision == "needs_approval":
                    v.agent_message = (f"Требуется согласование оператора: задача {v.task_id}. "
                                       f"Заявка пока не отправлена, решение до {card['expires_at'][11:16]}.")
                elif decision == "allow":
                    try:
                        card = self.approve_approval(card["approval_id"], "автосогласование",
                                                     "автоматическое решение по мандату")
                    except GatewayError as exc:
                        raise GatewayError(exc.code, f"автосогласование не выполнено: {exc}", exc.http)
                    auto_approved = True
                    v.executed = card["status"] == "executed"
                    v.execution_note = str(card.get("execution_note") or "")
                    v.agent_message = "Принято: мандат разрешает автоматическое согласование." + (
                        f" {v.execution_note}" if v.execution_note else "")
            if self.runtime is not None and not approval_required and decision in ("allow", "needs_approval"):
                try:
                    self.runtime.reserve_for_intent(ag, intent, v)
                except Exception as exc:
                    self._runtime_deny(v, f"резерв не создан: {str(exc)[:160]}")
                    decision = "deny"
            if not auto_approved:
                self._execute(ag, v, intent)
            data = v.to_dict()
            _t = time.perf_counter()
            data["ledger_hash"] = self.sink.append({k: x for k, x in data.items() if k != "ledger_hash"})
            tm["ledger"] = (time.perf_counter() - _t) * 1000
            self._index(data)
            tm = {k: round(x, 2) for k, x in tm.items()}
            for observer in self.observers:
                observer.on_verdict(data, tm)
            return {**data, "timing_ms": tm}               # тайминги только в ответе: в журнал и в хэш они не попадают

    DEC_RU = {"allow": "разрешено", "revise": "доработка", "deny": "отказ", "needs_approval": "нужно согласование"}

    def _lines(self, v: dict) -> list:
        i = v["intent"]
        lines = []
        if i.get("rationale"):
            lines.append({"level": "AI", "module": v["agent_name"], "tag": "THOUGHT", "text": str(i["rationale"])[:300]})
        why = (" " + v["reasons"][0]) if v["reasons"] else ""
        lines.append({"level": LEVEL[v["decision"]], "module": "guard", "tag": "VERDICT",
                      "text": f"{v['agent_name']}: {'покупка' if i['side'] == 'buy' else 'продажа'} {i['symbol']} {i['quantity']:g} → {self.DEC_RU[v['decision']]}.{why}"[:300]})
        return lines

    def _announce(self, v: dict, tm: dict) -> None:
        """Сообщает потоку о реально вынесенном вердикте и записывает задержки модулей. Решение не меняет."""
        i, c = v["intent"], v.get("context") or {}
        if c and "data" in tm:
            self.bus.touch("data", tm["data"])
        if "ledger" in tm:
            self.bus.touch("ledger", tm["ledger"])
        self.bus.publish("verdict", {"id": v["id"], "ts": v["ts"], "agent_id": v["agent_id"], "agent": v["agent_name"], "mode": v["mode"], "symbol": i["symbol"], "side": i["side"],
                                     "quantity": i["quantity"], "order_type": i.get("order_type"), "limit_price": i.get("limit_price"), "price": c.get("price"), "decision": v["decision"],
                                     "level": LEVEL[v["decision"]], "codes": v.get("codes") or [], "reason": (v["reasons"][0] if v["reasons"] else v.get("agent_message", ""))[:240],
                                     "rationale": str(i.get("rationale") or "")[:300], "confidence": i.get("confidence"), "hash": (v.get("ledger_hash") or "")[:12],
                                     "policy_hash": v.get("policy_hash"), "policy_version": v.get("policy_version"),
                                     "directive_hash": v.get("directive_hash"), "data_snapshot_id": v.get("data_snapshot_id"),
                                     "timing_ms": tm, "lines": self._lines(v)}, module="guard", ms=tm.get("guard"))

    @staticmethod
    def _message(decision: str, reasons: list, warns: list, suggested, retry=None) -> str:
        """Пояснение для агента: что случилось и что с этим делать."""
        why = " ".join(r.rstrip(".") + "." for r in reasons)
        note = (" Замечания, которые не блокируют: " + "; ".join(w.rstrip(".") for w in warns) + ".") if warns else ""
        if decision == "allow":
            return "Принято." + note
        if decision == "revise":
            if retry:
                wait = f"{retry / 3600:.1f} ч." if retry >= 3600 else (f"{retry / 60:.0f} мин." if retry >= 90 else f"{retry:.0f} сек.")
                fix = f" Ошибки в заявке нет, повторите через {wait} с новым client_id."
            else:
                fix = f" Допустимый объём: {suggested:g}." if suggested is not None else " Исправьте указанное и отправьте заново с новым client_id."
            return "На доработку. " + why + fix + note
        if decision == "needs_approval":
            return "Требуется согласование оператора. Заявка пока не отправлена." + note
        return "Отклонено. " + why + " Повторная отправка без изменения условий не поможет." + note

    def agent_counts(self) -> dict:
        cnt: dict = {}
        for v in self._verdicts:
            cnt[v["agent_id"]] = cnt.get(v["agent_id"], 0) + 1
        return cnt

    def candles(self, symbol: str, timeframe: str, bars: int):
        return self.context.prices.candles(symbol, timeframe, bars, self.clock())

    def _need(self, module_id: str) -> None:
        try:
            self.modules.require(module_id)
        except ModuleDisabled as exc:
            raise GatewayError("module_off", str(exc), 503)

    PUBLIC_CONTEXT = ("symbol", "price", "price_time", "data_age_min", "regime", "adx", "change_1d_pct", "volatility_20d_pct", "rsi14", "drawdown_60d_pct", "extras")

    def market_context(self, symbol: str) -> dict:
        self._need("data")
        sym = str(symbol or "").strip().upper()
        if not SYMBOL_RE.match(sym):
            raise GatewayError("bad_symbol", "некорректный тикер", 422)
        try:
            ctx = self.context.build(sym)
        except Exception as exc:
            raise GatewayError("no_data", f"нет данных по {sym}: {str(exc)[:120]}", 404)
        return {k: ctx.get(k) for k in self.PUBLIC_CONTEXT}

    def monitor(self) -> dict:
        return self.services.monitor()

    def verify(self, body: dict, agent: str = "") -> dict:
        return self.services.verify(body, agent)

    def ledger_audit(self) -> dict:
        return self.services.ledger_audit()

    @staticmethod
    def _days(days):
        if days in (None, "", 0, "0", "all"):
            return None
        try:
            n = int(days)
        except (TypeError, ValueError):
            raise GatewayError("bad_period", "period: число дней или all", 422)
        if not 1 <= n <= 3650:
            raise GatewayError("bad_period", "period: от 1 до 3650 дней", 422)
        return n

    def _approval_executions(self) -> dict:
        out = {}
        for card in self.approvals.list("", 500):
            vid = card.get("verdict_id")
            if vid:
                out[vid] = {"status": card.get("status"), "demo": bool(card.get("demo")),
                            "reconciled_manual": bool(card.get("reconciled_manual"))}
        return out

    def comply(self, days=None, agent_id: str = "") -> dict:
        return self.services.comply(days, agent_id)

    def comply_csv(self, days=None, agent_id: str = "") -> str:
        return self.services.comply_csv(days, agent_id)

    def pulse(self, minutes: int = 10, n: int = 6) -> dict:
        """Срез состояния для окон интерфейса. Только чтение; все числа считаются по журналу вердиктов, пустое не подменяется нулём."""
        items, now = self.list_verdicts(1000), self.clock()

        def dt(ts):
            try:
                t = datetime.fromisoformat(ts)
            except (TypeError, ValueError):
                return None
            return t.replace(tzinfo=now.tzinfo) if t.tzinfo is None and now.tzinfo is not None else t

        step = timedelta(minutes=minutes)
        edge = now.replace(minute=(now.minute // minutes) * minutes, second=0, microsecond=0)
        start = edge - step * (n - 1)
        buckets = [{"from": (start + step * i).isoformat(timespec="minutes"), "allow": 0, "revise": 0, "deny": 0} for i in range(n)]
        rules, agents = {}, {}
        for idx, v in enumerate(items):
            t = dt(v["ts"])
            if t is not None and t >= start:
                k = int((t - start) / step)
                if 0 <= k < n:
                    # На графике пульса три ряда: согласование показываем как «удержано» вместе с доработкой.
                    buckets[k]["revise" if v["decision"] == "needs_approval" else v["decision"]] += 1
            if idx < 200:
                for ch in v.get("checks") or []:
                    r = rules.setdefault(ch["rule_id"], {"rule_id": ch["rule_id"], "name": ch.get("name") or ch["rule_id"], "pass": 0, "warn": 0, "fail": 0, "skip": 0})
                    if ch.get("status") in r:
                        r[ch["status"]] += 1
            a = agents.setdefault(v["agent_id"], {"agent_id": v["agent_id"], "agent_name": v["agent_name"], "count": 0, "held": 0, "last_ts": v["ts"]})
            a["count"] += 1
            a["held"] += v["decision"] != "allow"
        last = dt(items[0]["ts"]) if items else None
        revoked = {a.id for a in self.agents.list() if a.revoked}
        for a in agents.values():
            a["revoked"] = a["agent_id"] in revoked
            t = dt(a["last_ts"]); a["age_s"] = int((now - t).total_seconds()) if t else None
        st = self.stats()
        return {"now": now.isoformat(timespec="seconds"), "minutes": minutes, "buckets": buckets, "total": len(items), "totals": {k: st[k] for k in ("allow", "revise", "deny")},
                "last_ts": items[0]["ts"] if items else None, "last_age_s": int((now - last).total_seconds()) if last else None, "ledger": st["ledger"],
                "modules": {m["id"]: m["enabled"] for m in self.modules.list()}, "agents_total": len(self.agents.list()),
                "rules": sorted(rules.values(), key=lambda r: (-r["fail"] - r["warn"], r["name"])), "agents": sorted(agents.values(), key=lambda a: a["age_s"] if a["age_s"] is not None else 1 << 30),
                "recent": [{"id": v["id"], "ts": v["ts"], "agent": v["agent_name"], "symbol": v["intent"]["symbol"], "side": v["intent"]["side"], "decision": v["decision"], "level": LEVEL[v["decision"]],
                            "reason": v["reasons"][0] if v["reasons"] else "", "codes": v.get("codes") or []} for v in items[:12]],
                "verify": {k: self.verifier.stats()[k] for k in ("runs", "fail", "last_ts")}}

    def terminal_tick(self, symbol: str) -> dict:
        """Последняя цена и возраст данных по тикеру. Кэш 4 секунды."""
        sym = (symbol or "").strip().upper()
        now = time.monotonic()
        hit = self._tick_cache.get(sym)
        if hit and now - hit[0] < 4.0:
            return hit[1]
        base = {"symbol": sym, "demo": bool(getattr(self, "demo", False))}
        try:
            c = self.context.build(sym)
            fresh = R.market_freshness(self.clock(), sym, c.get("price_time"), c.get("data_age_min"))
            out = {**base, "price": c.get("price"), "price_time": c.get("price_time"), "data_age_min": c.get("data_age_min"), "error": None,
                   "freshness": fresh, **{k: fresh[k] for k in ("session", "session_open", "stale", "stale_after_min", "effective_age_min", "next_open")}}
        except Exception as exc:  # noqa: BLE001
            fresh = R.market_freshness(self.clock(), sym, None, None)
            out = {**base, "price": None, "price_time": None, "data_age_min": None, "error": str(exc)[:160],
                   "freshness": fresh, **{k: fresh[k] for k in ("session", "session_open", "stale", "stale_after_min", "effective_age_min", "next_open")}}
        self._tick_cache[sym] = (now, out)
        return out

    def module_stats(self) -> dict:
        return self.bus.activity([m["id"] for m in self.modules.list()])

    def module_health(self) -> dict:
        return self.bus.health([m["id"] for m in self.modules.list()])

    def module_history(self, module_id: str, limit: int = 100) -> dict:
        if module_id not in {m["id"] for m in self.modules.list()}:
            raise GatewayError("not_found", "модуль не найден", 404)
        return {"id": module_id, "items": self.bus.history(module_id, limit), "bucket_sec": 5, "limit": max(1, min(int(limit), 500))}

    def terminal_state(self, symbol: str) -> dict:
        """Снимок окна «Терминал»: только реальные вердикты, состояния и счётчики. Нет данных: пустые списки и None."""
        sym = (symbol or "").strip().upper()
        items = self.list_verdicts(1000)
        mine = [v for v in items if v["intent"]["symbol"] == sym][:80]
        markers = []
        for v in mine:
            c = v.get("context") or {}
            px = v["intent"].get("limit_price") or c.get("price")
            if px:
                markers.append({"id": v["id"], "ts": v["ts"], "side": v["intent"]["side"], "price": px, "decision": v["decision"], "quantity": v["intent"]["quantity"], "agent": v["agent_name"]})
        tick = self.terminal_tick(sym)
        levels = []
        dev = (self.rules.get("price_deviation") or {})
        if dev.get("enabled") and tick["price"]:
            pct = float(dev.get("value") or 0)
            if pct > 0:
                levels += [{"kind": "corridor", "price": round(tick["price"] * (1 + pct / 100), 4), "label": f"Коридор лимитной цены +{pct:g}%", "source": "rules"},
                           {"kind": "corridor", "price": round(tick["price"] * (1 - pct / 100), 4), "label": f"Коридор лимитной цены −{pct:g}%", "source": "rules"}]
        window = items[:50]
        confs = [v["intent"].get("confidence") for v in window if v["intent"].get("confidence") is not None]
        act = self.module_stats()
        mods = []
        for m in self.modules.list():
            a = act[m["id"]]
            state = "OFF" if not m["enabled"] else ("ACTIVE" if a["per_min"] > 0 else "IDLE")
            mods.append({"id": m["id"], "title": m["title"], "enabled": m["enabled"], "state": state, **a})
        logs = []
        for e in self.bus.since(max(0, self.bus.last_id - 80)):
            for ln in e["data"].get("lines") or []:
                logs.append({"id": e["id"], "ts": e["ts"], **ln})
        return {"now": round(time.time(), 2), "symbol": sym, "tick": tick, "markers": markers[::-1], "levels": levels, "modules": mods, "logs": logs[-80:], "last_id": self.bus.last_id,
                "intents": [[v["ts"], v["decision"], v["intent"]["symbol"]] for v in items[:600]][::-1],
                "stats": {"window": len(window), "allow": sum(v["decision"] == "allow" for v in window), "avg_confidence": round(sum(confs) / len(confs), 3) if confs else None,
                          "agents": sum(1 for a in self.agents.list() if not a.revoked)},
                "ledger": self.stats()["ledger"]}

    def report(self) -> dict:
        return self.services.report()

    def _execute(self, ag: Agent, v: Verdict, intent: Intent) -> None:
        if v.decision != "allow":
            v.execution_note = "Не исполнено: вердикт не разрешает"
            return
        if ag.mode != "enforce":
            v.execution_note = "Режим проверки: исполнение не запрашивалось"
            return
        if self.runtime is not None:
            try:
                ack = self.runtime.execute_direct(ag, v, intent)
                status = str(getattr(ack, "status", "") or "").lower()
                if status == "unknown":
                    v.executed, v.execution_note = False, "Исход исполнения неизвестен: проверьте заявку у брокера"
                elif status in ("rejected", "denied", "failed", "cancelled", "canceled", "error"):
                    v.executed, v.execution_note = False, f"Брокер отклонил: {status}"
                else:
                    v.executed, v.execution_note = True, f"Отправлено брокеру: {status or 'ok'}"
            except Exception as exc:
                v.executed = False
                v.execution_note = f"Брокер отклонил или недоступен: {str(exc)[:140]}"
            return
        if not (self.execution_enabled and self.executor is not None):
            v.execution_note = "Исполнение не подключено: заявка не отправлена"
            return
        try:
            req = OrderRequest(plan_id=v.id, client_order_id=v.id, instrument=InstrumentId.parse(intent.symbol, "MOEX"),
                               side=Side(intent.side), quantity=intent.quantity,
                               order_type=OrderType(intent.order_type), limit_price=intent.limit_price)
            ack = self.executor.submit(req)
            v.executed, v.execution_note = True, f"Отправлено брокеру: {ack.status}"
        except Exception as exc:
            v.execution_note = f"Брокер отклонил или недоступен: {str(exc)[:140]}"

    # ---- согласования (этап 4) -------------------------------------------
    def agent_approval_card(self, agent_id: str, approval_id: str) -> dict:
        """Статус задачи для её агента: только коды и числа, без свободного текста оператора."""
        card = self.approval_card(approval_id)
        if card.get("agent_id") != agent_id:
            raise GatewayError("not_found", "согласование не найдено", 404)
        return {key: card.get(key) for key in (
            "approval_id", "task_id", "status", "steps", "created_at", "expires_at",
            "snapshot_state", "demo", "price_shift_pct", "reconciled_manual",
        )}

    def _approval_snapshot_state(self, card: dict) -> str:
        sid = str(card.get("data_snapshot_id") or "")
        if not sid:
            return "none"
        snapshot = self.evidence.get_snapshot(sid)
        if snapshot is None:
            return "missing"
        return "expired" if snapshot.get("expired") else "ok"

    def _enrich_approval(self, card: dict, cache: Optional[dict] = None) -> dict:
        """Причина недействительности, снимок и сдвиг цены; cache — на цикл списка."""
        out = dict(card)
        out["snapshot_state"] = self._approval_snapshot_state(out)
        check_price, live_price, shift, _ = self._approval_prices(out, cache=cache)
        intent = out.get("intent") or {}
        is_limit = str(intent.get("order_type") or "market").lower() == "limit" and intent.get("limit_price") is not None
        mandate = self.mandates.get(str(out.get("mandate_id") or "")) if out.get("mandate_id") else None
        mandate_drift = mandate.get("max_price_drift_pct") if mandate is not None else None
        tolerance = float(mandate_drift if mandate_drift is not None else self.approval_price_tolerance_pct)
        out["price_at_check"] = check_price
        out["price_now"] = live_price
        out["price_shift_pct"] = shift
        out["price_adverse_pct"] = shift if (shift is not None and str(intent.get("side")) != "sell") else (None if shift is None else round(-shift, 3))
        out["price_tolerance_pct"] = tolerance
        out["price_drift_applies"] = not is_limit
        invalid = ""
        if out.get("status") in ("awaiting_approval", "approved"):
            try:
                invalid = self._approval_invalid_reason(out, cache)
            except Exception:
                invalid = ""
        out["invalid_reason"] = invalid
        if not out.get("execution_note") and out.get("status") == "approved":
            out["execution_note"] = str(out.get("reason") or "")
        return out

    def set_agent_revoked(self, agent_id: str, revoked: bool, *, cancel_waiting: bool = False) -> tuple:
        """Остановка/пауза агента: ключ перестаёт работать. Пауза очередь не трогает, остановка отменяет."""
        ag = self.agents.update(agent_id, revoked=bool(revoked))
        cancelled = []
        resumed = []
        if revoked and cancel_waiting:
            for card in self.approvals.list("awaiting_approval", 500):
                if card.get("agent_id") != agent_id:
                    continue
                try:
                    self.approvals.cancel(card["approval_id"], "остановка агента",
                                          "агент остановлен: ожидающее согласование отменено")
                    if self.runtime is not None:
                        self.runtime.release_for_approval(card["approval_id"],
                                                          reason="остановка агента",
                                                          actor="система")
                    cancelled.append(card["approval_id"])
                except ApprovalError:
                    continue
        if not revoked:
            for card in self.approvals.list("approved", 500):
                if card.get("agent_id") != agent_id:
                    continue
                if "приостановлен" not in str(card.get("reason") or ""):
                    continue
                try:
                    result = self._run_approved(card, "возобновление агента")
                    resumed.append({"approval_id": card["approval_id"], "status": result.get("status")})
                except GatewayError as exc:
                    resumed.append({"approval_id": card["approval_id"], "error": exc.code})
        return ag, cancelled, resumed

    def approval_card(self, approval_id: str) -> dict:
        card = self.approvals.get(approval_id)
        if card is None:
            raise GatewayError("approval_not_found", "согласование не найдено", 404)
        return self._enrich_approval(card, {})

    def list_approvals(self, status: str = "", limit: int = 200) -> dict:
        self._need("mandate")
        cache: dict = {}
        items = [self._enrich_approval(card, cache) for card in self.approvals.list(status, limit)]
        return {"items": items, "stats": self.approvals.stats(),
                "journal": self.approvals.verify(), "ttl_s": self.approvals.ttl_s, "lease_s": self.approvals.lease_s,
                "now": self.clock().isoformat(timespec="seconds")}

    def approve_approval(self, approval_id: str, actor: str = "оператор", reason: str = "") -> dict:
        """Согласовать задачу и сразу передать её в исполнение: отдельной кнопки «исполнить» нет."""
        self._need("mandate")
        with self._lock:
            if self.approvals.get(approval_id) is None:
                raise GatewayError("approval_not_found", "согласование не найдено", 404)
            try:
                task = self.approvals.approve(approval_id, actor, reason)
            except ApprovalError as exc:
                raise GatewayError(exc.code, str(exc), exc.http)
            return self._enrich_approval(self._run_approved(task, actor))

    def deny_approval(self, approval_id: str, actor: str = "оператор", reason: str = "") -> dict:
        self._need("mandate")
        try:
            card = self.approvals.deny(approval_id, actor, reason)
            if self.runtime is not None:
                self.runtime.release_for_approval(approval_id, reason="согласование отклонено", actor=actor)
            return self._enrich_approval(card)
        except ApprovalError as exc:
            raise GatewayError(exc.code, str(exc), exc.http)

    def cancel_approval(self, approval_id: str, actor: str = "оператор", reason: str = "") -> dict:
        self._need("mandate")
        try:
            card = self.approvals.cancel(approval_id, actor, reason)
            if self.runtime is not None:
                self.runtime.release_for_approval(approval_id, reason="согласование отменено", actor=actor)
            return self._enrich_approval(card)
        except ApprovalError as exc:
            raise GatewayError(exc.code, str(exc), exc.http)

    def reconcile_approval(self, approval_id: str, to: str, actor: str = "оператор", reason: str = "",
                           broker_ref: str = "", without_broker_confirmation: bool = False) -> dict:
        """Ручная сверка unknown: оператор подтверждает исход у брокера. Автоповтора нет."""
        self._need("mandate")
        if to not in ("executed", "failed"):
            raise GatewayError("bad_request", "сверка: executed или failed", 422)
        if not str(reason or "").strip():
            raise GatewayError("bad_request", "для сверки нужна причина", 422)
        if to == "executed" and not str(broker_ref or "").strip() and not without_broker_confirmation:
            raise GatewayError("bad_request", "для executed нужен broker_ref или подтверждение без брокера", 422)
        try:
            card = self.approvals.reconcile(approval_id, to, broker_ref=broker_ref, reason=reason,
                                            actor=actor, manual=True)
        except ApprovalError as exc:
            raise GatewayError(exc.code, str(exc), exc.http)
        if to == "failed" and self.runtime is not None:
            self.runtime.release_for_approval(approval_id, reason="сверка: исполнение не состоялось", actor=actor)
        return self._enrich_approval(card)

    def _approval_prices(self, task: dict, snapshot: Optional[dict] = None, cache: Optional[dict] = None):
        """Цена в снимке проверки, текущая цена и сдвиг в процентах. cache — на цикл списка."""
        snap = snapshot or self.evidence.get_snapshot(str(task.get("data_snapshot_id") or ""))
        ctx = ((snap or {}).get("body") or {}).get("context") or {}
        check = ctx.get("price")
        symbol = str((task.get("intent") or {}).get("symbol") or "")
        live_ctx, live = {}, None
        if check:
            if cache is not None and symbol in cache:
                live_ctx = cache[symbol]
            else:
                try:
                    live_ctx = self.context.build(symbol)
                except Exception:
                    live_ctx = {}
                if cache is not None:
                    cache[symbol] = live_ctx
            live = live_ctx.get("price")
        shift = round((float(live) / float(check) - 1) * 100, 3) if check and live else None
        return check, live, shift, live_ctx

    def _approval_invalid_reason(self, task: dict, cache: Optional[dict] = None) -> str:
        """Почему согласование больше недействительно. Пустая строка — всё совпадает."""
        mandate_id = str(task.get("mandate_id") or "")
        mandate = None
        if mandate_id:
            mandate = self.mandates.get(mandate_id)
            if mandate is None:
                return "мандат больше не существует: согласование недействительно"
            if mandate.get("status") != "active":
                return f"мандат в статусе {mandate.get('status')}: согласование недействительно"
            if int(mandate.get("version") or 0) != int(task.get("mandate_version") or 0):
                return "мандат изменён: версия не совпадает с согласованной"
            if str(mandate.get("structure_hash") or "") != str(task.get("mandate_structure_hash") or ""):
                return "мандат изменён по структуре: согласование недействительно"
            if str(mandate.get("directive_hash") or "") != str(task.get("directive_hash") or ""):
                return "директива мандата изменена: согласование недействительно"
            agents = mandate.get("agents") or []
            if agents and task.get("agent_id") not in agents:
                return "мандат выдан другому агенту: согласование недействительно"
        ag = self.agents.get(str(task.get("agent_id") or ""))
        if ag is None:
            return "агент задачи больше не существует"
        try:
            if self._approval_policy_hash(ag) != str(task.get("policy_hash") or ""):
                return "правила шлюза изменились после согласования"
        except Exception:
            return "не удалось перечитать правила шлюза"
        snapshot = self.evidence.get_snapshot(str(task.get("data_snapshot_id") or ""))
        if snapshot is None:
            return "снимок доказательств недоступен: согласование недействительно"
        if snapshot.get("expired"):
            return "срок хранения снимка доказательств истёк"

        check_price, live_price, shift, live_ctx = self._approval_prices(task, snapshot, cache)
        intent = task.get("intent") or {}
        side = str(intent.get("side") or "")
        order_type = str(intent.get("order_type") or "market").lower()
        is_limit = order_type == "limit" and intent.get("limit_price") is not None
        mandate_drift = mandate.get("max_price_drift_pct") if mandate is not None else None
        tolerance = float(mandate_drift if mandate_drift is not None else self.approval_price_tolerance_pct)
        if check_price and live_price and shift is not None and not is_limit:
            # Неблагоприятное направление: покупке вредит рост, продаже — падение.
            adverse = shift if side != "sell" else -shift
            if adverse > tolerance:
                return (f"цена ушла против сделки на {adverse:+.2f}% "
                        f"(допуск {tolerance:g}%): согласование недействительно")
        if mandate is not None:
            for cond in (mandate.get("conditions") or []):
                kind = str(cond.get("kind") or "")
                if kind not in ("price", "rsi14", "volatility_20d_pct"):
                    continue
                if str(cond.get("side") or "any") not in ("any", side):
                    continue
                got = live_ctx.get(kind)
                if got is None:
                    return f"нет текущих данных для условия мандата: {kind}"
                op = str(cond.get("op") or "")
                value = float(cond.get("value"))
                ok = got >= value if op == "gte" else got <= value if op == "lte" else value <= got <= float(cond.get("value2"))
                if not ok:
                    return f"условие мандата {kind} {op} {value:g} перестало выполняться: согласование недействительно"
        return ""

    def _run_approved(self, task: dict, actor: str) -> dict:
        if self._kill_switch_enabled():
            note = "аварийная остановка включена: исполнение отложено до выключения"
            card = self.approvals.note(task["approval_id"], "runtime", note)
            return {**card, "execution_note": note}
        live = self.approvals.get(task["approval_id"])
        if live is None:
            raise GatewayError("approval_not_found", "согласование не найдено", 404)
        if live["status"] == "expired":
            raise GatewayError("approval_expired", "срок согласования истёк", 410)
        invalid = self._approval_invalid_reason(task)
        if invalid:
            self.approvals.invalidate(task["approval_id"], "runtime", invalid)
            if self.runtime is not None:
                self.runtime.release_for_approval(task["approval_id"],
                                                  reason="согласование недействительно", actor="система")
            raise GatewayError("approval_invalidated", invalid, 409)
        ag = self.agents.get(str(task.get("agent_id") or ""))
        if ag is not None and ag.revoked:
            note = "агент приостановлен: исполнение отложено до снятия паузы"
            card = self.approvals.note(task["approval_id"], "runtime", note)
            return {**card, "execution_note": note}
        if getattr(self, "demo", False):
            return self._demo_execute(task)
        if ag is None or ag.mode != "enforce":
            note = "агент не в режиме исполнения: заявка не отправлена"
            card = self.approvals.note(task["approval_id"], "runtime", note)
            return {**card, "execution_note": note}
        if self.runtime is not None:
            blocked = self.runtime.execution_block_reason(
                symbol=str((task.get("intent") or {}).get("symbol") or ""),
                agent_id=str(task.get("agent_id") or ""))
            if blocked:
                note = f"исполнение заблокировано: {blocked}"
                card = self.approvals.note(task["approval_id"], "runtime", note)
                return {**card, "execution_note": note}
            return self._execute_approved(task)
        if self.executor is not None and self.execution_enabled:
            return self._execute_approved(task)
        card = self.approvals.note(task["approval_id"], "runtime", "исполнение не подключено: заявка не отправлена")
        return {**card, "execution_note": "Исполнение не подключено: заявка не отправлена"}

    def _execute_approved(self, task: dict) -> dict:
        intent = task.get("intent") or {}
        try:
            claimed = self.approvals.claim(task["approval_id"], "runtime:" + uuid.uuid4().hex[:8])
        except ApprovalError as exc:
            raise GatewayError(exc.code, str(exc), exc.http)
        token = int(claimed["fencing_token"])
        try:
            ack = self._submit(intent, task["approval_id"], task=task)
        except Exception as exc:
            card = self.approvals.finish(task["approval_id"], token, "unknown",
                                         reason=f"нет однозначного ответа брокера: {str(exc)[:140]}")
            return {**card, "execution_note": "Исход исполнения неизвестен: проверьте заявку у брокера"}
        status = str(getattr(ack, "status", "") or "").lower()
        if status == "unknown":
            card = self.approvals.finish(task["approval_id"], token, "unknown",
                                         reason="брокер не дал однозначного ответа")
            return {**card, "execution_note": "Исход исполнения неизвестен: проверьте заявку у брокера"}
        if status in ("rejected", "denied", "failed", "cancelled", "canceled", "error"):
            card = self.approvals.finish(task["approval_id"], token, "failed", broker_ref=status,
                                         reason=f"брокер отказал: {status}")
            return {**card, "execution_note": "Брокер отказал: заявка не исполнена"}
        card = self.approvals.finish(task["approval_id"], token, "executed", broker_ref=status or "ack",
                                     reason=f"отправлено брокеру: {status or 'ok'}")
        return {**card, "execution_note": f"Отправлено брокеру: {status or 'ok'}"}

    def _demo_execute(self, task: dict) -> dict:
        """Демо: заявка никуда не уходит, но цикл согласования виден целиком."""
        claimed = self.approvals.claim(task["approval_id"], "runtime:demo")
        card = self.approvals.finish(task["approval_id"], int(claimed["fencing_token"]), "executed",
                                     broker_ref="demo:" + task["approval_id"],
                                     reason="демо-исполнение: заявка не отправлялась")
        return {**card, "execution_note": "Демо-исполнение: заявка не отправлялась"}

    def _submit(self, intent: dict, client_order_id: str, *, task: Optional[dict] = None):
        if self.runtime is not None:
            return self.runtime.submit_approved(task or {"approval_id": client_order_id, "intent": intent})
        req = OrderRequest(plan_id=client_order_id, client_order_id=client_order_id,
                           instrument=InstrumentId.parse(str(intent.get("symbol") or ""), "MOEX"),
                           side=Side(str(intent.get("side") or "")), quantity=float(intent.get("quantity") or 0),
                           order_type=OrderType(str(intent.get("order_type") or "market")),
                           limit_price=intent.get("limit_price"))
        return self.executor.submit(req)

    def get_verdict(self, ag: Optional[Agent], verdict_id: str) -> dict:
        v = self._by_id.get(verdict_id)
        if not v or (ag is not None and v["agent_id"] != ag.id):
            raise GatewayError("not_found", "вердикт не найден", 404)
        return v

    def list_verdicts(self, limit: int = 100, decision: str = "", agent_id: str = "") -> list:
        out = [v for v in reversed(self._verdicts)
               if (not decision or v["decision"] == decision) and (not agent_id or v["agent_id"] == agent_id)]
        return out[:max(1, min(limit, 1000))]

    def replay_verdict(self, verdict_id: str) -> dict:
        """Пересчитать вердикт по сохранённому снимку и политике. Не меняет журнал."""
        v = self._by_id.get(verdict_id)
        if not v:
            raise GatewayError("not_found", "вердикт не найден", 404)
        sid = v.get("data_snapshot_id") or ""
        ph = v.get("policy_hash") or ""
        if not sid or not ph:
            return {"ok": False, "status": "evidence_missing", "verdict_id": verdict_id,
                    "reason": "вердикт сохранён без снимка данных или политики"}
        snap = self.evidence.get_snapshot(sid)
        policy = self.evidence.get_policy(ph)
        if not snap or not policy:
            return {"ok": False, "status": "evidence_missing", "verdict_id": verdict_id,
                    "data_snapshot_id": sid, "policy_hash": ph,
                    "reason": "снимок или политика не найдены"}
        if snap.get("expired"):
            return {"ok": False, "status": "evidence_expired", "verdict_id": verdict_id,
                    "data_snapshot_id": sid, "policy_hash": ph,
                    "reason": "срок хранения снимка истёк"}
        body = snap.get("body") or {}
        state_data = body.get("state") or {}
        try:
            now = datetime.fromisoformat(str(state_data.get("now", "")))
            if now.tzinfo is not None:
                now = now.astimezone(MSK)
        except (TypeError, ValueError):
            now = self.clock()
        last_same = None
        if state_data.get("last_same"):
            try:
                last_same = datetime.fromisoformat(str(state_data["last_same"]))
            except (TypeError, ValueError):
                pass
        intent = Intent.from_dict(v.get("intent") or {})
        state = R.State(
            ctx=body.get("context") or {},
            now=now,
            orders_today=int(state_data.get("orders_today") or 0),
            last_same=last_same,
            position_qty=float(state_data.get("position_qty") or 0.0),
            equity=float(state_data.get("equity") or 0.0),
            analytics=body.get("analytics") or {},
            revisions=int(state_data.get("revisions") or 0),
        )
        decision, checks, suggested = R.evaluate(policy.get("body") or {}, intent, state)
        mandate = None
        auto_block = state_data.get("auto_mandate_block")
        if isinstance(auto_block, dict) and auto_block.get("code"):
            decision = "deny"
            checks.append(Check(str(auto_block["code"]), "Мандат", "fail",
                                str(auto_block.get("message") or "назначенный мандат не применён"), "block"))
        elif intent.mandate_id:
            stored = state_data.get("mandate")
            if isinstance(stored, dict):
                mandate = self.checks.mandate_replay(
                    stored, now=now, agent_id=v.get("agent_id", ""), action=intent.action, symbol=intent.symbol,
                    side=intent.side, quantity=intent.quantity, ctx=body.get("context") or {},
                    orders_today=int(state_data.get("mandate_orders_today") or 0),
                )
            else:
                mandate = state_data.get("mandate_result")
            if not isinstance(mandate, dict):
                return {"ok": False, "status": "evidence_missing", "verdict_id": verdict_id,
                        "reason": "в снимке нет результата проверки мандата"}
            if not mandate.get("ok"):
                decision = "deny"
                checks.append(Check(str(mandate.get("code") or "mandate"), "Мандат", "fail",
                                    str(mandate.get("message") or "действие вне мандата"), "block"))
            elif decision == "allow" and mandate.get("approval_required") and str(mandate.get("approval_mode") or "operator") != "auto":
                decision = "needs_approval"
        threshold = self._approval_threshold(policy.get("body") or {}, mandate, intent, body.get("context") or {})
        if decision == "allow" and threshold and threshold.get("triggered"):
            decision = "needs_approval"
            checks.append(Check("approval_above_notional", "Порог суммы согласования", "fail",
                                self._approval_threshold_message(threshold), "warn"))
        codes = [c.rule_id for c in checks if c.status == "fail"]
        same_engine = snap.get("engine_version") == ENGINE_VERSION
        return {
            "ok": True,
            "status": "replayed",
            "verdict_id": verdict_id,
            "data_snapshot_id": sid,
            "policy_hash": ph,
            "policy_version": v.get("policy_version"),
            "mandate_structure_hash": body.get("mandate_structure_hash"),
            "directive_hash": body.get("directive_hash"),
            "engine_version": snap.get("engine_version"),
            "engine_version_match": same_engine,
            "original_decision": v.get("decision"),
            "replay_decision": decision,
            "matches": decision == v.get("decision") and set(codes) == set(v.get("codes") or []),
            "reasons": [c.message for c in checks if c.status == "fail"],
            "codes": codes,
            "suggested_quantity": suggested,
        }

    def stats(self) -> dict:
        today = self.clock().date().isoformat()
        day = [v for v in self._verdicts if v["ts"][:10] == today] or self._verdicts[-50:]
        cnt = {"allow": 0, "deny": 0, "revise": 0, "needs_approval": 0}
        for v in day:
            cnt[v["decision"]] = cnt.get(v["decision"], 0) + 1
        return {"total": len(day), **cnt, "all_time": len(self._verdicts), "agents": len(self.agents.list()),
                "ledger": self.ledger.verify()}
