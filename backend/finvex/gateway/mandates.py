"""Мандаты: сценарий пользователя, который агент не может изменить.

Draft можно редактировать. Активация фиксирует версию и автора утверждения.
Guard проверяет каждое действие по активному мандату.
"""
from __future__ import annotations

import json
import math
import re
import uuid
from datetime import datetime, time
from typing import Callable, Optional

from finvex.core.models import MSK

from .contracts import SUPPORTED_ACTIONS, digest
from .models import SYMBOL_RE
from finvex.core.market import session_open
from finvex.storage.repositories import MandateRepository, utc_iso

STATUSES = ("draft", "active", "revoked", "expired")
MAX_TEXT = 8000
MAX_DIRECTIVE = 2000
MAX_WINDOWS = 20
MAX_CONDITIONS = 10
CONDITION_MAX_AGE_MIN = 180
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
DAY_ALIASES = {**{str(i): d for i, d in enumerate(WEEKDAYS, 1)}, **{d: d for d in WEEKDAYS}}
CONDITION_KINDS = ("price", "rsi14", "volatility_20d_pct")
CONDITION_OPS = ("gte", "lte", "between")
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
STRUCTURE_KEYS = (
    "symbols", "sides", "allowed_actions", "max_quantity", "max_notional",
    "max_orders_per_day", "max_price_drift_pct", "valid_from", "valid_until", "agents", "require_approval",
    "approval_mode", "approval_above_notional", "windows", "conditions",
)
APPROVAL_MODES = ("operator", "auto")


def clean_directive(raw) -> str:
    text = str(raw or "").strip()
    if len(text) > MAX_DIRECTIVE:
        raise MandateError(f"directive: максимум {MAX_DIRECTIVE} символов")
    return text


def directive_hash(directive: str) -> str:
    return digest({"directive": str(directive or "")})


def _structure_body(body: dict) -> dict:
    out = dict(body or {})
    if not isinstance(out.get("windows"), list):
        out["windows"] = []
    if not isinstance(out.get("conditions"), list):
        out["conditions"] = []
    if out.get("approval_mode") not in APPROVAL_MODES:
        out["approval_mode"] = "operator"      # старые мандаты: решение принимает оператор
    return out


def structure_policy_hash(body: dict) -> str:
    safe = _structure_body(body)
    # max_price_drift_pct=None — «как раньше»: не включаем ключ, чтобы хэши старых мандатов не менялись.
    keys = [k for k in STRUCTURE_KEYS
            if not (k == "max_price_drift_pct" and safe.get(k) is None)
            and not (k == "approval_above_notional" and safe.get(k) is None)]
    return digest({k: safe.get(k) for k in keys})


def _windows(raw) -> list:
    if raw in (None, ""):
        return []
    if not isinstance(raw, list):
        raise MandateError("windows должен быть списком")
    out = []
    for item in raw[:MAX_WINDOWS]:
        if not isinstance(item, dict):
            raise MandateError("каждое окно должно быть объектом")
        days = item.get("days")
        if not isinstance(days, list) or not days:
            raise MandateError("window.days: непустой список дней")
        clean_days = []
        for day in days:
            key = str(day).strip().lower()
            if key in DAY_ALIASES:
                key = DAY_ALIASES[key]
            if key not in WEEKDAYS:
                raise MandateError(f"window.days: неизвестный день {day}")
            if key not in clean_days:
                clean_days.append(key)
        start, end = str(item.get("from") or ""), str(item.get("to") or "")
        if not HHMM.match(start) or not HHMM.match(end) or start == end:
            raise MandateError(f"window: время {start}–{end} должно быть в формате HH:MM и from != to")
        out.append({"days": clean_days, "from": start, "to": end})
    return out


