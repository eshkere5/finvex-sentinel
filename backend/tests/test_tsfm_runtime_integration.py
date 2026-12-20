"""Необязательная интеграция с реальной моделью Kronos.

Тест не скачивает веса: без подготовленного внешнего кэша и зависимостей он
пропускается. CI не должен получать доступ к Hugging Face.
"""
from __future__ import annotations

import importlib.util
import os
from datetime import datetime

import numpy as np
import pandas as pd
import pytest

from finvex.analysis.kronos.service import KronosService, load_config
from finvex.core.models import MSK


def _frame():
    end = pd.Timestamp(datetime.now(MSK).replace(tzinfo=None)).floor("h") - pd.Timedelta(hours=1)
    close = 100 + np.linspace(0, 3, 64) + np.sin(np.arange(64) / 4)
    return pd.DataFrame({"timestamps": pd.date_range(end=end, periods=64, freq="h"),
                         "open": close, "high": close + 1, "low": close - 1,
                         "close": close, "volume": np.full(64, 1000.0)})


def test_real_kronos_forecast_when_weights_are_prepared():
    if importlib.util.find_spec("torch") is None:
        pytest.skip("torch/tsfm dependencies not installed")
    if not os.environ.get("FINVEX_TSFM_CACHE"):
        pytest.skip("FINVEX_TSFM_CACHE is not set")
    cfg = load_config()
    cache = cfg.get("cache_dir")
    if not cache:
        pytest.skip("TSFM cache_dir is not configured")
    svc = KronosService(cfg)
    if svc.load() is None:
        pytest.skip(f"TSFM weights are not prepared: {svc.status().get('error')}")
    result = svc.forecast(_frame(), "TSFM_SMOKE", "1h", 1)
    assert result["status"] == "ok"
    assert result["model_version"]
    assert result["generated_at"]
    assert "stale" in result and result["window"] <= 512
    assert result["horizon"] == 24
    assert result["samples"] == 1
    assert len(result["forecast_q10"]) == len(result["forecast_q90"]) == result["horizon"]
