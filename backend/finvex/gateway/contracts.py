"""Контракт действия v1: словарь вердиктов, канонический хэш и нормализация claims.

Старые агенты присылают плоский Intent (symbol/side/quantity/...). Новые могут
прислать action+params; для place_order оба варианта дают один и тот же Intent.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import uuid
from typing import Any, Optional

SCHEMA_VERSION = "2026-12-08"
ENGINE_VERSION = os.environ.get("FINVEX_ENGINE_VERSION") or "finvex-2026.12"
VERDICTS = ("allow", "revise", "deny", "needs_approval")
SUPPORTED_ACTIONS = {"place_order"}
CLAIM_METRICS = {"price", "change_1d_pct", "rsi14", "volatility_20d_pct"}
MAX_CLAIMS = 20


def canonical_json(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(obj: Any) -> str:
    return hashlib.sha256(canonical_json(obj).encode("utf-8")).hexdigest()


def _short(value: str, limit: int) -> str:
    return str(value or "").strip()[:limit]


def normalize_claims(raw: Any) -> list:
    """Оставить только утверждения понятной формы; проверка значений — у verifier."""
    if raw in (None, ""):
        return []
    if not isinstance(raw, list):
        raise ValueError("claims должен быть списком")
    out = []
    for item in raw[:MAX_CLAIMS]:
        if not isinstance(item, dict):
            continue
        symbol = _short(item.get("symbol"), 24).upper()
        metric = _short(item.get("metric"), 32).lower()
        try:
            value = float(item.get("value"))
        except (TypeError, ValueError):
            continue
        if not symbol or metric not in CLAIM_METRICS or not math.isfinite(value):
            continue
        claim = {"symbol": symbol, "metric": metric, "value": value}
        if item.get("tolerance_pct") not in (None, ""):
            try:
                claim["tolerance_pct"] = max(0.01, min(50.0, float(item["tolerance_pct"])))
            except (TypeError, ValueError):
                pass
        if item.get("source") not in (None, ""):
            claim["source"] = _short(item.get("source"), 200)
        out.append(claim)
    return out


def normalize_action(raw: dict) -> tuple[str, dict]:
    """Вернуть action и источник order-полей с обратной совместимостью."""
    if not isinstance(raw, dict):
        raise ValueError("действие должно быть объектом")
    action = _short(raw.get("action") or "place_order", 40).lower()
    if action not in SUPPORTED_ACTIONS:
        raise ValueError(f"action: пока поддерживается только {', '.join(sorted(SUPPORTED_ACTIONS))}")
    params = raw.get("params")
    if params in (None, ""):
        params = {}
    if not isinstance(params, dict):
        raise ValueError("params должен быть объектом")
    source = {**raw, **params}
    return action, source


def action_fingerprint(action: str, source: dict, mandate_id: str) -> str:
    """Хэш только исполняемой части: объяснения и claims не создают конфликт повтора."""
    body = {
        "schema": SCHEMA_VERSION,
        "action": action,
        "symbol": str(source.get("symbol") or "").strip().upper(),
        "side": str(source.get("side") or "").strip().lower(),
        "quantity": source.get("quantity"),
        "order_type": str(source.get("order_type") or "market").strip().lower(),
        "limit_price": source.get("limit_price"),
        "mandate_id": mandate_id,
    }
    return digest(body)


def new_action_id() -> str:
    return "act_" + uuid.uuid4().hex[:16]