def _conditions(raw) -> list:
    if raw in (None, ""):
        return []
    if isinstance(raw, str):       # совместимость с прежним полем conditions: оно не исполнялось
        return []
    if not isinstance(raw, list):
        raise MandateError("conditions должен быть списком")
    out = []
    for item in raw[:MAX_CONDITIONS]:
        if not isinstance(item, dict):
            raise MandateError("каждое условие должно быть объектом")
        kind, op = str(item.get("kind") or "").lower(), str(item.get("op") or "").lower()
        if kind not in CONDITION_KINDS:
            raise MandateError(f"condition.kind: {', '.join(CONDITION_KINDS)}")
        if op not in CONDITION_OPS:
            raise MandateError(f"condition.op: {', '.join(CONDITION_OPS)}")
        try:
            value = float(item.get("value"))
        except (TypeError, ValueError) as exc:
            raise MandateError("condition.value: число") from exc
        value2 = None
        if op == "between":
            try:
                value2 = float(item.get("value2"))
            except (TypeError, ValueError) as exc:
                raise MandateError("condition.value2: число для between") from exc
            if value2 < value:
                raise MandateError("condition.value2 должен быть >= value")
        if not math.isfinite(value) or (value2 is not None and not math.isfinite(value2)):
            raise MandateError("condition: конечное число")
        if kind == "rsi14" and not 0 <= value <= 100:
            raise MandateError("condition.rsi14: 0..100")
        if kind == "volatility_20d_pct" and value < 0:
            raise MandateError("condition.volatility_20d_pct: >= 0")
        side = str(item.get("side") or "any").lower()
        if side not in ("buy", "sell", "any"):
            raise MandateError("condition.side: buy, sell или any")
        item_out = {"kind": kind, "op": op, "value": value, "side": side}
        if value2 is not None:
            item_out["value2"] = value2
        out.append(item_out)
    return out


def _resolve_number(ctx: Optional[dict], kind: str) -> Optional[float]:
    if not isinstance(ctx, dict):
        return None
    value = ctx.get(kind)
    try:
        value = float(value)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def evaluate_mandate(row: dict, *, now: datetime, agent_id: str, action: str, symbol: str, side: str,
                     quantity: float, ctx: Optional[dict], orders_today: int) -> dict:
    """Проверка действия по публичному мандату. Не зависит от хранилища."""
    if row.get("status") != "active":
        return {"ok": False, "code": "mandate_status", "message": f"мандат в статусе {row.get('status')}"}
    local_now = now if now.tzinfo else now.replace(tzinfo=MSK)
    local_now = local_now.astimezone(MSK)
    if row.get("valid_from") and _dt(row["valid_from"], "valid_from") > local_now:
        return {"ok": False, "code": "mandate_not_started", "message": "мандат ещё не действует"}
    if row.get("valid_until") and _dt(row["valid_until"], "valid_until") < local_now:
        return {"ok": False, "code": "mandate_expired", "message": "мандат истёк"}
    if row.get("agents") and agent_id not in row["agents"]:
        return {"ok": False, "code": "mandate_agent", "message": "мандат не выдан этому агенту"}
    if action not in row.get("allowed_actions", []):
        return {"ok": False, "code": "mandate_action", "message": f"действие {action} не разрешено мандатом"}
    if row.get("symbols") and symbol not in row["symbols"]:
        return {"ok": False, "code": "mandate_symbol", "message": f"{symbol} вне мандата"}
    if row.get("sides") and side not in row["sides"]:
        return {"ok": False, "code": "mandate_side", "message": f"сторона {side} вне мандата"}
    if row.get("max_quantity") is not None and quantity > float(row["max_quantity"]):
        return {"ok": False, "code": "mandate_quantity",
                "message": f"объём {quantity:g} больше лимита мандата {row['max_quantity']:g}"}
    if row.get("max_notional") is not None:
        price = _resolve_number(ctx, "price")
        if price is None:
            return {"ok": False, "code": "mandate_notional", "message": "нет цены для проверки лимита мандата"}
        notional = quantity * price
        if notional > float(row["max_notional"]):
            return {"ok": False, "code": "mandate_notional",
                    "message": f"сумма заявки {notional:g} больше лимита мандата {row['max_notional']:g}"}
    if row.get("max_orders_per_day") is not None and orders_today >= int(row["max_orders_per_day"]):
        return {"ok": False, "code": "mandate_frequency", "message": "исчерпан лимит действий по мандату на сегодня"}
    windows = row.get("windows") if isinstance(row.get("windows"), list) else []
    if windows:
        if not session_open(local_now, symbol):
            return {"ok": False, "code": "mandate_market_closed", "message": "рынок закрыт: окно мандата не проверяется"}
        clock = local_now.time()
        day = WEEKDAYS[local_now.weekday()]
        prev_day = WEEKDAYS[(local_now.weekday() - 1) % 7]
        if not any(_window_open(w, clock, day, prev_day) for w in windows):
            return {"ok": False, "code": "mandate_window", "message": "действие вне окна времени мандата"}
    conditions = [c for c in (row.get("conditions") if isinstance(row.get("conditions"), list) else [])
                  if str(c.get("side") or "any") in ("any", side)]
    if conditions:
        age = _resolve_number(ctx, "data_age_min")
        if age is None:
            return {"ok": False, "code": "mandate_condition_data",
                    "message": "нет возраста данных для проверки условий мандата"}
        if age > CONDITION_MAX_AGE_MIN:
            return {"ok": False, "code": "mandate_condition_stale",
                    "message": f"данные старше {CONDITION_MAX_AGE_MIN} мин: условия мандата не проверяются"}
    for cond in conditions:
        got = _resolve_number(ctx, cond.get("kind", ""))
        if got is None:
            return {"ok": False, "code": "mandate_condition_data",
                    "message": f"нет данных для условия мандата: {cond.get('kind')}"}
        op, value = cond.get("op"), float(cond.get("value"))
        ok = got >= value if op == "gte" else got <= value if op == "lte" else value <= got <= float(cond.get("value2"))
        if not ok:
            return {"ok": False, "code": "mandate_condition",
                    "message": f"условие мандата не выполнено: {cond.get('kind')} {op} {value:g}"}
    # Согласование не отменяет проверок: сначала действие должно попасть в границы
    # мандата, и только потом требуется решение оператора.
    return {"ok": True, "code": "mandate_ok", "message": "действие в рамках мандата",
            "approval_required": bool(row.get("require_approval")),
            "approval_mode": str(row.get("approval_mode") or "operator"),
            "approval_above_notional": row.get("approval_above_notional")}


