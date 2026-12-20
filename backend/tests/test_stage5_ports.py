"""Этап 5, шаг 1: контрактные тесты demo/paper портов портфеля и брокера."""
from __future__ import annotations

import math
import multiprocessing as mp
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from finvex.core.portfolio import (
    BrokerError,
    BrokerOrder,
    BrokerSnapshot,
    PortfolioLimits,
    ReservationConflict,
    ReservationRejected,
    ReservationRequest,
)
from finvex.core.ports import BrokerPort, PortfolioPort
from finvex.execution.broker_demo import DemoBrokerAdapter
from finvex.execution.broker_paper import PaperBrokerAdapter
from finvex.execution.portfolio_demo import DemoPortfolioAdapter
from finvex.execution.portfolio_paper import PaperPortfolioAdapter
from finvex.storage.db import Database

NOW = datetime(2026, 10, 21, 9, 0, tzinfo=timezone.utc)


def clock():
    return NOW


def make_demo():
    portfolio = DemoPortfolioAdapter(account_id="acc", cash=1000.0,
                                     limits=PortfolioLimits(max_notional=1000.0),
                                     prices={"SBER": 100.0}, clock=clock)
    broker = DemoBrokerAdapter(account_id="acc", portfolio=portfolio, clock=clock)
    return portfolio, broker


def make_paper(tmp_path):
    db = Database(tmp_path / "stage5.db")
    portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=1000.0,
                                      limits=PortfolioLimits(max_notional=1000.0),
                                      prices={"SBER": 100.0}, clock=clock)
    broker = PaperBrokerAdapter(db, account_id="acc", portfolio=portfolio, clock=clock)
    return db, portfolio, broker


def make_portfolio(source, tmp_path, prices):
    if source == "demo":
        return DemoPortfolioAdapter(account_id="acc", cash=1000.0,
                                    limits=PortfolioLimits(max_notional=1000.0),
                                    prices=prices, clock=clock), None
    db = Database(tmp_path / "portfolio.db")
    portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=1000.0,
                                      limits=PortfolioLimits(max_notional=1000.0),
                                      prices=prices, clock=clock)
    return portfolio, db.close


def reservation(reservation_id: str, quantity: float = 1.0, notional: float | None = 100.0) -> ReservationRequest:
    return ReservationRequest(reservation_id=reservation_id, account_id="acc", agent_id="agent-1",
                              symbol="SBER", side="buy", quantity=quantity, notional=notional,
                              expires_at=NOW + timedelta(minutes=5), approval_id="apr-1")


