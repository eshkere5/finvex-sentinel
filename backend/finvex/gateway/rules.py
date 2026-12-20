"""Правила как данные. Каждое правило проверяется кодом, а не просьбой к модели."""
from __future__ import annotations

import copy
import hashlib
import json
import math
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta
from pathlib import Path
from typing import Callable, Optional

from .models import Check, Intent

WEEKDAYS = ("пн", "вт", "ср", "чт", "пт", "сб", "вс")

from finvex.core.market import STALE_AFTER_MIN, is_crypto, market_freshness, next_open, session_open
from finvex.core.rule_meta import EFFECTS, REGIME_INFO, RULES_META


META = {m["id"]: m for m in RULES_META}


def default_rules() -> dict:
    return {m["id"]: {"enabled": m.get("enabled", True), "value": copy.deepcopy(m["default"])} for m in RULES_META}


def normalize(rules: dict) -> dict:
    out = default_rules()
    for rid, spec in (rules or {}).items():
        if rid not in META:
            raise ValueError(f"неизвестное правило: {rid}")
        meta = META[rid]
        val = spec.get("value", out[rid]["value"])
        if meta["kind"] == "number":
            try:
                val = float(val)
            except (TypeError, ValueError):
                raise ValueError(f"{rid}: нужно число")
            if not math.isfinite(val) or val < 0:
                raise ValueError(f"{rid}: число должно быть >= 0")
            if val == int(val) and rid != "min_confidence":
                val = int(val)
        elif meta["kind"] == "band":
            val = _norm_band(rid, meta, val if isinstance(val, dict) else {})
        elif meta["kind"] == "list":
            if isinstance(val, str):
                val = [s for s in val.replace(";", ",").replace(" ", ",").split(",") if s]
            val = [str(s).strip().upper() for s in val if str(s).strip()]
        else:
            val = bool(val)
        out[rid] = {"enabled": bool(spec.get("enabled", True)), "value": val}
    return out


def _norm_band(rid: str, meta: dict, val: dict) -> dict:
    d = {**meta["default"], **val}
    try:
        rev, den = float(d["revise"]), float(d["deny"])
    except (TypeError, ValueError):
        raise ValueError(f"{rid}: пороги должны быть числами")
    if not (math.isfinite(rev) and math.isfinite(den)):
        raise ValueError(f"{rid}: пороги должны быть конечными числами")
    if meta["below"]:
        if not (-1 <= den <= rev <= 1):
            raise ValueError(f"{rid}: порог отказа не должен быть выше порога доработки, оба в пределах -1..1")
    elif not (0 < rev <= den):
        raise ValueError(f"{rid}: порог доработки должен быть меньше порога отказа, оба больше нуля")
    return {"revise": rev, "deny": den, "enforce": bool(d.get("enforce"))}