def _dt_time(raw) -> time:
    h, m = str(raw).split(":")
    return time(int(h), int(m))


def _window_open(window: dict, clock: time, day: str, prev_day: str) -> bool:
    """from включительно, to исключительно. Если from > to, окно идёт через полночь."""
    start, end = _dt_time(window.get("from")), _dt_time(window.get("to"))
    days = window.get("days", [])
    if start < end:
        return day in days and start <= clock < end
    return (day in days and clock >= start) or (prev_day in days and clock < end)


class MandateError(ValueError):
    pass


def _dt(raw, field: str) -> datetime:
    if isinstance(raw, datetime):
        d = raw
    else:
        try:
            d = datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
        except (TypeError, ValueError) as exc:
            raise MandateError(f"{field}: ожидается ISO-дата") from exc
    return d if d.tzinfo else d.replace(tzinfo=MSK)


def normalize_structure(raw: dict, *, strict: bool = False) -> dict:
    if not isinstance(raw, dict):
        raise MandateError("structure должен быть объектом")
    out: dict = {}

    symbols = raw.get("symbols")
    if symbols is None:
        symbols = []
    if not isinstance(symbols, list):
        raise MandateError("symbols должен быть списком")
    clean_symbols = []
    for s in symbols[:50]:
        sym = str(s or "").strip().upper()
        if not SYMBOL_RE.match(sym):
            raise MandateError(f"некорректный тикер: {s}")
        if sym not in clean_symbols:
            clean_symbols.append(sym)
    out["symbols"] = clean_symbols

    sides = raw.get("sides")
    if sides is None:
        sides = ["buy", "sell"]
    if not isinstance(sides, list) or any(str(s).lower() not in ("buy", "sell") for s in sides):
        raise MandateError("sides: список из buy/sell")
    out["sides"] = list(dict.fromkeys(str(s).lower() for s in sides))

    actions = raw.get("allowed_actions")
    if actions is None:
        actions = ["place_order"]
    if not isinstance(actions, list) or not actions:
        raise MandateError("allowed_actions: непустой список")
    bad = [a for a in actions if str(a) not in SUPPORTED_ACTIONS]
    if bad:
        raise MandateError("actions вне поддерживаемых: " + ", ".join(map(str, bad)))
    out["allowed_actions"] = list(dict.fromkeys(str(a) for a in actions))

    for key in ("max_quantity", "max_notional"):
        value = raw.get(key)
        if value in (None, ""):
            if strict and key == "max_quantity":
                raise MandateError(f"{key}: обязательное поле")
            out[key] = None
            continue
        try:
            n = float(value)
        except (TypeError, ValueError) as exc:
            raise MandateError(f"{key}: число") from exc
        if not math.isfinite(n) or n <= 0:
            raise MandateError(f"{key}: > 0")
        out[key] = n

    value = raw.get("approval_above_notional")
    if value in (None, ""):
        out["approval_above_notional"] = None
    else:
        try:
            n = float(value)
        except (TypeError, ValueError) as exc:
            raise MandateError("approval_above_notional: число") from exc
        if not math.isfinite(n) or n < 0:
            raise MandateError("approval_above_notional: >= 0")
        out["approval_above_notional"] = n

    value = raw.get("max_price_drift_pct")
    if value in (None, ""):
        out["max_price_drift_pct"] = None
    else:
        try:
            n = float(value)
        except (TypeError, ValueError) as exc:
            raise MandateError("max_price_drift_pct: число") from exc
        if not math.isfinite(n) or n < 0 or n > 100:
            raise MandateError("max_price_drift_pct: 0..100")
        out["max_price_drift_pct"] = n

    value = raw.get("max_orders_per_day")
    if value in (None, ""):
        if strict:
            raise MandateError("max_orders_per_day: обязательное поле")
        out["max_orders_per_day"] = None
    else:
        try:
            n = int(value)
        except (TypeError, ValueError) as exc:
            raise MandateError("max_orders_per_day: целое число") from exc
        if n <= 0:
            raise MandateError("max_orders_per_day: > 0")
        out["max_orders_per_day"] = n

    for key in ("valid_from", "valid_until"):
        value = raw.get(key)
        if value in (None, ""):
            if strict:
                raise MandateError(f"{key}: обязательное поле")
            out[key] = None
        else:
            out[key] = _dt(value, key).isoformat(timespec="seconds")
    if out.get("valid_from") and out.get("valid_until") and out["valid_from"] >= out["valid_until"]:
        raise MandateError("valid_until должен быть позже valid_from")

    agents = raw.get("agents")
    if agents is None:
        agents = []
    if not isinstance(agents, list):
        raise MandateError("agents должен быть списком")
    out["agents"] = list(dict.fromkeys(str(a).strip()[:64] for a in agents if str(a).strip()))[:50]
    out["require_approval"] = bool(raw.get("require_approval", False))
    mode = str(raw.get("approval_mode") or "operator").strip().lower()
    if mode not in APPROVAL_MODES:
        raise MandateError("approval_mode: operator или auto")
    out["approval_mode"] = mode
    out["windows"] = _windows(raw.get("windows"))
    out["conditions"] = _conditions(raw.get("conditions"))
    return out