def _paper_reserve_worker(db_path: str, reservation_id: str, start, queue) -> None:
    start.wait(10)
    db = Database(Path(db_path))
    portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=1000.0,
                                      limits=PortfolioLimits(max_notional=1000.0),
                                      prices={"SBER": 100.0}, clock=clock)
    try:
        portfolio.reserve(reservation(reservation_id, quantity=6.0, notional=None))
        queue.put((reservation_id, "held"))
    except ReservationRejected:
        queue.put((reservation_id, "rejected"))
    finally:
        db.close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_reserve_uses_port_price_and_rejects_zero_or_understated_notional(source, tmp_path):
    portfolio, close = make_portfolio(source, tmp_path, {"SBER": 100.0})
    try:
        for reservation_id, amount in (("r-zero", 0.0), ("r-low", 99.0)):
            with pytest.raises(ReservationRejected) as exc:
                portfolio.reserve(reservation(reservation_id, quantity=1.0, notional=amount))
            assert exc.value.code == "understated_notional"

        omitted = portfolio.reserve(reservation("r-omitted", quantity=1.0, notional=None))
        assert omitted.notional == 100.0
        overstated = portfolio.reserve(reservation("r-overstated", quantity=1.0, notional=150.0))
        assert overstated.notional == 100.0
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_missing_price_fails_closed_without_inf(source, tmp_path):
    portfolio, close = make_portfolio(source, tmp_path, {})
    try:
        for side in ("buy", "sell"):
            available = portfolio.availability("acc", "agent-1", "SBER", side)
            assert available.available_quantity == 0.0
            assert available.available_notional == 0.0
            assert math.isfinite(available.available_quantity)
            assert math.isfinite(available.available_notional)
        with pytest.raises(ReservationRejected) as exc:
            portfolio.reserve(reservation("r-no-price", quantity=1.0, notional=None))
        assert exc.value.code == "no_price"
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_p5_1_contract_snapshot_orders_reserve_consume_release(source, tmp_path):
    if source == "demo":
        portfolio, broker = make_demo()
        close = None
    else:
        db, portfolio, broker = make_paper(tmp_path)
        close = db.close
    try:
        assert isinstance(portfolio, PortfolioPort)
        assert isinstance(broker, BrokerPort)

        state = portfolio.snapshot("acc")
        assert state.source == source
        assert state.version >= 1
        assert state.cash == 1000.0
        assert state.as_of.utcoffset() == timedelta(0)
        assert state.positions == {}

        available = portfolio.availability("acc", "agent-1", "SBER", "buy")
        assert available.available_notional == 1000.0
        assert available.available_quantity == 10.0
        assert available.as_of.utcoffset() == timedelta(0)

        first = reservation("res-1")
        held = portfolio.reserve(first)
        assert held.status == "held"
        assert held.expires_at.utcoffset() == timedelta(0)
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 900.0
        # Повтор того же reservation_id не создаёт второй резерв.
        assert portfolio.reserve(first).reservation_id == "res-1"
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 900.0
        with pytest.raises(ReservationConflict):
            portfolio.reserve(replace(first, quantity=2.0, notional=200.0))

        consumed = portfolio.consume("res-1", "order-1")
        assert consumed.status == "consumed" and consumed.order_id == "order-1"
        assert portfolio.consume("res-1", "order-1").status == "consumed"
        released = portfolio.release("res-1", "done")
        assert released.status == "released"
        assert portfolio.release("res-1", "done").status == "released"

        portfolio.reserve(reservation("res-order", quantity=1.0, notional=None))
        order = BrokerOrder(order_id="order-1", account_id="acc", symbol="SBER", side="buy",
                            quantity=1.0, idempotency_key="idem-1", reference_price=100.0,
                            reservation_id="res-order")
        ack = broker.submit(order)
        assert ack.status == "ack" and ack.broker_ref
        assert portfolio.get_reservation("res-order").status == "consumed"
        replay = broker.submit(order)
        assert replay.broker_ref == ack.broker_ref and replay.idempotency_key == "idem-1"
        assert [x.broker_ref for x in broker.open_orders("acc")] == [ack.broker_ref]
        assert broker.order_status(ack.broker_ref).status == "open"
        assert broker.positions("acc").source == source
        assert broker.cancel(ack.broker_ref).status == "cancelled"
        assert broker.cancel(ack.broker_ref).status == "cancelled"
        assert broker.open_orders("acc") == []

        with pytest.raises(BrokerError) as exc:
            broker.submit(replace(order, quantity=2.0))
        assert exc.value.kind == "conflict"
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_availability_counts_open_orders(source, tmp_path):
    if source == "demo":
        portfolio, broker = make_demo()
        close = None
    else:
        db, portfolio, broker = make_paper(tmp_path)
        close = db.close
    try:
        portfolio.attach_broker(broker)
        before = portfolio.availability("acc", "agent-1", "SBER", "buy")
        assert before.available_notional == 1000.0
        portfolio.reserve(reservation("open-res", quantity=1.0, notional=None))
        order = BrokerOrder(order_id="open-order", account_id="acc", symbol="SBER", side="buy",
                            quantity=1.0, idempotency_key="open-idem", reference_price=100.0,
                            reservation_id="open-res")
        ref = broker.submit(order).broker_ref
        during = portfolio.availability("acc", "agent-1", "SBER", "buy")
        assert during.available_notional == 900.0
        broker.cancel(ref)
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 1000.0
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_submit_requires_held_reservation_and_consumes_on_submit(source, tmp_path):
    if source == "demo":
        portfolio, broker = make_demo()
        close = None
    else:
        db, portfolio, broker = make_paper(tmp_path)
        close = db.close
    try:
        bare = BrokerOrder(order_id="no-res", account_id="acc", symbol="SBER", side="buy",
                           quantity=1.0, idempotency_key="no-res", reference_price=100.0)
        with pytest.raises(BrokerError) as exc:
            broker.submit(bare)
        assert exc.value.kind == "rejected"

        portfolio.reserve(reservation("res-good", quantity=1.0, notional=None))
        for order_id, key, changes in (
            ("wrong-symbol", "wrong-symbol", {"symbol": "GAZP"}),
            ("wrong-side", "wrong-side", {"side": "sell"}),
            ("too-large", "too-large", {"quantity": 2.0}),
        ):
            with pytest.raises(BrokerError) as rejected:
                broker.submit(replace(bare, order_id=order_id, idempotency_key=key,
                                      reservation_id="res-good", **changes))
            assert rejected.value.kind == "rejected"
        assert portfolio.get_reservation("res-good").status == "held"

        good = replace(bare, order_id="good-order", idempotency_key="good",
                       reservation_id="res-good")
        assert broker.submit(good).status == "ack"
        assert portfolio.get_reservation("res-good").status == "consumed"
        with pytest.raises(BrokerError) as reused:
            broker.submit(replace(good, order_id="second-order", idempotency_key="second"))
        assert reused.value.kind == "rejected"
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_fill_keeps_limit_occupied_until_reconciliation(source, tmp_path):
    if source == "demo":
        portfolio, broker = make_demo()
        close = None
    else:
        db, portfolio, broker = make_paper(tmp_path)
        close = db.close
    try:
        portfolio.attach_broker(broker)
        portfolio.reserve(reservation("fill-res", quantity=1.0, notional=None))
        order = BrokerOrder(order_id="fill-order", account_id="acc", symbol="SBER", side="buy",
                            quantity=1.0, idempotency_key="fill-idem", reference_price=100.0,
                            reservation_id="fill-res")
        ref = broker.submit(order).broker_ref
        assert broker.simulate_fill(ref).status == "filled"
        assert broker.open_orders("acc") == []
        state = portfolio.snapshot("acc")
        assert state.positions == {"SBER": 1.0}
        assert state.cash == 900.0
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 900.0
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_p5_2_two_agents_compete_for_one_limit(source, tmp_path):
    if source == "demo":
        portfolio = DemoPortfolioAdapter(account_id="acc", cash=1000.0,
                                         limits=PortfolioLimits(max_notional=1000.0),
                                         prices={"SBER": 100.0}, clock=clock)
        close = None
    else:
        db, portfolio, _ = make_paper(tmp_path)
        close = db.close
    try:
        def attempt(reservation_id: str):
            try:
                return portfolio.reserve(reservation(reservation_id, quantity=6.0, notional=600.0))
            except ReservationRejected:
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(attempt, ["res-a", "res-b"]))
        winners = [r for r in results if r is not None]
        assert len(winners) == 1
        winner = winners[0]
        portfolio.release(winner.reservation_id, "after race")
        loser_id = "res-b" if winner.reservation_id == "res-a" else "res-a"
        assert portfolio.reserve(reservation(loser_id, quantity=6.0, notional=600.0)).status == "held"
    finally:
        if close:
            close()


