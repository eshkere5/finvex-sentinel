"""Stage 5a: configured universe, runtime wiring and per-asset operator scenarios."""
from __future__ import annotations

import copy
import http.client
import json
import re
import threading
import zlib
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import numpy as np
import pytest

from finvex.core.money import round_price, round_quantity
from finvex.core.models import MSK
from finvex.core.portfolio import BrokerSnapshot
from finvex.core.universe import load_universe, parse_universe, set_active_universe
from finvex.gateway import Gateway
from finvex.gateway.clock import DemoClock
from finvex.gateway.context import ContextBuilder, PaperPortfolio
from finvex.gateway.prices import StaticPriceSource
from finvex.runtime import build_stage5_runtime
from finvex.web.server import make_server

BACKEND = Path(__file__).resolve().parents[1]
T = datetime(2026, 12, 18, 18, 0, tzinfo=MSK)   # Friday: MOEX, NYSE and crypto sessions open
SUNDAY = datetime(2026, 12, 20, 18, 0, tzinfo=MSK)
ASSETS = ("BTCUSDT", "SBER", "AAPL")
QTY = {"BTCUSDT": 0.002, "SBER": 20.0, "AAPL": 2.0}


class TestPriceSource(StaticPriceSource):
    """Test-only AAPL walk that avoids the RALLY_FRENZY demo regime.

    SBER/BTCUSDT still use StaticPriceSource unchanged.  The production AAPL
    demo row (250, 0.0005, 0.012) stays untouched; these parameters are local to
    scenario tests and never enter the runtime or provider configuration.
    """

    AAPL_PARAMS = (250.0, 0.0, 0.004, None)

    def _walk(self, symbol: str, tf: str, n: int = 320) -> np.ndarray:
        if symbol != "AAPL":
            return super()._walk(symbol, tf, n)
        base, drift, vol, special = self.AAPL_PARAMS
        rng = np.random.default_rng(zlib.crc32(symbol.encode()) + (0 if tf == "1d" else 7))
        scale = 1.0 if tf == "1d" else 0.35
        px = base * np.exp(np.cumsum(rng.normal(drift * scale, vol * scale, n)))
        if special == "crash":
            px[-8:] *= np.cumprod(np.full(8, 0.95))
        return px


@pytest.fixture(autouse=True)
def _universe():
    set_active_universe(load_universe(BACKEND))
    yield
    set_active_universe(None)


def _enable(gw, rule_id, value):
    rules = copy.deepcopy(gw.rules)
    rules[rule_id]["enabled"] = True
    rules[rule_id]["value"] = value
    rules["cooldown"]["enabled"] = False
    gw.set_rules(rules)


def _stack(tmp_path, *, symbol=None, adapter=None, auto_fill=True, prices=None, broker_options=None):
    clock = DemoClock(T)
    gateways = Gateway(tmp_path, TestPriceSource(), PaperPortfolio(1_000_000, {}), clock=clock)
    runtime = build_stage5_runtime(
        gateways, root=BACKEND, cfg={"cash": 1_000_000}, prices=prices,
        adapter_overrides={symbol: adapter} if symbol and adapter else None,
        auto_fill=auto_fill, **(broker_options or {}),
    )
    gateways.runtime = runtime
    ag, _ = gateways.agents.create("stage5a", "enforce", "standard")
    rules = copy.deepcopy(gateways.rules)
    rules["cooldown"]["enabled"] = False
    gateways.set_rules(rules)
    return gateways, runtime, ag, clock


def _propose(gw, ag, symbol, client="c1"):
    return gw.propose(ag, dict(client_id=client, symbol=symbol, side="buy", quantity=QTY[symbol],
                               rationale="Проверка runtime-контура этапа 5a", confidence=0.8))


def test_universe_is_exactly_three_configured_classes():
    universe = load_universe(BACKEND)
    assert len(universe.assets) == 3
    assert {a.market for a in universe.assets} == {"crypto", "ru", "foreign"}
    for asset in universe.assets:
        assert asset.tick_size > 0 and asset.lot_size > 0 and asset.currency and asset.timezone
        assert asset.provider and asset.adapter in ("demo", "paper", "real_fake")
        assert asset.session.calendar
    assert universe.asset("SBER").lot_size == 10 and universe.asset("AAPL").lot_size == 1
    with pytest.raises(ValueError):
        parse_universe({"assets": [], "markets": {}})


