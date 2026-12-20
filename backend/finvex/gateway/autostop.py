"""Автостоп этапа 5: дневной убыток и просадка от базы начала сессии.

Календарь по умолчанию — MOEX: Пн–Пт, 10:00–18:40 MSK; день начинается
в 10:00 MSK, база хранится в UTC. Для круглосуточного счёта можно передать
``calendar="24h"``: начало дня — 00:00 MSK. Внешние пополнения/выводы
исключаются из PnL и из пика equity. Порог берётся из правил шлюза
``auto_daily_loss_pct`` / ``auto_drawdown_limit_pct``.
"""
from __future__ import annotations

import copy
import logging
import math
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from typing import Callable, Optional

from finvex.core.background import BackgroundLease, stop_worker
from finvex.core.models import MSK
from finvex.core.portfolio import as_utc, ensure_fresh_snapshot
from finvex.storage.repositories import AutoStopBaselineRepository, AutoStopLatchRepository, ExternalCashFlowRepository

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class AutoStopReport:
    account_id: str
    run_id: str
    evaluated_at: datetime
    session_key: str
    session_start: datetime
    equity: float
    adjusted_equity: float
    day_start_equity: float
    peak_equity: float
    net_external_flows: float
    daily_pnl: float
    daily_pnl_pct: float
    drawdown_pct: float
    triggered: bool
    reason: str
    rule_id: str
    kill_switch_before: bool
    kill_switch_after: bool
    latched_before: bool = False
    latched_after: bool = False
    latch_reason: str = ""


def _previous_weekday(day):
    day = day - timedelta(days=1)
    while day.weekday() >= 5:
        day = day - timedelta(days=1)
    return day


def trading_session_start(now: datetime, calendar: str = "moex") -> tuple[str, datetime]:
    """Вернуть ключ сессии и её начало в UTC; часы и календарь задаются контуром."""
    if calendar not in ("moex", "24h", "us"):
        raise ValueError("calendar: moex, 24h или us")
    local = as_utc(now).astimezone(MSK)
    if calendar == "24h":
        start = local.replace(hour=0, minute=0, second=0, microsecond=0)
        return local.date().isoformat(), start.astimezone(timezone.utc)
    if calendar == "us":
        from zoneinfo import ZoneInfo
        ny = as_utc(now).astimezone(ZoneInfo("America/New_York"))
        day = ny.date()
        if ny.weekday() >= 5:
            day = _previous_weekday(day)
        elif ny.timetz().replace(tzinfo=None) < time(9, 30):
            day = _previous_weekday(day)
        start = datetime.combine(day, time(9, 30), tzinfo=ZoneInfo("America/New_York"))
        return day.isoformat(), start.astimezone(timezone.utc)
    day = local.date()
    if local.weekday() >= 5:
        day = _previous_weekday(day)
    elif local.timetz().replace(tzinfo=None) < time(10, 0):
        day = _previous_weekday(day)
    start = datetime.combine(day, time(10, 0), tzinfo=MSK)
    return day.isoformat(), start.astimezone(timezone.utc)


