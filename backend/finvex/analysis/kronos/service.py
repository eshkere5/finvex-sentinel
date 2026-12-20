"""Serialized, lazy TSFM inference. No broker calls and no implicit weight downloads."""
from __future__ import annotations
import copy
import hashlib
import importlib.util
import json
import os
import threading
import time
from collections import OrderedDict
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
import yaml

from finvex.core.models import MSK
from .adapter import KronosAdapter, KronosState

DEFAULTS = dict(enabled=True, model_name="NeoQuasar/Kronos-base",
                tokenizer_name="NeoQuasar/Kronos-Tokenizer-base", device="cpu", max_context=512,
                prediction_length=10, timeframe_horizons={"1d": 10}, sample_count=3,
                temperature=1.0, top_p=0.9, local_files_only=True, allow_mock=False,
                cache_ttl_seconds=900, cache_max_entries=128)
TF_SECONDS = {"15m": 900, "1h": 3600, "4h": 14400, "1d": 86400}


def config_path(root=None):
    return Path(root or os.environ.get("FINVEX_ROOT", ".")).resolve() / "configs" / "kronos.yaml"


def load_config(path=None):
    path = Path(path) if path else config_path()
    raw = yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else {}
    if raw is not None and not isinstance(raw, dict):
        raise ValueError("kronos.yaml must contain a mapping")
    cfg = {**DEFAULTS, **(raw or {})}
    if not cfg.get("cache_dir"):
        cache_dir = os.environ.get("FINVEX_TSFM_CACHE") or os.environ.get("FINVEX_KRONOS_CACHE")
        if cache_dir:
            cfg["cache_dir"] = str(Path(cache_dir).expanduser())
    lock_path = path.with_name("kronos.lock.json")
    if lock_path.exists():
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
        for role in ("model", "tokenizer"):
            entry = lock.get(role) or {}
            if entry.get("repo_id") == cfg.get(role + "_name"):
                cfg.setdefault(role + "_revision", entry.get("revision"))
    for name in ("model_path", "tokenizer_path", "cache_dir"):
        if cfg.get(name) and not Path(cfg[name]).is_absolute():
            cfg[name] = str((path.resolve().parent.parent / cfg[name]).resolve())
    return cfg


def model_version(cfg: dict) -> str:
    """Версия модели для кэша/отчётов: имя плюс ревизия из lock-файла."""
    name = str(cfg.get("model_name") or cfg.get("model_path") or "unknown")
    revision = str(cfg.get("model_revision") or "unknown")
    return f"{name}@{revision}"


def missing_dependencies() -> list[str]:
    out = []
    for name in ("torch", "einops", "huggingface_hub", "safetensors", "tqdm"):
        try:
            spec = importlib.util.find_spec(name)
        except (ImportError, ValueError):
            spec = None
        if spec is None:
            out.append(name)
    return out


def horizon_for(cfg: dict, tf: str) -> int:
    """Горизонт по таймфрейму; 1d ограничен 5–20 барами (ревью #11)."""
    mapping = cfg.get("timeframe_horizons") or {}
    raw = mapping.get(tf, cfg.get("prediction_length", 10)) if isinstance(mapping, dict) else None
    try:
        horizon = int(raw)
    except (TypeError, ValueError):
        raise ValueError("horizon must be an integer")
    if horizon < 1 or horizon > 512:
        raise ValueError("prediction_length must be 1..512")
    if tf == "1d" and not 5 <= horizon <= 20:
        raise ValueError("1d horizon must be 5..20 bars")
    return horizon


