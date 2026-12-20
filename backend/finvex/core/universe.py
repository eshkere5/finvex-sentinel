"""Configured trading universe for stage 5 runtime.

Exactly three assets (crypto, Russian, foreign) are declared in
``configs/universe.yaml``.  The module contains no exchange-specific branches:
each asset carries its session, tick/lot, currency, timezone, candle provider
and demo/paper/real-fake adapter choice.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Mapping, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import yaml

from finvex.core.models import MSK
from finvex.core.money import round_price as _round_price, round_quantity as _round_quantity

REQUIRED_MARKETS = ("crypto", "ru", "foreign")
REQUIRED_ADAPTERS = ("demo", "paper", "real_fake")


def _decimal(value, name: str) -> Decimal:
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        raise ValueError(f"{name}: нужно десятичное число")
    if not result.is_finite() or result <= 0:
        raise ValueError(f"{name}: должно быть > 0")
    return result


def _clock(value: str, name: str) -> time:
    try:
        hour, minute = str(value).split(":", 1)
        return time(int(hour), int(minute))
    except (ValueError, TypeError):
        raise ValueError(f"{name}: нужен формат HH:MM")


@dataclass(frozen=True)
class AssetSession:
    calendar: str
    timezone: str
    open: str
    close: str
    weekdays: tuple[int, ...] = (0, 1, 2, 3, 4)

    def _tz(self):
        try:
            return ZoneInfo(self.timezone)
        except ZoneInfoNotFoundError:
            raise ValueError(f"Неизвестный часовой пояс: {self.timezone}")

    def is_open(self, now: datetime) -> bool:
        if self.calendar == "24h":
            return True
        local = now.astimezone(self._tz()) if now.tzinfo else now.replace(tzinfo=MSK).astimezone(self._tz())
        if local.weekday() not in self.weekdays:
            return False
        current = local.timetz().replace(tzinfo=None)
        start, finish = _clock(self.open, "session.open"), _clock(self.close, "session.close")
        if start <= finish:
            return start <= current <= finish
        return current >= start or current <= finish

    def next_open(self, now: datetime) -> datetime:
        if self.calendar == "24h":
            return now.astimezone(MSK) if now.tzinfo else now.replace(tzinfo=MSK)
        local = now.astimezone(self._tz()) if now.tzinfo else now.replace(tzinfo=MSK).astimezone(self._tz())
        start, finish = _clock(self.open, "session.open"), _clock(self.close, "session.close")
        for offset in range(0, 370):
            day = (local + timedelta(days=offset)).date()
            if day.weekday() not in self.weekdays:
                continue
            candidate = datetime.combine(day, start, tzinfo=self._tz())
            if candidate > local:
                return candidate.astimezone(MSK)
            if start > finish and local.time() >= start:
                return (candidate + timedelta(days=1)).astimezone(MSK)
        return local.astimezone(MSK)


@dataclass(frozen=True)
class AssetConfig:
    symbol: str
    market: str
    venue: str
    provider: str
    adapter: str
    currency: str
    timezone: str
    tick_size: Decimal
    lot_size: Decimal
    session: AssetSession
    account_id: str
    name: str = ""
    news_terms: tuple[str, ...] = ()
    reference_price: Optional[Decimal] = None

    def is_open(self, now: datetime) -> bool:
        return self.session.is_open(now)

    def round_quantity(self, quantity) -> Decimal:
        """Round down to a whole lot; never invent an extra lot."""
        return _round_quantity(quantity, self.lot_size)

    def round_price(self, price) -> Decimal:
        return _round_price(price, self.tick_size)


@dataclass(frozen=True)
class MarketProvider:
    provider: str
    resolver: str


@dataclass(frozen=True)
class Universe:
    assets: tuple[AssetConfig, ...]
    markets: Mapping[str, MarketProvider]
    default_market: str = "ru"

    def asset(self, symbol: str) -> Optional[AssetConfig]:
        wanted = str(symbol or "").upper()
        return next((a for a in self.assets if a.symbol.upper() == wanted), None)

    def by_market(self, market: str) -> AssetConfig:
        for asset in self.assets:
            if asset.market == market:
                return asset
        raise KeyError(market)

    def provider_for(self, market: str) -> str:
        return self.markets[market].provider

    def resolver_for(self, market: str) -> str:
        return self.markets[market].resolver

    def session_open(self, now: datetime, symbol: str) -> Optional[bool]:
        asset = self.asset(symbol)
        return asset.is_open(now) if asset else None


def _parse_session(raw: Mapping, *, timezone: str) -> AssetSession:
    session = raw.get("session") if isinstance(raw.get("session"), Mapping) else {}
    calendar = str(session.get("calendar") or raw.get("calendar") or "moex").lower()
    return AssetSession(
        calendar=calendar,
        timezone=str(session.get("timezone") or timezone),
        open=str(session.get("open") or ("00:00" if calendar == "24h" else "10:00")),
        close=str(session.get("close") or ("23:59" if calendar == "24h" else "18:40")),
        weekdays=tuple(int(x) for x in (session.get("weekdays") or ([0, 1, 2, 3, 4, 5, 6] if calendar == "24h" else [0, 1, 2, 3, 4]))),
    )


def parse_universe(raw: Mapping) -> Universe:
    if not isinstance(raw, Mapping):
        raise ValueError("universe.yaml должен быть объектом")
    markets_raw = raw.get("markets") or {}
    markets = {str(k): MarketProvider(provider=str(v.get("provider") or ""), resolver=str(v.get("resolver") or ""))
               for k, v in markets_raw.items()}
    assets_raw = raw.get("assets") or []
    assets = []
    for item in assets_raw:
        if not isinstance(item, Mapping):
            raise ValueError("asset должен быть объектом")
        market = str(item.get("market") or "").lower()
        if market not in REQUIRED_MARKETS:
            raise ValueError(f"asset.market: допустимо {REQUIRED_MARKETS}")
        calendar = str(item.get("calendar") or item.get("session", {}).get("calendar") or "moex").lower()
        tz = str(item.get("timezone") or item.get("session", {}).get("timezone") or "Europe/Moscow")
        session = _parse_session(item, timezone=tz)
        adapter = str(item.get("adapter") or "paper").lower()
        if adapter not in REQUIRED_ADAPTERS:
            raise ValueError(f"asset.adapter: допустимо {REQUIRED_ADAPTERS}")
        assets.append(AssetConfig(
            symbol=str(item["symbol"]).upper(), market=market, venue=str(item.get("venue") or "").upper(),
            provider=str(item.get("provider") or (markets.get(market).provider if markets.get(market) else "")),
            adapter=adapter, currency=str(item.get("currency") or ""),
            timezone=tz, tick_size=_decimal(item.get("tick_size"), "tick_size"),
            lot_size=_decimal(item.get("lot_size"), "lot_size"), session=session,
            account_id=str(item.get("account_id") or f"{market}:{str(item['symbol']).upper()}"),
            name=str(item.get("name") or ""), news_terms=tuple(str(x) for x in (item.get("news_terms") or [])),
            reference_price=Decimal(str(item["reference_price"])) if item.get("reference_price") is not None else None,
        ))
    if len(assets) != 3:
        raise ValueError("universe.yaml: должно быть ровно 3 актива")
    if {a.market for a in assets} != set(REQUIRED_MARKETS):
        raise ValueError("universe.yaml: нужны crypto, ru и foreign")
    default_market = str(raw.get("default_market") or "ru").lower()
    if default_market not in REQUIRED_MARKETS:
        raise ValueError(f"default_market: допустимо {REQUIRED_MARKETS}")
    if len({a.symbol for a in assets}) != 3 or len({a.account_id for a in assets}) != 3:
        raise ValueError("universe.yaml: symbol и account_id должны быть уникальны")
    return Universe(tuple(assets), markets, default_market)


def universe_path(root: Optional[str | Path] = None) -> Path:
    return Path(root).resolve() / "configs" / "universe.yaml" if root else (
        Path(__import__("os").environ.get("FINVEX_ROOT", ".")).resolve() / "configs" / "universe.yaml")


_ACTIVE = None
_ACTIVE_PATH = None


def load_universe(root: Optional[str | Path] = None) -> Universe:
    path = universe_path(root)
    return parse_universe(yaml.safe_load(path.read_text(encoding="utf-8")) or {})


def active_universe(root: Optional[str | Path] = None) -> Optional[Universe]:
    """Optional process-wide universe used by guard calendars when config exists."""
    global _ACTIVE, _ACTIVE_PATH
    if _ACTIVE is not None and _ACTIVE_PATH is not None and _ACTIVE_PATH[0] == "<forced>":
        return _ACTIVE
    path = universe_path(root)
    try:
        stamp = path.stat().st_mtime_ns
    except OSError:
        return None
    if _ACTIVE is None or _ACTIVE_PATH != (str(path), stamp):
        try:
            _ACTIVE, _ACTIVE_PATH = load_universe(root), (str(path), stamp)
        except Exception:
            return None
    return _ACTIVE


def set_active_universe(universe: Optional[Universe]) -> None:
    """Test hook: pin or clear the process-wide universe."""
    global _ACTIVE, _ACTIVE_PATH
    _ACTIVE, _ACTIVE_PATH = universe, ("<forced>", id(universe)) if universe is not None else None