class AutoStopService:
    def __init__(self, gateway, portfolio=None, *, snapshot_provider: Optional[Callable] = None,
                 account_id: str = "paper", db=None, clock: Optional[Callable[[], datetime]] = None,
                 calendar: str = "moex", snapshot_max_age_s: float = 120.0,
                 interval_s: float = 30.0, gate=None) -> None:
        if calendar not in ("moex", "24h", "us"):
            raise ValueError("calendar: moex, 24h или us")
        if snapshot_max_age_s <= 0 or interval_s <= 0:
            raise ValueError("окна должны быть > 0")
        self.gateway = gateway
        self.portfolio = portfolio
        self.gate = gate
        self.account_id = account_id
        self.calendar = calendar
        if snapshot_provider is None:
            if portfolio is None or not callable(getattr(portfolio, "snapshot", None)):
                raise ValueError("Нужен portfolio.snapshot или snapshot_provider")
            snapshot_provider = portfolio.snapshot
        self.snapshot_provider = snapshot_provider
        self.db = db if db is not None else (
            getattr(portfolio, "db", None) or getattr(gateway, "db", None))
        self._baselines = AutoStopBaselineRepository(self.db) if self.db is not None else None
        self._flows = ExternalCashFlowRepository(self.db) if self.db is not None else None
        self._latches = AutoStopLatchRepository(self.db) if self.db is not None else None
        self._memory_latch: dict[str, dict] = {}
        self._clock = clock or getattr(gateway, "clock", None)
        if self._clock is None:
            raise ValueError("Нужны часы")
        self.interval_s = float(interval_s)
        self.snapshot_max_age_s = float(snapshot_max_age_s)
        self._memory_baselines: dict[str, dict] = {}
        self._memory_flows: list[dict] = []
        self._last_snapshot_version: dict[str, int] = {}
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._lease = BackgroundLease(f"autostop:{self.account_id}", self)
        self.last_report: Optional[AutoStopReport] = None

    def record_external_flow(self, amount: float, *, ts: Optional[datetime] = None,
                             reason: str = "") -> None:
        """Положительная сумма — пополнение, отрицательная — вывод."""
        value = float(amount)
        if not math.isfinite(value):
            raise ValueError("Сумма внешнего потока должна быть конечной")
        when = as_utc(ts if ts is not None else self._clock())
        if self._flows is not None:
            self._flows.add({"account_id": self.account_id, "ts": when, "amount": value,
                             "reason": reason})
        else:
            self._memory_flows.append({"account_id": self.account_id, "ts": when,
                                       "amount": value, "reason": reason})

    def _net_flows(self, start: datetime, now: datetime) -> float:
        if self._flows is not None:
            return self._flows.net_since(self.account_id, start, now)
        return float(sum(row["amount"] for row in self._memory_flows
                         if row["account_id"] == self.account_id
                         and start <= row["ts"] <= now))

    def _get_baseline(self, session_key: str) -> Optional[dict]:
        if self._baselines is not None:
            return self._baselines.get(self.account_id, session_key)
        return self._memory_baselines.get(session_key)

    def _save_baseline(self, row: dict) -> None:
        if self._baselines is not None:
            self._baselines.upsert(row)
        else:
            self._memory_baselines[row["session_key"]] = dict(row)

    def latch_state(self, account_id: Optional[str] = None) -> dict:
        account = account_id or self.account_id
        if self._latches is not None:
            row = self._latches.get(account)
        else:
            row = self._memory_latch.get(account)
        if row is None:
            return {"account_id": account, "latched": False, "reason": "", "actor": "",
                    "run_id": "", "rule_id": "", "updated_at": None, "metrics": {}}
        out = {**row, "latched": bool(row.get("latched"))}
        if isinstance(out.get("updated_at"), datetime):
            out["updated_at"] = out["updated_at"].isoformat()
        return out

    def _save_latch(self, *, account_id: str, reason: str, actor: str, run_id: str,
                    rule_id: str, metrics: dict) -> None:
        row = {"account_id": account_id, "latched": True, "reason": reason, "actor": actor,
               "run_id": run_id, "rule_id": rule_id, "updated_at": self._now(), "metrics": dict(metrics)}
        if self._latches is not None:
            self._latches.upsert(row)
        else:
            self._memory_latch[account_id] = row

    def reset_latch(self, *, actor: str, reason: str, confirm: bool = False,
                    account_id: Optional[str] = None) -> dict:
        """Снять latch может только оператор с причиной и явным подтверждением."""
        if not confirm:
            raise ValueError("для сброса latch нужно явное подтверждение оператора")
        if not str(actor or "").strip() or not str(reason or "").strip():
            raise ValueError("для сброса latch нужны актор и причина")
        account = account_id or self.account_id
        previous = self.latch_state(account)
        now = self._now()
        if self._latches is not None:
            self._latches.clear(account, actor=actor, reason=reason, at=now)
        else:
            self._memory_latch[account] = {"account_id": account, "latched": False, "reason": reason,
                                           "actor": actor, "run_id": "", "rule_id": "", "updated_at": now,
                                           "metrics": {}}
        entry = self.gateway.record_operation(
            "autostop_latch_reset", actor=actor, reason=reason,
            metrics={"account_id": account, "confirmed": True, "previous": previous},
            fingerprint=f"operator:autostop_latch_reset:{account}:{int(now.timestamp())}")
        return {"account_id": account, "latched": False, "actor": actor, "reason": reason,
                "reset_at": now.isoformat(), "journal_hash": entry.get("hash"), "previous": previous}

    def _now(self) -> datetime:
        return as_utc(self._clock())

    def _threshold(self, rule_id: str) -> Optional[float]:
        spec = (self.gateway.rules or {}).get(rule_id) or {}
        if not spec.get("enabled"):
            return None
        try:
            value = float(spec.get("value") or 0.0)
        except (TypeError, ValueError):
            return None
        return value if math.isfinite(value) and value > 0 else None

    def evaluate(self, now: Optional[datetime] = None) -> AutoStopReport:
        current = as_utc(now if now is not None else self._now())
        snapshot = self.snapshot_provider(self.account_id)
        ensure_fresh_snapshot(snapshot, current, max_age_s=self.snapshot_max_age_s,
                              min_version=self._last_snapshot_version.get(self.account_id))
        session_key, session_start = trading_session_start(current, self.calendar)
        net_flows = self._net_flows(session_start, current)
        equity = float(snapshot.equity)
        adjusted = equity - net_flows
        baseline = self._get_baseline(session_key)
        if baseline is None:
            baseline = {
                "account_id": self.account_id, "session_key": session_key,
                "session_start_utc": session_start, "day_start_equity": adjusted,
                "peak_equity": adjusted, "updated_at": current,
            }
            self._save_baseline(baseline)
        else:
            peak = max(float(baseline["peak_equity"]), adjusted)
            if peak != float(baseline["peak_equity"]):
                self._save_baseline({**baseline, "peak_equity": peak,
                                     "updated_at": current})
            baseline = {**baseline, "peak_equity": peak}
        day_start = float(baseline["day_start_equity"])
        peak = float(baseline["peak_equity"])
        daily_pnl = adjusted - day_start
        daily_pnl_pct = daily_pnl / day_start * 100.0 if day_start > 0 else 0.0
        drawdown_pct = (peak - adjusted) / peak * 100.0 if peak > 0 else 0.0

        daily_limit = self._threshold("auto_daily_loss_pct")
        drawdown_limit = self._threshold("auto_drawdown_limit_pct")
        daily_hit = daily_limit is not None and daily_pnl_pct <= -daily_limit
        drawdown_hit = drawdown_limit is not None and drawdown_pct >= drawdown_limit
        triggered = daily_hit or drawdown_hit
        rule_id = "auto_daily_loss_pct" if daily_hit else (
            "auto_drawdown_limit_pct" if drawdown_hit else "")
        reason = "auto_daily_loss" if daily_hit else ("auto_drawdown" if drawdown_hit else "")
        before = bool((self.gateway.rules.get("kill_switch") or {}).get("enabled"))
        after = before
        latch_before = self.latch_state(self.account_id)
        latched = bool(latch_before.get("latched"))
        run_id = "run-" + uuid.uuid4().hex[:10]
        metrics = {
            "account_id": self.account_id, "session_key": session_key,
            "session_start_utc": session_start.isoformat(),
            "evaluated_at": current.isoformat(), "equity": equity,
            "adjusted_equity": adjusted, "day_start_equity": day_start,
            "peak_equity": peak, "net_external_flows": net_flows,
            "daily_pnl": daily_pnl, "daily_pnl_pct": daily_pnl_pct,
            "drawdown_pct": drawdown_pct, "daily_limit_pct": daily_limit,
            "drawdown_limit_pct": drawdown_limit,
        }
        effective_rule = rule_id if triggered else (latch_before.get("rule_id") or rule_id or "auto_daily_loss_pct")
        effective_reason = reason if triggered else (latch_before.get("reason") or reason or "auto_stop_latch")
        if triggered and not latched:
            self._save_latch(account_id=self.account_id, reason=effective_reason, actor="система",
                             run_id=run_id, rule_id=effective_rule, metrics=metrics)
        if (triggered or latched) and not before:
            new_rules = copy.deepcopy(self.gateway.rules)
            new_rules.setdefault("kill_switch", {"enabled": False, "value": True})
            new_rules["kill_switch"]["enabled"] = True
            self.gateway.set_rules(new_rules, actor="система",
                                   fingerprint=f"system:{effective_rule}:{run_id}",
                                   reason=effective_reason, metrics=metrics)
            after = bool((self.gateway.rules.get("kill_switch") or {}).get("enabled"))
        self._last_snapshot_version[self.account_id] = max(
            int(snapshot.version), self._last_snapshot_version.get(self.account_id, 0))
        if triggered and self.gate is not None:
            # execution-gate можно передать композиционным корнем; он закрывает submit.
            self.gate.kill_switch = True
        report = AutoStopReport(
            account_id=self.account_id, run_id=run_id, evaluated_at=current,
            session_key=session_key, session_start=session_start, equity=equity,
            adjusted_equity=adjusted, day_start_equity=day_start, peak_equity=peak,
            net_external_flows=net_flows, daily_pnl=daily_pnl,
            daily_pnl_pct=daily_pnl_pct, drawdown_pct=drawdown_pct,
            triggered=triggered, reason=reason, rule_id=rule_id,
            kill_switch_before=before, kill_switch_after=after,
            latched_before=latched, latched_after=bool(self.latch_state(self.account_id).get("latched")),
            latch_reason=str(self.latch_state(self.account_id).get("reason") or ""))
        self.last_report = report
        return report

    def run(self, now: Optional[datetime] = None) -> AutoStopReport:
        return self.evaluate(now)

    def _run_forever(self) -> None:
        while not self._stop.wait(self.interval_s):
            if not self._lease.valid():
                return
            try:
                self.evaluate()
            except Exception:
                logger.exception("auto-stop evaluation failed")

    def start(self) -> bool:
        if self._thread is not None and self._thread.is_alive():
            return True
        if not self._lease.acquire():
            return False
        self._stop.clear()
        self._thread = threading.Thread(target=self._run_forever, name="finvex-auto-stop",
                                        daemon=True)
        self._thread.start()
        return True

    def stop(self, timeout: float = 2.0) -> bool:
        if not stop_worker(self._stop, self._thread, timeout):
            return False
        self._thread = None
        self._lease.release()
        return True
