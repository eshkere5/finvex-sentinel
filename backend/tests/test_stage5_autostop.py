"""Этап 5, шаг 4: автостоп по дневному убытку и просадке."""
from __future__ import annotations

import copy
from datetime import datetime, timedelta, timezone

import pytest

from finvex.core.models import MSK
from finvex.core.portfolio import (
    BrokerSnapshot,
    PortfolioLimits,
    PortfolioState,
    ReservationGate,
    StaleSnapshotError,
)
from finvex.execution.broker_demo import DemoBrokerAdapter
from finvex.execution.portfolio_demo import DemoPortfolioAdapter
from finvex.gateway.autostop import AutoStopService, trading_session_start
from finvex.gateway.clock import DemoClock
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.gateway import Gateway
from finvex.gateway.prices import StaticPriceSource

T = datetime(2026, 10, 21, 10, 0, tzinfo=MSK)


def _gateway(tmp_path):
    clock = DemoClock(datetime(2026, 10, 21, 10, 0, tzinfo=MSK))
    gw = Gateway(tmp_path, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}),
                 clock=clock)
    return gw, clock


def _portfolio(clock, cash=1000.0):
    return DemoPortfolioAdapter(account_id="acc", cash=cash,
                                limits=PortfolioLimits(max_notional=100_000.0),
                                prices={"SBER": 100.0}, clock=clock)


def _set_cash(portfolio, clock, cash, version):
    portfolio.restore_state(PortfolioState(
        account_id="acc", positions={}, cash=cash, equity=cash, as_of=clock(),
        source="demo", version=version, stale=False))


def _rules(gw, *, daily=None, drawdown=None, kill=False):
    rules = copy.deepcopy(gw.rules)
    for rule_id, value in (("auto_daily_loss_pct", daily),
                           ("auto_drawdown_limit_pct", drawdown)):
        spec = dict(rules[rule_id])
        spec["enabled"] = value is not None
        if value is not None:
            spec["value"] = value
        rules[rule_id] = spec
    rules["kill_switch"] = {**rules["kill_switch"], "enabled": kill}
    gw.set_rules(rules)


def _service(gw, clock, portfolio, broker=None):
    if broker is not None:
        return AutoStopService(gw, snapshot_provider=broker.snapshot, account_id="acc",
                               db=gw.db, clock=clock)
    return AutoStopService(gw, portfolio, account_id="acc", db=gw.db, clock=clock)


@pytest.mark.parametrize("two_sources", ["portfolio", "broker"])
def test_daily_loss_triggers_kill_switch_with_system_actor(tmp_path, two_sources):
    gw, clock = _gateway(tmp_path)
    _rules(gw, daily=5)
    portfolio = _portfolio(clock)
    broker = DemoBrokerAdapter(account_id="acc", portfolio=portfolio, clock=clock)
    service = _service(gw, clock, portfolio, broker if two_sources == "broker" else None)
    first = service.evaluate()
    assert first.day_start_equity == 1000.0
    cash = 940.0
    _set_cash(portfolio, clock, cash, 2)
    clock.t = T + timedelta(minutes=5)
    report = service.evaluate()
    assert report.daily_pnl_pct == pytest.approx(-6.0)
    assert report.triggered is True and report.reason == "auto_daily_loss"
    assert gw.rules["kill_switch"]["enabled"] is True
    entry = next(e for e in reversed(gw.rule_audit_log()) if e.get("rule") == "kill_switch")
    assert entry["actor"] == "система"
    assert entry["reason"] == "auto_daily_loss"
    assert entry["fingerprint"].startswith("system:auto_daily_loss_pct:")
    assert entry["metrics"]["daily_pnl_pct"] == pytest.approx(-6.0)
    assert gw.rule_audit_verify()["ok"] is True


def test_drawdown_uses_session_peak_and_rule_threshold(tmp_path):
    gw, clock = _gateway(tmp_path)
    _rules(gw, drawdown=8)
    portfolio = _portfolio(clock)
    service = _service(gw, clock, portfolio)
    service.evaluate()
    _set_cash(portfolio, clock, 1100.0, 2)
    clock.t = T + timedelta(minutes=1)
    peak_report = service.evaluate()
    assert peak_report.peak_equity == 1100.0
    _set_cash(portfolio, clock, 990.0, 3)
    clock.t = T + timedelta(minutes=2)
    report = service.evaluate()
    assert report.drawdown_pct == pytest.approx(10.0)
    assert report.reason == "auto_drawdown"
    assert gw.rules["kill_switch"]["enabled"] is True


def test_external_cash_flows_are_excluded_from_pnl(tmp_path):
    gw, clock = _gateway(tmp_path)
    _rules(gw, daily=5)
    portfolio = _portfolio(clock)
    service = _service(gw, clock, portfolio)
    service.evaluate()
    service.record_external_flow(-200.0, ts=T + timedelta(minutes=1), reason="withdraw")
    _set_cash(portfolio, clock, 800.0, 2)
    clock.t = T + timedelta(minutes=5)
    report = service.evaluate()
    assert report.net_external_flows == pytest.approx(-200.0)
    assert report.adjusted_equity == pytest.approx(1000.0)
    assert report.daily_pnl_pct == pytest.approx(0.0)
    assert report.triggered is False
    assert gw.rules["kill_switch"]["enabled"] is False