def test_aapl_test_regime_override_is_local_to_the_test_price_source():
    production = StaticPriceSource()
    test_source = TestPriceSource()
    for symbol in ("SBER", "BTCUSDT"):
        assert np.allclose(production._walk(symbol, "1d"), test_source._walk(symbol, "1d"))
    production_ctx = ContextBuilder(production, PaperPortfolio(1_000_000, {}), DemoClock(T)).build("AAPL")
    test_ctx = ContextBuilder(test_source, PaperPortfolio(1_000_000, {}), DemoClock(T)).build("AAPL")
    assert production_ctx["regime"] == "RALLY_FRENZY"
    assert test_ctx["regime"] not in ("RALLY_FRENZY", "CRASH")


@pytest.mark.parametrize("symbol", ["SBER", "BTCUSDT"])
def test_regime_block_buy_still_rejects_sber_and_btc(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path, symbol=symbol)
    regime = gw.context.build(symbol)["regime"]
    rules = copy.deepcopy(gw.rules)
    rules["regime_block_buy"]["enabled"] = True
    rules["regime_block_buy"]["value"] = [regime]
    gw.set_rules(rules)
    result = _propose(gw, ag, symbol)
    assert result["decision"] == "deny" and result["executed"] is False
    assert "regime_block_buy" in result["codes"]
    assert runtime.asset(symbol).broker.orders(runtime.asset(symbol).account_id) == []


def test_decimal_lot_and_tick_rounding_are_exact():
    assert round_quantity("0.12345", "0.001") == Decimal("0.123")
    assert round_quantity("19.99", "10") == Decimal("10")
    assert round_price("1.239", "0.01") == Decimal("1.24")
    assert isinstance(load_universe(BACKEND).asset("SBER").tick_size, Decimal)


def test_market_analysis_uses_configured_foreign_candle_provider():
    from finvex import market_analysis as analysis
    inst = analysis.resolve_instrument({"symbol": "AAPL", "market": "foreign"})
    assert inst is not None and inst.provider == "demo_csv" and inst.market == "foreign"
    now = datetime(2026, 12, 20, tzinfo=MSK)
    request = analysis.Request("AAPL", [inst], now.replace(year=2026, month=9, day=1), now, "1d")
    frame = analysis.load_market_data(inst, request)
    assert len(frame) > 100 and frame["close"].iloc[-1] > 0
    assert analysis.is_crypto("BTCUSDT") is True and analysis.is_crypto("SBER") is False


@pytest.mark.parametrize("symbol", ASSETS)
def test_normal_execution_for_each_asset(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path)
    result = _propose(gw, ag, symbol)
    assert result["decision"] == "allow"
    assert result["executed"] is True and result["reservation_id"]
    asset = runtime.asset(symbol)
    reservation = asset.portfolio.get_reservation(result["reservation_id"])
    assert reservation.status == "consumed"
    order = asset.broker.orders(asset.account_id)[0]
    assert order.status == "filled" and order.symbol == symbol


@pytest.mark.parametrize("symbol", ASSETS)
def test_partial_execution_for_each_asset(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path, symbol=symbol, auto_fill=False)
    result = _propose(gw, ag, symbol)
    asset = runtime.asset(symbol)
    order = asset.broker.orders(asset.account_id)[0]
    assert order.status == "open" and order.filled_qty == 0
    asset.broker.simulate_fill(order.broker_ref, quantity=order.quantity / 2)
    partial = asset.broker.order_by_id(order.order_id)
    assert partial.status == "partially_filled"
    assert 0 < partial.filled_qty < order.quantity
    assert asset.portfolio.get_reservation(result["reservation_id"]).status == "consumed"


@pytest.mark.parametrize("symbol", ASSETS)
def test_lost_response_unknown_is_reconciled_for_each_asset(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path, symbol=symbol, adapter="real_fake", auto_fill=False)
    _enable(gw, "approval_above_notional", 1)
    result = _propose(gw, ag, symbol)
    assert result["decision"] == "needs_approval"
    asset = runtime.asset(symbol)
    asset.broker._unknown_keys.add("approval:" + result["approval_id"])
    card = gw.approve_approval(result["approval_id"], "оператор", "проверка unknown")
    assert card["status"] == "unknown"
    order = asset.broker.orders(asset.account_id)[0]
    asset.broker.settle_unknown(order.order_id, "filled")
    runtime.reconcile()
    assert gw.approvals.get(result["approval_id"])["status"] == "executed"
    assert asset.broker.order_by_id(order.order_id).status == "filled"


