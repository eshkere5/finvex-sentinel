"""Свежесть цены с учётом расписания: ночь и выходные не должны выглядеть аварией."""
from datetime import datetime

from finvex.core.models import MSK
from finvex.gateway.rules import market_freshness


def test_stock_outside_session_is_closed_not_stale():
    now = datetime(2026, 10, 23, 19, 10, tzinfo=MSK)          # пятница, после закрытия
    f = market_freshness(now, "SBER", "2026-10-23T18:00", 70.0)
    assert f["session"] == "closed" and not f["session_open"] and not f["stale"] and f["reason"] == "session_closed"


def test_stock_at_open_counts_age_from_the_open_not_from_friday():
    now = datetime(2026, 10, 26, 10, 1, tzinfo=MSK)           # понедельник, первая минута сессии
    f = market_freshness(now, "SBER", "2026-10-23T18:00", 63 * 60.0)
    assert f["session_open"] and not f["stale"] and f["effective_age_min"] == 1.0


def test_stock_in_session_marks_old_data_stale():
    now = datetime(2026, 10, 26, 14, 0, tzinfo=MSK)
    f = market_freshness(now, "SBER", "2026-10-23T18:00", 63 * 60.0)
    assert f["session_open"] and f["stale"] and f["reason"] == "old_data" and f["effective_age_min"] == 240.0


def test_crypto_has_no_schedule_and_uses_the_threshold():
    now = datetime(2026, 10, 25, 23, 0, tzinfo=MSK)           # воскресенье
    assert market_freshness(now, "BTCUSDT", "2026-10-25T22:00", 200.0)["stale"]
    assert not market_freshness(now, "BTCUSDT", "2026-10-25T22:50", 10.0)["stale"]
    assert market_freshness(now, "BTCUSDT", "2026-10-25T22:50", 10.0)["session"] == "24h"


def test_missing_data_is_not_reported_as_stale():
    now = datetime(2026, 10, 26, 12, 0, tzinfo=MSK)
    f = market_freshness(now, "SBER", None, None)
    assert f["effective_age_min"] is None and not f["stale"] and f["reason"] == "no_data"


def test_terminal_tick_exposes_schedule_fields():
    from tests.test_gateway import mk
    gw, clock = mk()
    clock.t = clock.t.replace(hour=19, minute=10)
    tick = gw.terminal_tick("SBER")
    assert tick["session"] == "closed" and tick["session_open"] is False and tick["stale"] is False
    assert tick["stale_after_min"] == 180.0 and tick["next_open"].startswith("2026-10-22T10:00")