def test_threshold_is_read_from_rule_not_code(tmp_path):
    gw, clock = _gateway(tmp_path)
    _rules(gw, daily=10)
    portfolio = _portfolio(clock)
    service = _service(gw, clock, portfolio)
    service.evaluate()
    _set_cash(portfolio, clock, 940.0, 2)
    clock.t = T + timedelta(minutes=5)
    report = service.evaluate()
    assert report.daily_pnl_pct == pytest.approx(-6.0)
    assert report.triggered is False
    assert gw.rules["kill_switch"]["enabled"] is False


def test_kill_switch_is_not_rearmed_when_already_on_but_is_logged_again_after_manual_off(tmp_path):
    gw, clock = _gateway(tmp_path)
    _rules(gw, daily=5)
    portfolio = _portfolio(clock)
    service = _service(gw, clock, portfolio)
    service.evaluate()
    _set_cash(portfolio, clock, 940.0, 2)
    clock.t = T + timedelta(minutes=5)
    service.evaluate()
    count = len(gw.rule_audit_log())
    service.evaluate()
    assert len(gw.rule_audit_log()) == count
    off = copy.deepcopy(gw.rules)
    off["kill_switch"]["enabled"] = False
    gw.set_rules(off, actor="оператор", reason="ручное снятие")
    assert gw.rules["kill_switch"]["enabled"] is False
    service.evaluate()
    assert gw.rules["kill_switch"]["enabled"] is True
    assert len(gw.rule_audit_log()) > count


def test_auto_stop_closes_shared_execution_gate(tmp_path):
    gw, clock = _gateway(tmp_path)
    _rules(gw, daily=5)
    portfolio = _portfolio(clock)
    gate = ReservationGate()
    service = AutoStopService(gw, portfolio, account_id="acc", db=gw.db, clock=clock, gate=gate)
    service.evaluate()
    _set_cash(portfolio, clock, 940.0, 2)
    clock.t = T + timedelta(minutes=5)
    service.evaluate()
    assert gate.kill_switch is True


def test_autostop_latch_requires_explicit_operator_acknowledgement(tmp_path):
    gw, clock = _gateway(tmp_path)
    _rules(gw, daily=5)
    portfolio = _portfolio(clock)
    service = _service(gw, clock, portfolio)
    service.evaluate()
    _set_cash(portfolio, clock, 940.0, 2)
    clock.t = T + timedelta(minutes=5)
    report = service.evaluate()
    assert report.triggered is True and report.latched_before is False and report.latched_after is True
    state = service.latch_state()
    assert state["latched"] is True and state["reason"] == "auto_daily_loss"
    assert state["actor"] == "система"

    # Оператор снял kill_switch вручную, но latch не подтверждён: следующий тик снова его включает.
    off = copy.deepcopy(gw.rules)
    off["kill_switch"]["enabled"] = False
    gw.set_rules(off, actor="оператор", reason="ручное снятие")
    _set_cash(portfolio, clock, 1000.0, 3)
    clock.t = T + timedelta(minutes=10)
    rearmed = service.evaluate()
    assert rearmed.triggered is False
    assert gw.rules["kill_switch"]["enabled"] is True
    assert service.latch_state()["latched"] is True

    with pytest.raises(ValueError):
        service.reset_latch(actor="оператор", reason="разбор", confirm=False)
    assert service.latch_state()["latched"] is True
    done = service.reset_latch(actor="оператор", reason="причина разобрана", confirm=True)
    assert done["latched"] is False and service.latch_state()["latched"] is False
    entry = next(e for e in reversed(gw.rule_audit_log()) if e.get("rule") == "autostop_latch_reset")
    assert entry["actor"] == "оператор" and "причина разобрана" in entry["reason"]
    assert gw.rule_audit_verify()["ok"] is True

    off = copy.deepcopy(gw.rules)
    off["kill_switch"]["enabled"] = False
    gw.set_rules(off, actor="оператор", reason="после подтверждения")
    clock.t = T + timedelta(minutes=15)
    assert service.evaluate().triggered is False
    assert gw.rules["kill_switch"]["enabled"] is False


def test_stale_snapshot_blocks_auto_stop(tmp_path):
    gw, clock = _gateway(tmp_path)
    _rules(gw, daily=5)
    portfolio = _portfolio(clock)
    service = AutoStopService(gw, snapshot_provider=lambda account: BrokerSnapshot(
        account_id="acc", positions={}, cash=1000.0, equity=1000.0, as_of=T,
        source="test", version=1, open_orders=(), stale=False), account_id="acc",
        db=gw.db, clock=clock, snapshot_max_age_s=60)
    clock.t = T + timedelta(seconds=61)
    with pytest.raises(StaleSnapshotError):
        service.evaluate()
    assert gw.rules["kill_switch"]["enabled"] is False


def test_trading_session_calendar_is_msk_weekdays():
    key, start = trading_session_start(datetime(2026, 10, 19, 9, 59, tzinfo=MSK))
    assert key == "2026-10-16"
    assert start == datetime(2026, 10, 16, 10, 0, tzinfo=MSK)
    key24, start24 = trading_session_start(datetime(2026, 10, 21, 0, 30, tzinfo=MSK), "24h")
    assert key24 == "2026-10-21"
    assert start24 == datetime(2026, 10, 20, 21, 0, tzinfo=timezone.utc)