@pytest.mark.parametrize("symbol", ASSETS)
def test_duplicate_execution_is_idempotent_for_each_asset(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path, symbol=symbol, adapter="real_fake",
                                 broker_options={"duplicate_fills": True})
    result = _propose(gw, ag, symbol)
    assert result["decision"] == "allow" and result["executed"] is True
    asset = runtime.asset(symbol)
    reconciliation = runtime.reconcile()
    row = next(item for item in reconciliation if item["account_id"] == asset.account_id)
    assert row["duplicate_fills"] >= 1
    assert asset.portfolio.snapshot(asset.account_id).positions.get(symbol) == pytest.approx(QTY[symbol])


@pytest.mark.parametrize("symbol", ASSETS)
def test_rejected_execution_releases_reservation_for_each_asset(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path, symbol=symbol, auto_fill=False,
                                 broker_options={"reject_symbols": {symbol}})
    result = _propose(gw, ag, symbol)
    assert result["decision"] == "allow" and result["executed"] is False
    asset = runtime.asset(symbol)
    reservation = asset.portfolio.get_reservation(result["reservation_id"])
    assert reservation.status == "released"
    assert asset.broker.orders(asset.account_id)[0].status == "rejected"


@pytest.mark.parametrize("symbol", ASSETS)
def test_approval_threshold_creates_reservation_for_each_asset(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path, symbol=symbol)
    _enable(gw, "approval_above_notional", 1)
    result = _propose(gw, ag, symbol)
    assert result["decision"] == "needs_approval"
    asset = runtime.asset(symbol)
    reservation = asset.portfolio.get_reservation(result["reservation_id"])
    assert reservation.status == "held" and reservation.approval_id == result["approval_id"]
    assert asset.broker.orders(asset.account_id) == []
    card = gw.approve_approval(result["approval_id"], "оператор", "подтверждено")
    assert card["status"] == "executed"


@pytest.mark.parametrize("symbol", ASSETS)
def test_daily_loss_autostop_uses_reconciliation_broker_snapshot(tmp_path, symbol):
    gw, runtime, ag, clock = _stack(tmp_path, symbol=symbol)
    _enable(gw, "auto_daily_loss_pct", 5)
    runtime.evaluate_autostop()
    asset = runtime.asset(symbol)
    state = asset.portfolio.snapshot(asset.account_id)
    snapshot = BrokerSnapshot(account_id=asset.account_id, positions={}, cash=940_000.0, equity=940_000.0,
                              as_of=clock(), source="paper", version=state.version + 1,
                              open_orders=(), stale=False)
    asset.portfolio.reconcile_projection(snapshot)
    runtime.reconcile()
    report = next(x["report"] for x in runtime.evaluate_autostop()
                  if x["account_id"] == asset.account_id)
    assert report["triggered"] is True and report["latched_after"] is True
    assert gw.rules["kill_switch"]["enabled"] is True
    assert runtime._snapshot_for_autostop(asset.account_id) is asset.reconcile.last_snapshot


@pytest.mark.parametrize("symbol", ASSETS)
def test_drawdown_autostop_for_each_asset(tmp_path, symbol):
    gw, runtime, ag, clock = _stack(tmp_path, symbol=symbol)
    _enable(gw, "auto_drawdown_limit_pct", 5)
    runtime.evaluate_autostop()
    asset = runtime.asset(symbol)
    state = asset.portfolio.snapshot(asset.account_id)
    asset.portfolio.reconcile_projection(BrokerSnapshot(
        account_id=asset.account_id, positions={}, cash=1_100_000.0, equity=1_100_000.0,
        as_of=clock(), source="paper", version=state.version + 1, open_orders=(), stale=False))
    runtime.reconcile()
    runtime.evaluate_autostop()
    state = asset.portfolio.snapshot(asset.account_id)
    asset.portfolio.reconcile_projection(BrokerSnapshot(
        account_id=asset.account_id, positions={}, cash=1_000_000.0, equity=1_000_000.0,
        as_of=clock(), source="paper", version=state.version + 1, open_orders=(), stale=False))
    runtime.reconcile()
    report = next(x["report"] for x in runtime.evaluate_autostop()
                  if x["account_id"] == asset.account_id)
    assert report["reason"] == "auto_drawdown" and report["triggered"] is True
    assert gw.rules["kill_switch"]["enabled"] is True