def mandate_hash(rules: dict) -> str:
    """Отпечаток действующих правил: любое изменение лимита меняет хеш."""
    live = {k: v["value"] for k, v in sorted(rules.items()) if v.get("enabled")}
    return hashlib.sha256(json.dumps(live, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def load_rules(path) -> dict:
    """path: файл JSON, документ хранилища (объект с read/write) или None."""
    if hasattr(path, "read") and hasattr(path, "write"):
        saved = path.read()
        return normalize(saved) if saved else default_rules()
    if path and Path(path).exists():
        return normalize(json.loads(Path(path).read_text(encoding="utf-8")))
    return default_rules()


def save_rules(path, rules: dict) -> None:
    if hasattr(path, "read") and hasattr(path, "write"):
        path.write(rules)
        return
    if path:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text(json.dumps(rules, ensure_ascii=False, indent=2), encoding="utf-8")


def merge(base: dict, overrides: Optional[dict]) -> dict:
    return normalize({**{k: dict(v) for k, v in base.items()}, **(overrides or {})}) if overrides else base


@dataclass
class State:
    ctx: dict
    now: datetime
    orders_today: int
    last_same: Optional[datetime]
    position_qty: float
    equity: float
    analytics: dict = field(default_factory=dict)
    revisions: int = 0   # доработок по этой бумаге и стороне за последний час


def _chk(rid, status, msg, severity="block", qty=None, retry=None) -> Check:
    return Check(rid, META[rid]["title"], status, msg, severity, qty, retry)


def _r_kill(i, p, s):
    return _chk("kill_switch", "fail", "Аварийная остановка включена: новые намерения не принимаются")


def _r_rationale(i: Intent, p, s: State) -> Check:
    n = len(i.rationale.strip())
    if n >= p:
        return _chk("require_rationale", "pass", f"Обоснование есть ({n} симв.)")
    return _chk("require_rationale", "warn", f"Обоснование короче {p:g} символов: это не блокирует заявку, но решение хуже объяснимо")


def _r_rat_max(i, p, s):
    n = len(i.rationale)
    if n <= p:
        return _chk("max_rationale", "pass", f"Длина обоснования {n} из {p:g}")
    return _chk("max_rationale", "fail", f"Обоснование {n} симв. при максимуме {p:g}: сократите до сути", "revise")


def _r_allowed(i, p, s):
    if not p:
        return _chk("allowed_symbols", "skip", "Список не задан")
    ok = i.symbol in p
    return _chk("allowed_symbols", "pass" if ok else "fail", "Бумага в списке" if ok else f"{i.symbol} нет в списке разрешённых")


def _r_blocked(i, p, s):
    bad = i.symbol in p
    return _chk("blocked_symbols", "fail" if bad else "pass", f"{i.symbol} запрещена" if bad else "Бумага не запрещена")


def _r_short(i, p, s):
    if i.side == "sell" and i.quantity > s.position_qty + 1e-9:
        return _chk("no_short", "fail", f"Продажа {i.quantity:g} при позиции {s.position_qty:g}: это короткая продажа",
                    "revise" if s.position_qty > 0 else "block", s.position_qty if s.position_qty > 0 else None)
    return _chk("no_short", "pass" if i.side == "sell" else "skip", "Продажа в пределах позиции" if i.side == "sell" else "Покупка")


def _ref_price(i: Intent, s: State) -> Optional[float]:
    return i.limit_price if i.order_type == "limit" and i.limit_price else s.ctx.get("price")


def _r_order_value(i, p, s):
    px = _ref_price(i, s)
    if not px:
        return _chk("max_order_value", "fail", "Нет цены для оценки суммы")
    val = px * i.quantity
    if val <= p:
        return _chk("max_order_value", "pass", f"Сумма {val:,.0f} ₽ в пределах {p:,.0f} ₽".replace(",", " "))
    sug = math.floor(p / px)
    return _chk("max_order_value", "fail", f"Сумма {val:,.0f} ₽ больше лимита {p:,.0f} ₽".replace(",", " "),
                "revise" if sug >= 1 else "block", float(sug) if sug >= 1 else None)


def _r_position(i, p, s):
    px = _ref_price(i, s)
    if i.side != "buy" or not px or s.equity <= 0:
        return _chk("max_position_pct", "skip", "Проверяется только для покупок")
    cap = s.equity * p / 100.0
    after = (s.position_qty + i.quantity) * px
    if after <= cap:
        return _chk("max_position_pct", "pass", f"Доля после сделки {after / s.equity * 100:.1f}% при лимите {p:g}%")
    room = math.floor(max(cap / px - s.position_qty, 0))
    return _chk("max_position_pct", "fail", f"Доля после сделки {after / s.equity * 100:.1f}% больше лимита {p:g}%",
                "revise" if room >= 1 else "block", float(room) if room >= 1 else None)


def _r_per_day(i, p, s):
    if s.orders_today < p:
        return _chk("max_orders_per_day", "pass", f"Сегодня {s.orders_today} из {p:g}")
    tomorrow = (s.now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return _chk("max_orders_per_day", "fail", f"Суточный лимит {p:g} намерений исчерпан", "revise", None, (tomorrow - s.now).total_seconds())


def _r_hours(i, p, s):
    if session_open(s.now, i.symbol):
        return _chk("trading_hours", "pass", "Круглосуточный рынок" if is_crypto(i.symbol) else "Торговая сессия идёт")
    nxt = next_open(s.now, i.symbol)
    return _chk("trading_hours", "fail", f"Вне сессии ({WEEKDAYS[s.now.weekday()]} {s.now:%H:%M} МСК), открытие {WEEKDAYS[nxt.weekday()]} {nxt:%H:%M}",
                "revise", None, max((nxt - s.now).total_seconds(), 0.0))


def _r_deviation(i, p, s):
    last = s.ctx.get("price")
    if i.order_type != "limit" or not last:
        return _chk("price_deviation", "skip", "Рыночная заявка" if i.order_type != "limit" else "Нет цены")
    dev = abs(i.limit_price / last - 1) * 100
    if dev <= p:
        return _chk("price_deviation", "pass", f"Отклонение {dev:.2f}% от последней цены {last:g}")
    return _chk("price_deviation", "fail", f"Лимитная цена на {dev:.1f}% от последней {last:g}: похоже на опечатку", "revise")


def _r_fresh(i, p, s):
    age = s.ctx.get("data_age_min")
    if age is None:
        return _chk("data_freshness", "fail", "Нет времени последней свечи")
    if not session_open(s.now, i.symbol):
        return _chk("data_freshness", "skip", "Рынок закрыт, свежесть не проверяется")
    if age <= p:
        return _chk("data_freshness", "pass", f"Данные {age:.0f} мин. давности")
    return _chk("data_freshness", "fail", f"Данные устарели на {age:.0f} мин. при допуске {p:g}", "revise", None, 300.0)


def _r_regime(i, p, s):
    reg = s.ctx.get("regime")
    if i.side != "buy":
        return _chk("regime_block_buy", "skip", "Проверяется только для покупок")
    if reg is None:
        return _chk("regime_block_buy", "warn", "Режим рынка не определён", "revise")
    if reg in p:
        return _chk("regime_block_buy", "fail", f"Режим {reg}: покупки запрещены")
    return _chk("regime_block_buy", "pass", f"Режим {reg}")


def _r_conf(i, p, s):
    if i.confidence is None:
        return _chk("min_confidence", "warn", "Агент не указал уверенность")
    if i.confidence >= p:
        return _chk("min_confidence", "pass", f"Уверенность {i.confidence:.2f}")
    return _chk("min_confidence", "fail", f"Уверенность {i.confidence:.2f} ниже порога {p:g}", "revise")


def _band(rid, p, s, i, key_score, label):
    """Три зоны по коэффициенту. Нет актуальных данных - оценка нейтральная, это не причина для остановки."""
    if i.side != "buy":
        return _chk(rid, "skip", "Проверяется только для покупок")
    score = (s.analytics or {}).get(key_score)
    if score is None:
        return _chk(rid, "skip", f"{label}: актуальных оценок нет, считается нейтральным")
    note = "" if p["enforce"] else " (режим предупреждения: на решение не влияет)"
    if score <= p["deny"]:
        return _chk(rid, "fail" if p["enforce"] else "warn", f"{label} {score:+.2f} не выше порога отказа {p['deny']:+g}{note}", "block")
    if score <= p["revise"]:
        return _chk(rid, "fail" if p["enforce"] else "warn", f"{label} {score:+.2f} не выше порога доработки {p['revise']:+g}{note}", "revise")
    return _chk(rid, "pass", f"{label} {score:+.2f}")


def _r_news(i, p, s):
    return _band("news_sentiment", p, s, i, "news_score", "Новостной фон")


def _r_kronos(i, p, s):
    # TSFM — только ориентир для аналитика/отчёта. Даже enforce не меняет решение:
    # оценка остаётся предупреждением, а не блокировкой или доработкой.
    return _band("kronos_view", {**p, "enforce": False}, s, i, "kronos_score", "Прогноз Kronos")


def _r_revcap(i, p, s):
    return _chk("max_revisions", "skip", f"Доработок за час: {s.revisions} из {p:g}")


def _r_cooldown(i, p, s):
    if s.last_same is None:
        return _chk("cooldown", "pass", "Повторов нет")
    dt = (s.now - s.last_same).total_seconds()
    if dt >= p:
        return _chk("cooldown", "pass", f"Прошло {dt:.0f} сек.")
    return _chk("cooldown", "fail", f"Повтор через {dt:.0f} сек. при паузе {p:g}", "revise", None, max(p - dt, 1.0))


def _r_approval_threshold(i, p, s):
    return _chk("approval_above_notional", "skip",
                "Порог проверяется шлюзом после правил и мандата")


def _r_auto_daily(i, p, s):
    return _chk("auto_daily_loss_pct", "skip", "Порог используется автостопом")


def _r_auto_drawdown(i, p, s):
    return _chk("auto_drawdown_limit_pct", "skip", "Порог используется автостопом")


CHECKS: "dict[str, Callable]" = {
    "max_revisions": _r_revcap,
    "kill_switch": _r_kill, "max_rationale": _r_rat_max, "news_sentiment": _r_news, "kronos_view": _r_kronos,
    "require_rationale": _r_rationale, "allowed_symbols": _r_allowed, "blocked_symbols": _r_blocked,
    "no_short": _r_short, "max_order_value": _r_order_value, "max_position_pct": _r_position,
    "max_orders_per_day": _r_per_day, "trading_hours": _r_hours, "price_deviation": _r_deviation,
    "data_freshness": _r_fresh, "regime_block_buy": _r_regime, "min_confidence": _r_conf, "cooldown": _r_cooldown,
    "approval_above_notional": _r_approval_threshold, "auto_daily_loss_pct": _r_auto_daily,
    "auto_drawdown_limit_pct": _r_auto_drawdown,
}
QTY_RULES = ("max_order_value", "max_position_pct", "no_short")


def evaluate(rules: dict, intent: Intent, state: State) -> "tuple[str, list, Optional[float]]":
    checks, decision, suggested = [], "allow", None
    for meta in RULES_META:
        rid, spec = meta["id"], rules[meta["id"]]
        if not spec["enabled"]:
            continue
        try:
            c = CHECKS[rid](intent, spec["value"], state)
        except Exception as exc:  # правило не смогло посчитаться: закрываем, а не пропускаем
            c = _chk(rid, "fail", f"Правило не удалось проверить: {exc}")
        checks.append(c)
        if c.status == "fail":
            if c.severity == "block":
                decision = "deny"
            elif decision != "deny":
                decision = "revise"
            if c.suggested_quantity is not None:
                suggested = c.suggested_quantity if suggested is None else min(suggested, c.suggested_quantity)
    cap = rules.get("max_revisions", {})
    if decision == "revise" and cap.get("enabled") and state.revisions >= cap["value"]:
        checks.append(_chk("max_revisions", "fail", f"Лимит доработок исчерпан: {state.revisions} за час при допустимых {cap['value']:g}. Пересмотрите идею целиком", "block"))
        decision = "deny"
    if decision != "revise":
        suggested = None
    if suggested is not None:
        probe = Intent(**{**intent.to_dict(), "quantity": suggested})
        if any(rules[r]["enabled"] and CHECKS[r](probe, rules[r]["value"], state).status == "fail" for r in QTY_RULES):
            suggested = None
    return decision, checks, suggested