class MandateStore:
    def __init__(self, db=None, *, clock: Optional[Callable[[], datetime]] = None) -> None:
        self.db = db
        self.repo = MandateRepository(db) if db is not None else None
        self.clock = clock or (lambda: datetime.now(MSK))
        self._items: dict[str, dict] = {}

    def _now(self) -> datetime:
        return self.clock()

    def _expire(self, row: dict) -> dict:
        until = (row.get("body") or {}).get("valid_until")
        if row.get("status") == "active" and until:
            try:
                if _dt(until, "valid_until") < self._now():
                    row["status"] = "expired"
                    row["version"] = int(row.get("version") or 1) + 1
                    row["updated_at"] = utc_iso(self._now())
                    self._save(row)
            except MandateError:
                pass
        return row

    @staticmethod
    def _public(row: dict) -> dict:
        body = _structure_body(row.get("body") or {})
        directive = str(body.get("directive") or "")
        return {"id": row["id"], "owner": row["owner"], "status": row["status"], "version": row["version"],
                "created_at": row["created_at"], "updated_at": row["updated_at"],
                "approved_by": row.get("approved_by"), "approved_at": row.get("approved_at"),
                "revoked_at": row.get("revoked_at"), **body,
                "directive": directive, "directive_hash": directive_hash(directive),
                "structure_hash": structure_policy_hash(body)}

    def get(self, mandate_id: str) -> Optional[dict]:
        if self.db is not None:
            row = self.repo.get(mandate_id)
            return self._public(self._expire(row)) if row else None
        row = self._items.get(mandate_id)
        return self._public(self._expire(row)) if row else None

    def assigned(self, agent_id: str) -> list:
        """Мандаты, применимые к агенту: явно назначенные или без привязки (любой агент).

        Возвращаются и draft/revoked/expired: наличие такого мандата у агента —
        повод отказать, а не повод молча пропустить действие.
        """
        return [m for m in self.list() if not (m.get("agents") or []) or agent_id in (m.get("agents") or [])]

    def list(self, status: str = "") -> list:
        if self.db is not None:
            rows = self.repo.list()
        else:
            rows = list(self._items.values())
        out = [self._public(self._expire(r)) for r in rows]
        return [r for r in out if not status or r["status"] == status]

    def create(self, owner: str, text: str, structure: dict, directive: str = "") -> dict:
        owner = str(owner or "").strip()[:120]
        if not owner:
            raise MandateError("укажите владельца мандата")
        text = str(text or "").strip()
        if not text:
            raise MandateError("укажите текст мандата")
        body = normalize_structure(structure, strict=False)
        body["text"] = text[:MAX_TEXT]
        body["directive"] = clean_directive(directive)
        now = utc_iso(self._now())
        row = {"id": "man_" + uuid.uuid4().hex[:12], "owner": owner, "status": "draft", "version": 1,
               "created_at": now, "updated_at": now, "approved_by": None, "approved_at": None,
               "revoked_at": None, "body": body}
        self._save(row)
        return self._public(row)

    def update(self, mandate_id: str, changes: dict, actor: str) -> dict:
        row = self._load(mandate_id)
        if row["status"] not in ("draft", "active"):
            raise MandateError("редактировать можно только черновик или активный мандат")
        body = dict(row["body"])
        active = row["status"] == "active"
        if "structure" in changes and active:
            raise MandateError("структуру активного мандата меняйте через новый черновик")
        if "text" in changes and active:
            raise MandateError("описание активного мандата меняйте через новый черновик")
        changed = False
        if "text" in changes:
            text = str(changes.get("text") or "").strip()
            if not text:
                raise MandateError("пустой текст мандата")
            if text != str(body.get("text") or ""):
                body["text"] = text[:MAX_TEXT]
                changed = True
        if "structure" in changes:
            before = {k: body.get(k) for k in STRUCTURE_KEYS}
            body.update(normalize_structure(changes.get("structure") or {}, strict=False))
            if before != {k: body.get(k) for k in STRUCTURE_KEYS}:
                changed = True
        if "directive" in changes:
            directive = clean_directive(changes.get("directive"))
            if directive != str(body.get("directive") or ""):
                body["directive"] = directive
                changed = True
                if active:
                    # Директива входит в версию и требует повторного согласования.
                    row["status"] = "draft"
                    row["approved_by"] = None
                    row["approved_at"] = None
        if not changed:
            return self._public(row)
        row["body"] = body
        row["version"] = int(row["version"]) + 1
        row["updated_at"] = utc_iso(self._now())
        self._save(row)
        return self._public(row)

    def activate(self, mandate_id: str, actor: str) -> dict:
        row = self._load(mandate_id)
        if row["status"] != "draft":
            raise MandateError("активировать можно только черновик")
        body = normalize_structure(row["body"], strict=True)
        body["text"] = (row["body"] or {}).get("text", "")
        body["directive"] = clean_directive((row["body"] or {}).get("directive"))
        if not body.get("symbols"):
            raise MandateError("укажите хотя бы один тикер")
        row["body"] = body
        row["status"] = "active"
        row["approved_by"] = str(actor or "оператор")[:120]
        row["approved_at"] = utc_iso(self._now())
        row["updated_at"] = row["approved_at"]
        row["version"] = int(row["version"]) + 1
        self._save(row)
        return self._public(row)

    def revoke(self, mandate_id: str, actor: str) -> dict:
        row = self._load(mandate_id)
        if row["status"] not in ("draft", "active"):
            raise MandateError("отозвать можно только черновик или активный мандат")
        row["status"] = "revoked"
        row["revoked_at"] = utc_iso(self._now())
        row["approved_by"] = row.get("approved_by") or str(actor or "оператор")[:120]
        row["updated_at"] = row["revoked_at"]
        row["version"] = int(row["version"]) + 1
        self._save(row)
        return self._public(row)

    def check(self, mandate_id: str, *, agent_id: str, action: str, symbol: str, side: str,
              quantity: float, ctx: Optional[dict], orders_today: int) -> dict:
        row = self.get(mandate_id)
        if row is None:
            return {"ok": False, "code": "mandate_not_found", "message": "мандат не найден"}
        result = evaluate_mandate(row, now=self._now(), agent_id=agent_id, action=action, symbol=symbol,
                                  side=side, quantity=quantity, ctx=ctx, orders_today=orders_today)
        return {**result, "mandate": row} if result["ok"] else result

    def _load(self, mandate_id: str) -> dict:
        if self.db is not None:
            row = self.repo.get(mandate_id)
            if row:
                return row
        else:
            row = self._items.get(mandate_id)
            if row:
                return row
        raise MandateError("мандат не найден")

    def _save(self, row: dict) -> None:
        body = row["body"]
        if self.db is not None:
            self.repo.save(row)
        self._items[row["id"]] = {**row, "body": body}
