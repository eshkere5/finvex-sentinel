"""Публичные свечи и пакетный каталог активов (read-only, без API-ключей): MOEX ISS + Bybit/CCXT."""
from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any

import pandas as pd

_CACHE: dict[tuple[str, str, str], tuple[float, pd.DataFrame, str]] = {}
_LIST_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_TTL = 45.0
_LIST_TTL = 180.0

MOEX_INTERVAL = {"1d": 10, "1w": 60, "1m": 60, "3m": 24, "1y": 24}
BYBIT_INTERVAL = {"1d": "15", "1w": "60", "1m": "240", "3m": "D", "1y": "D"}
CCXT_TF = {"1d": "15m", "1w": "1h", "1m": "4h", "3m": "1d", "1y": "1d"}
DAYS_BACK = {"1d": 2, "1w": 8, "1m": 32, "3m": 95, "1y": 370}

FALLBACK_ASSETS: list[dict[str, Any]] = [
    {"symbol": "SBER", "name": "Сбербанк", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "SBERP", "name": "Сбербанк (прив.)", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "GAZP", "name": "Газпром", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "LKOH", "name": "ЛУКОЙЛ", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "YDEX", "name": "Яндекс", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "T", "name": "Т-Технологии", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "ROSN", "name": "Роснефть", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "NVTK", "name": "НОВАТЭК", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "GMKN", "name": "Норникель", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "PLZL", "name": "Полюс", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "CHMF", "name": "Северсталь", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "NLMK", "name": "НЛМК", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "TATN", "name": "Татнефть", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "SNGS", "name": "Сургутнефтегаз", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "MTSS", "name": "МТС", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "VTBR", "name": "ВТБ", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "MOEX", "name": "Московская Биржа", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "MGNT", "name": "Магнит", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "OZON", "name": "Ozon", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "AFLT", "name": "Аэрофлот", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "ALRS", "name": "АЛРОСА", "exchange": "moex", "currency": "RUB", "kind": "Акция"},
    {"symbol": "IMOEX", "name": "Индекс МосБиржи", "exchange": "moex", "currency": "RUB", "kind": "Индекс"},
    {"symbol": "BTCUSDT", "name": "Bitcoin / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "ETHUSDT", "name": "Ethereum / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "SOLUSDT", "name": "Solana / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "BNBUSDT", "name": "BNB / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "XRPUSDT", "name": "XRP / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "TONUSDT", "name": "Toncoin / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "DOGEUSDT", "name": "Dogecoin / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "ADAUSDT", "name": "Cardano / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "AVAXUSDT", "name": "Avalanche / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "LINKUSDT", "name": "Chainlink / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "DOTUSDT", "name": "Polkadot / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "TRXUSDT", "name": "TRON / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "LTCUSDT", "name": "Litecoin / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "UNIUSDT", "name": "Uniswap / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "ATOMUSDT", "name": "Cosmos / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "NEARUSDT", "name": "NEAR / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "APTUSDT", "name": "Aptos / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "ARBUSDT", "name": "Arbitrum / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "OPUSDT", "name": "Optimism / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
    {"symbol": "SUIUSDT", "name": "Sui / USDT", "exchange": "bybit", "currency": "USDT", "kind": "Крипто"},
]


def _get_json(url: str, timeout: float = 4.0) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "Finvex/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def _trend_from_change(chg: float | None) -> str | None:
    if chg is None:
        return None
    if chg >= 1.5:
        return "BULL_TREND"
    if chg <= -1.5:
        return "BEAR_TREND"
    return "RANGE_BOUND"


def list_public_assets(exchange: str = "") -> list[dict[str, Any]]:
    ex = (exchange or "").lower().strip()
    now = time.monotonic()
    hit = _LIST_CACHE.get(ex)
    if hit and now - hit[0] < _LIST_TTL:
        return hit[1]

    out: list[dict[str, Any]] = []
    if ex in ("", "moex", "tinvest"):
        try:
            url = (
                "https://iss.moex.com/iss/engines/stock/markets/shares/boards/TQBR/securities.json"
                "?iss.meta=off&securities.columns=SECID,SHORTNAME&marketdata.columns=SECID,LAST,LASTTOPREVPRICE"
            )
            data = _get_json(url, timeout=4.0)
            sec_rows = (data.get("securities") or {}).get("data") or []
            md_rows = (data.get("marketdata") or {}).get("data") or []
            md_map = {str(r[0]): (r[1], r[2]) for r in md_rows if len(r) >= 3}
            for secid, name in sec_rows[:120]:
                sid = str(secid)
                px, chg = md_map.get(sid, (None, None))
                px_f = float(px) if px is not None else None
                chg_f = float(chg) if chg is not None else None
                out.append({
                    "symbol": sid, "name": str(name or sid), "exchange": "moex",
                    "currency": "RUB", "kind": "Акция",
                    "price": px_f, "change_1d_pct": chg_f, "regime": _trend_from_change(chg_f),
                })
        except Exception:
            out.extend([dict(a) for a in FALLBACK_ASSETS if a["exchange"] == "moex"])

    if ex in ("", "bybit"):
        try:
            url = "https://api.bybit.com/v5/market/tickers?category=spot"
            data = _get_json(url, timeout=4.0)
            rows = ((data.get("result") or {}).get("list")) or []
            usdt = [r for r in rows if str(r.get("symbol", "")).endswith("USDT")]
            usdt.sort(key=lambda r: float(r.get("turnover24h") or 0), reverse=True)
            for r in usdt[:150]:
                sym = str(r.get("symbol", ""))
                px_f = float(r["lastPrice"]) if r.get("lastPrice") else None
                chg_f = round(float(r["price24hPcnt"]) * 100.0, 2) if r.get("price24hPcnt") else None
                out.append({
                    "symbol": sym, "name": f"{sym[:-4]} / USDT", "exchange": "bybit",
                    "currency": "USDT", "kind": "Крипто",
                    "price": px_f, "change_1d_pct": chg_f, "regime": _trend_from_change(chg_f),
                })
        except Exception:
            out.extend([dict(a) for a in FALLBACK_ASSETS if a["exchange"] == "bybit"])

    if not out:
        out = [dict(a) for a in FALLBACK_ASSETS if not ex or a["exchange"] == ex]
    _LIST_CACHE[ex] = (now, out)
    return out


def _fetch_moex(symbol: str, rng: str) -> pd.DataFrame:
    interval = MOEX_INTERVAL.get(rng, 60)
    since = (datetime.now(timezone.utc) - timedelta(days=DAYS_BACK.get(rng, 8))).strftime("%Y-%m-%d")
    is_idx = symbol.upper() in ("IMOEX", "RTSI", "MOEXBC")
    market = "index" if is_idx else "shares"
    board = "SNDX" if is_idx else "TQBR"
    url = (
        f"https://iss.moex.com/iss/engines/stock/markets/{market}/boards/{board}"
        f"/securities/{urllib.parse.quote(symbol.upper())}/candles.json"
        f"?interval={interval}&from={since}&iss.meta=off"
    )
    data = _get_json(url)
    block = data.get("candles") or {}
    cols, rows = block.get("columns") or [], block.get("data") or []
    if not rows:
        raise ValueError(f"MOEX ISS: нет свечей по {symbol}")
    df = pd.DataFrame(rows, columns=cols)
    df["ts"] = pd.to_datetime(df["begin"])
    return df.set_index("ts")[["open", "high", "low", "close", "volume"]].astype(float).tail(120)


def _fetch_crypto(symbol: str, rng: str) -> tuple[pd.DataFrame, str]:
    sym = symbol.upper().replace("/", "")
    try:
        import ccxt  # type: ignore
        ex = ccxt.bybit({"enableRateLimit": True})
        pair = sym[:-4] + "/USDT" if sym.endswith("USDT") else sym
        ohlcv = ex.fetch_ohlcv(pair, timeframe=CCXT_TF.get(rng, "1h"), limit=96)
        if ohlcv:
            df = pd.DataFrame(ohlcv, columns=["ts", "open", "high", "low", "close", "volume"])
            df["ts"] = pd.to_datetime(df["ts"], unit="ms", utc=True).dt.tz_localize(None)
            return df.set_index("ts").astype(float), "ccxt"
    except Exception:
        pass

    iv = BYBIT_INTERVAL.get(rng, "60")
    url = f"https://api.bybit.com/v5/market/kline?category=spot&symbol={urllib.parse.quote(sym)}&interval={iv}&limit=96"
    data = _get_json(url)
    rows = ((data.get("result") or {}).get("list")) or []
    if not rows:
        raise ValueError(f"Bybit public: нет свечей по {sym}")
    rows = list(reversed(rows))
    parsed = [[int(r[0]), float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5])] for r in rows]
    df = pd.DataFrame(parsed, columns=["ts", "open", "high", "low", "close", "volume"])
    df["ts"] = pd.to_datetime(df["ts"], unit="ms", utc=True).dt.tz_localize(None)
    return df.set_index("ts"), "bybit_public"


def fetch_public_candles(symbol: str, rng: str = "1w", exchange: str = "") -> tuple[pd.DataFrame, str]:
    sym = symbol.upper().strip()
    ex = (exchange or "").lower().strip()
    if not ex:
        ex = "bybit" if sym.endswith("USDT") else "moex"
    key = (sym, rng, ex)
    now = time.monotonic()
    hit = _CACHE.get(key)
    if hit and now - hit[0] < _TTL:
        return hit[1], hit[2]
    if ex in ("moex", "tinvest"):
        df, src = _fetch_moex(sym, rng), "moex_iss"
    else:
        df, src = _fetch_crypto(sym, rng)
    _CACHE[key] = (now, df, src)
    return df, src
