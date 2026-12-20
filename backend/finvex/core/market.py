"""Рыночный календарь: сессии, свежесть цены. Общий для guard и mandates."""
from __future__ import annotations

from datetime import datetime, time, timedelta

CRYPTO_SUFFIXES = ("USDT", "USDC", "PERP")
STALE_AFTER_MIN = 180.0


def _asset(symbol: str):
    try:
        from .universe import active_universe
        universe = active_universe()
        return universe.asset(symbol) if universe is not None else None
    except Exception:
        return None


def is_crypto(symbol: str) -> bool:
    asset = _asset(symbol)
    if asset is not None:
        return asset.market == "crypto"
    return symbol.upper().endswith(CRYPTO_SUFFIXES)


def next_open(now: datetime, symbol: str) -> datetime:
    """Ближайшее открытие сессии; при наличии universe.yaml — по календарю актива."""
    asset = _asset(symbol)
    if asset is not None:
        return asset.session.next_open(now)
    if is_crypto(symbol):
        return now
    d = now
    if d.weekday() < 5 and d.timetz().replace(tzinfo=None) < time(10, 0):
        return d.replace(hour=10, minute=0, second=0, microsecond=0)
    d = (d + timedelta(days=1)).replace(hour=10, minute=0, second=0, microsecond=0)
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def session_open(now: datetime, symbol: str) -> bool:
    asset = _asset(symbol)
    if asset is not None:
        return asset.is_open(now)
    if is_crypto(symbol):
        return True
    return now.weekday() < 5 and time(10, 0) <= now.timetz().replace(tzinfo=None) <= time(18, 40)


def market_freshness(now: datetime, symbol: str, price_time, data_age_min,
                     stale_after_min: float = STALE_AFTER_MIN) -> dict:
    """Свежесть цены с учётом расписания: вне сессии старая цена — норма, а не авария.

    Для акций в начале сессии возраст считается от открытия, а не от прошлой пятницы:
    иначе первая цена нового дня выглядела бы устаревшей на много часов.
    Для крипты расписание круглосуточное, поэтому порог действует всегда.
    """
    sym = (symbol or "").strip().upper()
    crypto = is_crypto(sym)
    opened = True if crypto else session_open(now, sym)
    age = None if data_age_min is None else max(float(data_age_min), 0.0)
    effective, reason = age, ("no_data" if age is None else "fresh")
    if not opened:
        effective, reason = 0.0, "session_closed"
    elif age is not None and not crypto:
        start = now.replace(hour=10, minute=0, second=0, microsecond=0)
        try:
            pt = datetime.fromisoformat(price_time) if isinstance(price_time, str) else price_time
            if isinstance(pt, datetime):
                if pt.tzinfo is None:
                    pt = pt.replace(tzinfo=now.tzinfo)
                if pt < start:
                    effective = max((now - start).total_seconds() / 60.0, 0.0)
        except (TypeError, ValueError):
            pass
    stale = bool(opened and effective is not None and effective > stale_after_min)
    if stale:
        reason = "old_data"
    return {"session": "24h" if crypto else ("open" if opened else "closed"), "session_open": bool(opened),
            "stale": stale, "stale_after_min": float(stale_after_min),
            "effective_age_min": None if effective is None else round(effective, 1), "reason": reason,
            "next_open": None if opened or crypto else next_open(now, sym).isoformat(timespec="minutes")}