def test_paper_reserve_two_processes_share_one_limit(tmp_path):
    db_path = tmp_path / "mp.db"
    db = Database(db_path)
    PaperPortfolioAdapter(db, account_id="acc", cash=1000.0,
                          limits=PortfolioLimits(max_notional=1000.0),
                          prices={"SBER": 100.0}, clock=clock)
    db.close()

    ctx = mp.get_context("spawn")
    start = ctx.Event()
    queue = ctx.Queue()
    processes = [
        ctx.Process(target=_paper_reserve_worker,
                    args=(str(db_path), reservation_id, start, queue))
        for reservation_id in ("mp-a", "mp-b")
    ]
    for process in processes:
        process.start()
    start.set()
    for process in processes:
        process.join(timeout=30)
        assert process.exitcode == 0, process.exitcode
    results = [queue.get(timeout=5) for _ in processes]
    queue.close()
    assert sorted(status for _, status in results) == ["held", "rejected"]

    db = Database(db_path)
    try:
        portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=0.0,
                                          limits=PortfolioLimits(max_notional=1000.0),
                                          prices={"SBER": 100.0}, clock=clock)
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 400.0
    finally:
        db.close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_unknown_submit_is_not_retried(source, tmp_path):
    if source == "demo":
        portfolio = DemoPortfolioAdapter(account_id="acc", cash=1000.0,
                                         limits=PortfolioLimits(max_notional=1000.0),
                                         prices={"SBER": 100.0}, clock=clock)
        broker = DemoBrokerAdapter(account_id="acc", portfolio=portfolio, clock=clock,
                                   unknown_idempotency_keys={"unknown-1"})
        close = None
    else:
        db = Database(tmp_path / "unknown.db")
        portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=1000.0,
                                          limits=PortfolioLimits(max_notional=1000.0),
                                          prices={"SBER": 100.0}, clock=clock)
        broker = PaperBrokerAdapter(db, account_id="acc", portfolio=portfolio, clock=clock,
                                    unknown_idempotency_keys={"unknown-1"})
        close = db.close
    try:
        portfolio.attach_broker(broker)
        portfolio.reserve(reservation("unknown-res", quantity=1.0, notional=None))
        order = BrokerOrder(order_id="ord-unknown", account_id="acc", symbol="SBER", side="buy",
                            quantity=1.0, idempotency_key="unknown-1", reference_price=100.0,
                            reservation_id="unknown-res")
        ack = broker.submit(order)
        assert ack.status == "unknown"
        assert portfolio.get_reservation("unknown-res").status == "consumed"
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 900.0
        with pytest.raises(BrokerError) as exc:
            broker.submit(order)
        assert exc.value.kind == "unknown"
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 900.0
    finally:
        if close:
            close()


