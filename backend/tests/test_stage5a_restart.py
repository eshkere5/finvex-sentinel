"""P5-11: runtime restart on a file DB without double leases or lost state."""
from __future__ import annotations

import copy
from datetime import datetime, timedelta
from pathlib import Path

from finvex.core.models import MSK
from finvex.core.portfolio import BrokerSnapshot, ReservationRequest
from finvex.core.universe import load_universe, set_active_universe
from finvex.gateway import Gateway
from finvex.gateway.clock import DemoClock
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.prices import StaticPriceSource
from finvex.runtime import build_stage5_runtime

BACKEND = Path(__file__).resolve().parents[1]
T = datetime(2026, 12, 18, 18, 0, tzinfo=MSK)


def _rules(gw, **enabled):
    rules = copy.deepcopy(gw.rules)
    rules["cooldown"]["enabled"] = False
    rules["regime_block_buy"]["enabled"] = False
    for rule_id, value in enabled.items():
        rules[rule_id]["enabled"] = True
        rules[rule_id]["value"] = value
    gw.set_rules(rules)


def _runtime(gateway):
    runtime = build_stage5_runtime(
        gateway, root=BACKEND,
        cfg={"cash": 1_000_000, "autostop_interval_s": 3600,
             "reconcile_interval_s": 3600, "reservation_ttl_s": 300},
        adapter_overrides={"SBER": "real_fake"}, auto_fill=True,
    )
    gateway.runtime = runtime
    return runtime