class KronosService:
    def __init__(self, cfg=None, adapter_factory=KronosAdapter):
        self.cfg = {**DEFAULTS, **(cfg or {})}
        self._factory, self._adapter = adapter_factory, None
        self._lock = threading.RLock()
        self._cache = OrderedDict()
        self._retry_at = 0.0
        self._state = "not_loaded" if self.cfg.get("enabled") else "disabled"
        self._error = None

    def enabled(self):
        return bool(self.cfg.get("enabled", True))

    def status(self):
        missing = missing_dependencies()
        return {"enabled": self.enabled(), "state": self._state, "error": self._error,
                "available": bool(self.enabled() and not missing),
                "missing_dependencies": missing,
                "model": self.cfg.get("model_name"),
                "model_version": model_version(self.cfg),
                "device": getattr(self._adapter, "device", None) or self.cfg.get("device"),
                "source": "bundled", "local_files_only": self.cfg.get("local_files_only", True),
                "cache_dir": self.cfg.get("cache_dir"),
                "cache_ttl_seconds": self.cfg.get("cache_ttl_seconds"),
                "cache_max_entries": self.cfg.get("cache_max_entries"),
                "prediction_length": self.cfg.get("prediction_length"),
                "timeframe_horizons": self.cfg.get("timeframe_horizons") or {},
                "lookback_limit": min(512, int(self.cfg.get("max_context", 512) or 512)),
                "cached_forecasts": len(self._cache)}

    def _is_stale(self, result: dict, now: datetime) -> bool:
        try:
            until = datetime.fromisoformat(str(result.get("valid_until") or ""))
        except (TypeError, ValueError):
            return True
        if until.tzinfo is None:
            until = until.replace(tzinfo=MSK)
        return now >= until

    def load(self):
        with self._lock:
            if not self.enabled():
                self._state = "disabled"
                return None
            if self._adapter is None and time.monotonic() >= self._retry_at:
                self._state = "loading"
                try:
                    ad = self._factory(self.cfg)
                    if getattr(ad, "is_mock", True):
                        raise RuntimeError(getattr(ad, "load_error", None) or "real model unavailable")
                    self._adapter, self._state, self._error = ad, "ready", None
                except Exception as exc:
                    self._state, self._error = "unavailable", f"{type(exc).__name__}: {exc}"
                    self._retry_at = time.monotonic() + 30
            return self._adapter

    def forecast(self, full, symbol, tf, samples=None):
        if not self.enabled():
            return {"status": "disabled", "error": "TSFM disabled"}
        try:
            if tf not in TF_SECONDS:
                raise ValueError("Unsupported TSFM timeframe")
            horizon = horizon_for(self.cfg, tf)
            samples = int(self.cfg.get("sample_count", 3) if samples is None else samples)
            if not 1 <= samples <= 64:
                raise ValueError("sample_count must be 1..64")
            lookback_limit = min(512, int(self.cfg.get("max_context", 512) or 512))
            if lookback_limit < 2:
                raise ValueError("max_context must be at least 2")
            cols = ["timestamps", "open", "high", "low", "close", "volume"]
            if "amount" in full.columns:
                cols.append("amount")
            ctx = full[cols].copy()
            ctx["timestamps"] = pd.to_datetime(ctx["timestamps"])
            if ctx["timestamps"].dt.tz is not None:
                ctx["timestamps"] = ctx["timestamps"].dt.tz_convert(MSK).dt.tz_localize(None)
            generated = datetime.now(MSK)
            now = pd.Timestamp(generated.replace(tzinfo=None))
            step = pd.Timedelta(seconds=TF_SECONDS[tf])
            ctx = ctx.loc[ctx["timestamps"] + step <= now].sort_values("timestamps").tail(
                lookback_limit).reset_index(drop=True)
            if len(ctx) < 2:
                raise ValueError("At least two closed candles required")
            if ctx["timestamps"].duplicated().any() or ctx["timestamps"].isna().any():
                raise ValueError("Duplicate or invalid timestamps")
            values = ctx[[c for c in cols if c != "timestamps"]].to_numpy(dtype=float)
            if not np.isfinite(values).all():
                raise ValueError("Nonfinite input values")
            digest = hashlib.sha256(pd.util.hash_pandas_object(ctx, index=False).values.tobytes()).hexdigest()
            window = len(ctx)
            version = model_version(self.cfg)
            key = (str(symbol).upper(), tf, window, version, samples, digest, horizon)
            with self._lock:
                cached = self._cache.get(key)
                if cached and time.monotonic() - cached[0] < float(self.cfg["cache_ttl_seconds"]):
                    result = copy.deepcopy(cached[1])
                    result["cached"] = True
                    result["stale"] = self._is_stale(result, generated)
                    return result
                ad = self.load()
                if ad is None:
                    return {"status": "unavailable", "error": self._error or "TSFM disabled",
                            "model_version": version, "window": window, "stale": True}
                started = time.monotonic()
                future = pd.date_range(start=ctx["timestamps"].iloc[-1] + step, periods=horizon, freq=step)
                st = ad.encode_prices(ctx, symbol, prediction_length=horizon, sample_count=samples,
                                      future_timestamps=future)
                forecasts = {k: np.asarray(getattr(st, "forecast_" + k), dtype=float) for k in ("open", "high", "low", "close")}
                q10 = getattr(st, "forecast_q10", None)
                q90 = getattr(st, "forecast_q90", None)
                q10 = np.asarray(q10, dtype=float) if q10 is not None else None
                q90 = np.asarray(q90, dtype=float) if q90 is not None else None
                if any(len(v) != horizon or not np.isfinite(v).all() or (v <= 0).any() for v in forecasts.values()):
                    raise ValueError("Invalid forecast shape or values")
                if q10 is not None and (len(q10) != horizon or not np.isfinite(q10).all() or (q10 <= 0).any()):
                    raise ValueError("Invalid q10 sample spread")
                if q90 is not None and (len(q90) != horizon or not np.isfinite(q90).all() or (q90 <= 0).any()):
                    raise ValueError("Invalid q90 sample spread")
                adjusted = int((forecasts["high"] < np.maximum(forecasts["open"], forecasts["close"])).sum()
                               + (forecasts["low"] > np.minimum(forecasts["open"], forecasts["close"])).sum())
                forecasts["high"] = np.maximum(forecasts["high"], np.maximum(forecasts["open"], forecasts["close"]))
                forecasts["low"] = np.minimum(forecasts["low"], np.minimum(forecasts["open"], forecasts["close"]))
                if (forecasts["high"] < forecasts["low"]).any():
                    raise ValueError("Forecast violates OHLC bounds")
                normalized = KronosState(
                    symbol, forecasts["open"], forecasts["high"], forecasts["low"], forecasts["close"],
                    forecast_q10=q10, forecast_q90=q90, samples=samples)
                last = float(ctx["close"].iloc[-1])
                change, voln = float(forecasts["close"][-1] / last - 1), float(normalized.volatility_norm)
                if not np.isfinite([change, voln, normalized.confidence, normalized.expected_return]).all() or voln < 0:
                    raise ValueError("Invalid forecast metrics")
                end = ctx["timestamps"].iloc[-1]
                result = {"status": "ok", "horizon": horizon, "last": last, "target": float(forecasts["close"][-1]),
                          "change": change, "expected_return": float(normalized.expected_return),
                          "confidence": float(normalized.confidence),
                          "direction": int(normalized.direction), "volatility_norm": voln,
                          "samples": samples,
                          "seconds": round(time.monotonic() - started, 3), "cached": False,
                          "generated_at": generated.isoformat(),
                          "model_version": version, "window": window,
                          "stale": False, "ohlc_adjusted": adjusted,
                          "score": float(0.7 * np.tanh(change / (2 * max(voln, 1e-4)))),
                          "as_of": end.replace(tzinfo=MSK).isoformat(),
                          "valid_until": (end + 2 * step).replace(tzinfo=MSK).isoformat(),
                          "timeframe": tf, "model": self.cfg.get("model_name"),
                          "calendar": "regular_step_not_exchange_calendar",
                          "note": "confidence is channel tightness, not probability; "
                                  "TSFM is an advisory reference, not a trading signal"}
                result["stale"] = self._is_stale(result, generated)
                result.update({"forecast_" + k: v.tolist() for k, v in forecasts.items()})
                if q10 is not None and q90 is not None:
                    result.update({"forecast_q10": q10.tolist(), "forecast_q90": q90.tolist(),
                                   "quantiles": {"close": {"q10": q10.tolist(),
                                                           "q50": forecasts["close"].tolist(),
                                                           "q90": q90.tolist()}}})
                self._cache[key] = (time.monotonic(), copy.deepcopy(result))
                self._cache.move_to_end(key)
                while len(self._cache) > max(1, int(self.cfg["cache_max_entries"])):
                    self._cache.popitem(last=False)
                self._state, self._error = "ready", None
                return result
        except Exception as exc:
            self._error = f"{type(exc).__name__}: {exc}"
            return {"status": "error", "error": self._error}


_SERVICES = {}
_SERVICES_LOCK = threading.Lock()


def get_service(root=None):
    path = config_path(root)
    cfg = load_config(path)
    key = (str(path), json.dumps(cfg, sort_keys=True, default=str))
    with _SERVICES_LOCK:
        if key not in _SERVICES:
            _SERVICES[key] = KronosService(cfg)
            while len(_SERVICES) > 4:
                del _SERVICES[next(iter(_SERVICES))]
        return _SERVICES[key]