def test_paper_adapters_restart_from_repositories(tmp_path):
    db = Database(tmp_path / "restart.db")
    try:
        portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=1000.0,
                                          limits=PortfolioLimits(max_notional=1000.0),
                                          prices={"SBER": 100.0}, clock=clock)
        broker = PaperBrokerAdapter(db, account_id="acc", portfolio=portfolio, clock=clock)
        portfolio.reserve(reservation("res-restart"))
        portfolio.reserve(reservation("res-order"))
        order = BrokerOrder(order_id="ord-restart", account_id="acc", symbol="SBER", side="buy",
                            quantity=1.0, idempotency_key="idem-restart", reference_price=100.0,
                            reservation_id="res-order")
        ref = broker.submit(order).broker_ref
    finally:
        db.close()

    db2 = Database(tmp_path / "restart.db")
    try:
        portfolio2 = PaperPortfolioAdapter(db2, account_id="acc", cash=0.0,
                                           limits=PortfolioLimits(max_notional=1000.0),
                                           prices={"SBER": 100.0}, clock=clock)
        broker2 = PaperBrokerAdapter(db2, account_id="acc", portfolio=portfolio2, clock=clock)
        portfolio2.attach_broker(broker2)
        assert portfolio2.snapshot("acc").cash == 1000.0
        assert portfolio2.availability("acc", "agent-1", "SBER", "buy").available_notional == 800.0
        assert portfolio2.get_reservation("res-order").status == "consumed"
        assert portfolio2.get_reservation("res-restart").status == "held"
        assert portfolio2.consume("res-restart", "order-restart").status == "consumed"
        assert [o.broker_ref for o in broker2.open_orders("acc")] == [ref]
    finally:
        db2.close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_reconcile_projection_records_and_applies_snapshot(source, tmp_path):
    if source == "demo":
        portfolio = DemoPortfolioAdapter(account_id="acc", cash=1000.0,
                                         positions={"SBER": 1.0}, clock=clock)
        close = None
    else:
        db, portfolio, _ = make_paper(tmp_path)
        close = db.close
    try:
        snapshot = BrokerSnapshot(account_id="acc", positions={"SBER": 2.0}, cash=900.0,
                                  equity=1100.0, as_of=NOW, source="broker", version=1)
        result = portfolio.reconcile_projection(snapshot)
        assert result.version >= 2
        assert result.updated_positions == {"SBER": 2.0}
        assert result.cash == 900.0
        assert any(f.kind == "position_mismatch" for f in result.discrepancies)
        assert portfolio.snapshot("acc").positions == {"SBER": 2.0}
    finally:
        if close:
            close()