def test_runtime_restart_keeps_reservations_unknown_latch_and_reacquires_leases(tmp_path):
    set_active_universe(load_universe(BACKEND))
    clock = DemoClock(T)
    first_gw = Gateway(tmp_path, StaticPriceSource(), PaperPortfolio(1_000_000, {}), clock=clock)
    first = _runtime(first_gw)
    second_gw = None
    second = None
    try:
        assert all(all(values.values()) for values in first.start().values())
        _rules(first_gw)
        agent, _ = first_gw.agents.create("restart", "enforce", "standard")

        # Обычная заявка с резервом и исполнением.
        btc = first_gw.propose(agent, {"client_id": "btc-normal", "symbol": "BTCUSDT", "side": "buy",
                                       "quantity": 0.002, "rationale": "restart normal", "confidence": 0.8})
        assert btc["decision"] == "allow" and btc["executed"] is True
        assert first.asset("BTCUSDT").broker.orders(first.asset("BTCUSDT").account_id)[0].status == "filled"

        # Потерянный ответ брокера: заявка остаётся unknown до сверки после рестарта.
        _rules(first_gw, approval_above_notional=1)
        sber = first_gw.propose(agent, {"client_id": "sber-unknown", "symbol": "SBER", "side": "buy",
                                        "quantity": 20, "rationale": "restart unknown", "confidence": 0.8})
        assert sber["decision"] == "needs_approval"
        first.asset("SBER").broker._unknown_keys.add("approval:" + sber["approval_id"])
        card = first_gw.approve_approval(sber["approval_id"], "оператор", "unknown")
        assert card["status"] == "unknown"
        unknown_order = first.asset("SBER").broker.orders(first.asset("SBER").account_id)[0]
        assert unknown_order.status == "unknown"

        # Зависший consumed-резерв без заявки: lifecycle должен найти его после рестарта.
        aapl = first.asset("AAPL")
        held = aapl.portfolio.reserve(ReservationRequest(
            reservation_id="rsv:hang", account_id=aapl.account_id, agent_id=agent.id,
            symbol="AAPL", side="buy", quantity=2.0, expires_at=clock() + timedelta(minutes=10),
            notional=500.0, task_id="task-hang",
        ))
        aapl.portfolio.consume("rsv:hang", "missing-order")
        assert held.status == "held"
        assert aapl.portfolio.get_reservation("rsv:hang").status == "consumed"

        # Автостоп и latch сохраняются в файловой БД.
        _rules(first_gw, auto_daily_loss_pct=5)
        first.evaluate_autostop()
        state = aapl.portfolio.snapshot(aapl.account_id)
        aapl.portfolio.reconcile_projection(BrokerSnapshot(
            account_id=aapl.account_id, positions={}, cash=940_000.0, equity=940_000.0,
            as_of=clock(), source="paper", version=state.version + 1, open_orders=(), stale=False))
        first.reconcile()
        triggered = next(x["report"] for x in first.evaluate_autostop()
                         if x["account_id"] == aapl.account_id)
        assert triggered["triggered"] is True and triggered["latched_after"] is True
        assert first_gw.rules["kill_switch"]["enabled"] is True

        # Второй экземпляр на той же БД не может забрать lease у первого.
        second_gw = Gateway(tmp_path, StaticPriceSource(), PaperPortfolio(1_000_000, {}), clock=clock)
        second = _runtime(second_gw)
        blocked = second.start()
        assert all(all(values.values()) is False for values in blocked.values())

        stopped = first.stop()
        assert all(all(values.values()) for values in stopped.values())
        for asset in first.assets:
            for service in (asset.auto_stop, asset.reconcile, asset.lifecycle):
                assert service._thread is None and service._lease.token is None

        # После остановки lease переприобретаются новым экземпляром.
        acquired = second.start()
        assert all(all(values.values()) for values in acquired.values())
        for asset in second.assets:
            assert asset.reconcile._lease.token is not None

        # Состояние БД на месте.
        assert second.asset("BTCUSDT").broker.orders(second.asset("BTCUSDT").account_id)[0].status == "filled"
        assert second.asset("SBER").broker.order_by_id(unknown_order.order_id).status == "unknown"
        assert second.asset("SBER").portfolio.get_reservation(sber["reservation_id"]).status == "consumed"
        assert second.asset("AAPL").portfolio.get_reservation("rsv:hang").status == "consumed"
        assert second.asset("AAPL").portfolio.get_reservation("rsv:hang").order_id == "missing-order"
        latch = second.asset("AAPL").auto_stop.latch_state()
        assert latch["latched"] is True and latch["reason"] == "auto_daily_loss"
        assert second_gw.rules["kill_switch"]["enabled"] is True

        # Ручное выключение kill_switch не снимает latch; следующий тик снова включает стоп.
        off = copy.deepcopy(second_gw.rules)
        off["kill_switch"]["enabled"] = False
        second_gw.set_rules(off, actor="оператор", reason="ручное снятие после рестарта")
        second.evaluate_autostop()
        assert second_gw.rules["kill_switch"]["enabled"] is True
        assert second.asset("AAPL").auto_stop.latch_state()["latched"] is True

        # unknown разрешается сверкой после рестарта.
        second.asset("SBER").broker.settle_unknown(unknown_order.order_id, "filled")
        second.reconcile()
        assert second_gw.approvals.get(sber["approval_id"])["status"] == "executed"
        assert second.asset("SBER").broker.order_by_id(unknown_order.order_id).status == "filled"

        # Зависший резерв обнаруживается и освобождается lifecycle.
        report = second.asset("AAPL").lifecycle.sweep()
        assert "rsv:hang" in {item.reservation_id for item in report.hanging}
        assert second.asset("AAPL").portfolio.get_reservation("rsv:hang").status == "released"

        # Журнал правил после рестарта остаётся валидной хэш-цепочкой.
        verify = second_gw.rule_audit_verify()
        assert verify["ok"] is True
        assert any(e.get("rule") == "autostop_latch_reset" for e in second_gw.rule_audit_log()) is False
    finally:
        if second is not None:
            second.stop()
        if second_gw is not None and second_gw.db is not None:
            second_gw.db.close()
        first.stop()
        if first_gw.db is not None:
            first_gw.db.close()
        set_active_universe(None)