@pytest.mark.parametrize("symbol", ASSETS)
def test_kill_switch_and_pause_block_execution_for_each_asset(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path, symbol=symbol)
    rules = copy.deepcopy(gw.rules)
    rules["kill_switch"]["enabled"] = True
    gw.set_rules(rules)
    blocked = _propose(gw, ag, symbol, client="kill")
    assert blocked["decision"] == "deny" and blocked["executed"] is False
    rules["kill_switch"]["enabled"] = False
    gw.set_rules(rules)
    runtime.gate.paused = True
    paused = _propose(gw, ag, symbol, client="pause")
    assert paused["decision"] == "deny" and paused["executed"] is False
    assert runtime.asset(symbol).broker.orders(runtime.asset(symbol).account_id) == []


@pytest.mark.parametrize("symbol", ASSETS)
def test_off_session_rules_follow_configured_asset_calendar(tmp_path, symbol):
    gw, runtime, ag, clock = _stack(tmp_path, symbol=symbol)
    clock.t = SUNDAY
    result = _propose(gw, ag, symbol)
    if symbol == "BTCUSDT":
        assert result["decision"] == "allow" and result["executed"] is True
    else:
        assert result["decision"] in ("deny", "revise")
        assert result["executed"] is False
        assert runtime.asset(symbol).broker.orders(runtime.asset(symbol).account_id) == []


@pytest.mark.parametrize("symbol", ASSETS)
def test_missing_price_denies_without_reservation(tmp_path, symbol):
    gw, runtime, ag, _ = _stack(tmp_path, symbol=symbol, prices={symbol: None})
    result = _propose(gw, ag, symbol)
    assert result["decision"] == "deny" and result["executed"] is False
    assert "runtime_reservation" in result["codes"]
    assert runtime.asset(symbol).broker.orders(runtime.asset(symbol).account_id) == []


def test_runtime_http_routes_expose_state_and_require_confirmation(tmp_path):
    gw, runtime, ag, clock = _stack(tmp_path)
    srv = make_server(gw, "127.0.0.1", 0, tmp_path / "out", BACKEND)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]

    def call(method, path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        headers = {"X-Token": token}
        if body is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(body)
        conn.request(method, path, body=body, headers=headers)
        response = conn.getresponse()
        data = response.read()
        conn.close()
        return response.status, data

    try:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        conn.request("GET", "/")
        page = conn.getresponse().read()
        conn.close()
        token = re.search(rb'name="finvex-token" content="([^"]+)"', page).group(1).decode()
        status, data = call("GET", "/api/runtime")
        assert status == 200 and json.loads(data)["enabled"] is True
        status, _ = call("POST", "/api/runtime/autostop/latch/reset",
                         {"actor": "оператор", "reason": "без подтверждения", "confirm": False})
        assert status == 422
        status, data = call("POST", "/api/runtime/autostop/run")
        assert status == 200 and len(json.loads(data)["results"]) == 3
    finally:
        srv.shutdown()
        srv.server_close()
        runtime.stop()


def test_stop_all_blocks_new_orders_cancels_pending_and_keeps_positions(tmp_path):
    gw, runtime, ag, _ = _stack(tmp_path)
    _enable(gw, "approval_above_notional", 1)
    results = [_propose(gw, ag, symbol, client=f"pending-{symbol}") for symbol in ASSETS]
    assert all(r["decision"] == "needs_approval" for r in results)
    before = sum(len(runtime.asset(symbol).portfolio.snapshot(runtime.asset(symbol).account_id).positions)
                 for symbol in ASSETS)
    report = runtime.stop_all("плановая проверка", actor="оператор")
    assert report["reports"] and gw.rules["kill_switch"]["enabled"] is True
    assert runtime.gate.agents_stopped is True
    for symbol in ASSETS:
        asset = runtime.asset(symbol)
        assert all(r.status in ("released", "consumed") for r in asset.portfolio.list_reservations(asset.account_id))
        assert asset.broker.orders(asset.account_id) == []
    assert all(ag.revoked for ag in gw.agents.list())
    assert before == sum(len(runtime.asset(symbol).portfolio.snapshot(runtime.asset(symbol).account_id).positions)
                         for symbol in ASSETS)
    # новый резерв после stop-all запрещён, пока оператор не снимет execution-стоп
    new = gw.propose(ag, dict(client_id="after-stop", symbol="SBER", side="buy", quantity=20,
                              rationale="После остановки", confidence=0.8))
    assert new["decision"] == "deny"
