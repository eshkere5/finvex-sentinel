"""Этап 5, шаг 2: жизненный цикл резервов, журнал, TTL и зависшие резервы."""
from __future__ import annotations

import multiprocessing as mp
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from finvex.core.portfolio import (
    BrokerError,
    BrokerOrder,
    PortfolioLimits,
    Reservation,
    ReservationGate,
    ReservationRejected,
)
from finvex.execution.broker_demo import DemoBrokerAdapter
from finvex.execution.broker_paper import PaperBrokerAdapter
from finvex.execution.portfolio_demo import DemoPortfolioAdapter
from finvex.execution.portfolio_paper import PaperPortfolioAdapter
from finvex.execution.reservation_lifecycle import (
    ReservationLifecycle,
    format_lifecycle_report,
)
from finvex.execution.stage5_common import reservation_row
from finvex.storage.db import Database
from finvex.utils.errors import DataIntegrityError
from tests.test_stage5_ports import reservation

NOW = datetime(2026, 10, 21, 9, 0, tzinfo=timezone.utc)


def _fixed_clock():
    return NOW


class FakeClock:
    def __init__(self, now: datetime = NOW):
        self.now = now

    def __call__(self):
        return self.now


def make_stack(source, tmp_path, *, gate=None, clock_=_fixed_clock, **broker_kwargs):
    db = None
    if source == "demo":
        portfolio = DemoPortfolioAdapter(account_id="acc", cash=100_000.0,
                                         limits=PortfolioLimits(max_notional=100_000.0),
                                         prices={"SBER": 100.0}, clock=clock_, gate=gate)
        broker = DemoBrokerAdapter(account_id="acc", portfolio=portfolio, clock=clock_,
                                   **broker_kwargs)
        close = None
    else:
        db = Database(tmp_path / f"life-{uuid.uuid4().hex}.db")
        portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=100_000.0,
                                          limits=PortfolioLimits(max_notional=100_000.0),
                                          prices={"SBER": 100.0}, clock=clock_, gate=gate)
        broker = PaperBrokerAdapter(db, account_id="acc", portfolio=portfolio, clock=clock_,
                                    **broker_kwargs)
        close = db.close
    portfolio.attach_broker(broker)
    return portfolio, broker, close


def _order(order_id: str, *, idem: str, symbol: str = "SBER", reservation_id: str) -> BrokerOrder:
    return BrokerOrder(order_id=order_id, account_id="acc", symbol=symbol, side="buy",
                       quantity=1.0, idempotency_key=idem, reference_price=100.0,
                       reservation_id=reservation_id)


def _corrupt_held(portfolio, reservation_id: str) -> Reservation:
    item = Reservation(
        reservation_id=reservation_id, account_id="acc", agent_id="agent-1", symbol="SBER",
        side="buy", quantity=1.0, notional=100.0, status="held", expires_at=NOW + timedelta(hours=1),
        approval_id=None, task_id=None, order_id=None, reason="", created_at=NOW, updated_at=NOW,
    )
    if isinstance(portfolio._reservations, dict):
        portfolio._reservations[reservation_id] = item
    else:
        portfolio._reservations.insert_if_absent(reservation_row(item))
    return item


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_rejected_submit_releases_reservation(source, tmp_path):
    portfolio, broker, close = make_stack(source, tmp_path, reject_symbols={"SBER"})
    try:
        portfolio.reserve(reservation("rej-res", notional=None))
        ack = broker.submit(_order("rej-order", idem="rej-idem", reservation_id="rej-res"))
        assert ack.status == "rejected"
        assert portfolio.get_reservation("rej-res").status == "released"
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 100_000.0
        journal = portfolio.journal_entries()
        assert journal[-1].to_status == "released"
        assert journal[-1].actor == "broker"
        assert portfolio.verify_journal().ok
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_transient_submit_returns_reservation(source, tmp_path):
    portfolio, broker, close = make_stack(source, tmp_path, transient_idempotency_keys={"tr-idem"})
    try:
        portfolio.reserve(reservation("tr-res", notional=None))
        with pytest.raises(BrokerError) as exc:
            broker.submit(_order("tr-order", idem="tr-idem", reservation_id="tr-res"))
        assert exc.value.kind == "transient"
        assert portfolio.get_reservation("tr-res").status in ("held", "released")
        assert broker.open_orders("acc") == []
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_fill_rolls_back_order_and_portfolio_on_failure(source, tmp_path, monkeypatch):
    portfolio, broker, close = make_stack(source, tmp_path)
    try:
        portfolio.reserve(reservation("fill-res", notional=None))
        ref = broker.submit(_order("fill-order", idem="fill-idem", reservation_id="fill-res")).broker_ref
        before = portfolio.snapshot("acc")

        if source == "demo":
            def boom(*args, **kwargs):
                raise RuntimeError("fill fail")
            monkeypatch.setattr(portfolio, "apply_fill", boom)
        else:
            def boom(*args, **kwargs):
                raise RuntimeError("fill fail")
            monkeypatch.setattr(portfolio._portfolio, "save_snapshot", boom)

        with pytest.raises(RuntimeError):
            broker.simulate_fill(ref)
        order = broker.order_by_id("fill-order")
        assert order.status == "open" and order.filled_qty == 0.0
        after = portfolio.snapshot("acc")
        assert after.positions == before.positions
        assert after.cash == before.cash
        assert after.version == before.version
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_journal_chain_records_transitions(source, tmp_path):
    portfolio, broker, close = make_stack(source, tmp_path)
    try:
        assert portfolio.journal_entries() == []
        portfolio.reserve(reservation("j-res", notional=None), actor="unit-reserve")
        portfolio.consume("j-res", "j-order", actor="unit-broker", reason="submit test")
        assert len(portfolio.journal_entries()) == 2
        portfolio.consume("j-res", "j-order", actor="idempotent")
        assert len(portfolio.journal_entries()) == 2
        portfolio.release("j-res", "done", actor="unit-release")
        entries = portfolio.journal_entries()
        assert [(e.from_status, e.to_status) for e in entries] == [
            ("none", "held"), ("held", "consumed"), ("consumed", "released")]
        assert [e.actor for e in entries] == ["unit-reserve", "unit-broker", "unit-release"]
        assert entries[-1].reason == "done"
        assert portfolio.verify_journal().ok
        count = len(entries)
        portfolio.release("j-res", "again", actor="idempotent")
        assert len(portfolio.journal_entries()) == count
    finally:
        if close:
            close()


def test_paper_journal_is_append_only_and_detects_tampering(tmp_path):
    portfolio, _, close = make_stack("paper", tmp_path)
    try:
        portfolio.reserve(reservation("tamper-res", notional=None))
        portfolio.consume("tamper-res", "tamper-order")
        assert portfolio.verify_journal().ok
        db = portfolio.db
        with pytest.raises(DataIntegrityError):
            db.execute("UPDATE reservation_journal SET reason='bad' WHERE seq=1")
        with pytest.raises(DataIntegrityError):
            db.execute("DELETE FROM reservation_journal WHERE seq=1")
        db.execute("DROP TRIGGER reservation_journal_no_update")
        db.execute("UPDATE reservation_journal SET reason='tampered' WHERE seq=1")
        result = portfolio.verify_journal()
        assert not result.ok
        assert any("hash" in message for message in result.errors)
        db.execute("DROP TRIGGER reservation_journal_no_delete")
        db.execute("DELETE FROM reservation_journal WHERE seq=1")
        assert not portfolio.verify_journal().ok
    finally:
        close()


def test_journal_append_failure_rolls_back_cas_transition(tmp_path, monkeypatch):
    portfolio, _, close = make_stack("paper", tmp_path)
    try:
        portfolio.reserve(reservation("cas-res", notional=None))
        before = len(portfolio.journal_entries())

        def boom(*args, **kwargs):
            raise RuntimeError("journal write failed")

        monkeypatch.setattr(portfolio._journal, "append", boom)
        with pytest.raises(RuntimeError):
            portfolio.consume("cas-res", "cas-order")
        assert portfolio.get_reservation("cas-res").status == "held"
        assert len(portfolio.journal_entries()) == before
        assert portfolio.verify_journal().ok
    finally:
        close()


def test_journal_is_serialized_across_threads(tmp_path):
    portfolio, _, close = make_stack("paper", tmp_path)
    try:
        def job(index: int):
            rid = f"thread-{index}"
            portfolio.reserve(reservation(rid, notional=None))
            portfolio.release(rid, "thread done", actor="thread")

        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(job, range(8)))
        entries = portfolio.journal_entries()
        assert len(entries) == 16
        assert [e.seq for e in entries] == list(range(1, 17))
        assert portfolio.verify_journal().ok
    finally:
        close()


def _process_journal_worker(db_path: str, prefix: str, start) -> None:
    start.wait(10)
    db = Database(Path(db_path))
    portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=100_000.0,
                                      limits=PortfolioLimits(max_notional=100_000.0),
                                      prices={"SBER": 100.0}, clock=_fixed_clock)
    try:
        for index in range(5):
            rid = f"{prefix}-{index}"
            portfolio.reserve(reservation(rid, notional=None))
            portfolio.release(rid, "process done", actor="process")
    finally:
        db.close()


def test_journal_is_serialized_across_two_processes(tmp_path):
    db_path = tmp_path / "journal-mp.db"
    db = Database(db_path)
    PaperPortfolioAdapter(db, account_id="acc", cash=100_000.0,
                          limits=PortfolioLimits(max_notional=100_000.0),
                          prices={"SBER": 100.0}, clock=_fixed_clock)
    db.close()

    ctx = mp.get_context("spawn")
    start = ctx.Event()
    workers = [ctx.Process(target=_process_journal_worker,
                           args=(str(db_path), prefix, start))
               for prefix in ("p-a", "p-b")]
    for worker in workers:
        worker.start()
    start.set()
    for worker in workers:
        worker.join(timeout=30)
        assert worker.exitcode == 0, worker.exitcode

    db = Database(db_path)
    portfolio = PaperPortfolioAdapter(db, account_id="acc", cash=0.0,
                                      limits=PortfolioLimits(max_notional=100_000.0),
                                      prices={"SBER": 100.0}, clock=_fixed_clock)
    try:
        entries = portfolio.journal_entries()
        assert len(entries) == 20
        assert [e.seq for e in entries] == list(range(1, 21))
        assert portfolio.verify_journal().ok
    finally:
        db.close()


def test_lifecycle_ttl_releases_held_but_skips_unknown_and_live(tmp_path):
    clock = FakeClock()
    portfolio, broker, close = make_stack("paper", tmp_path, clock_=clock,
                                          unknown_idempotency_keys={"u-idem"})
    try:
        portfolio.reserve(reservation("ttl-res", notional=None))
        portfolio.reserve(reservation("unknown-res", notional=None))
        broker.submit(_order("unknown-order", idem="u-idem", reservation_id="unknown-res"))
        portfolio.reserve(reservation("live-res", notional=None))
        broker.submit(_order("live-order", idem="o-idem", reservation_id="live-res"))
        clock.now = NOW + timedelta(minutes=6)
        report = ReservationLifecycle(portfolio, broker, clock=clock).sweep()
        assert report.expired_released == ("ttl-res",)
        assert set(report.skipped) == {"unknown-res", "live-res"}
        assert portfolio.get_reservation("ttl-res").status == "released"
        assert portfolio.get_reservation("unknown-res").status == "consumed"
        assert portfolio.get_reservation("live-res").status == "consumed"
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 99_800.0
        assert portfolio.verify_journal().ok
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_lifecycle_reports_and_releases_hanging_reservations(source, tmp_path):
    portfolio, broker, close = make_stack(source, tmp_path)
    try:
        _corrupt_held(portfolio, "hang-held")
        portfolio.reserve(reservation("hang-no-order", notional=None))
        portfolio.consume("hang-no-order", "missing-order")
        portfolio.reserve(reservation("hang-terminal", notional=None))
        ref = broker.submit(_order("terminal-order", idem="terminal-idem",
                                   reservation_id="hang-terminal")).broker_ref
        broker.simulate_fill(ref)

        lifecycle = ReservationLifecycle(portfolio, broker, clock=_fixed_clock)
        report = lifecycle.sweep()
        kinds = {item.kind for item in report.hanging}
        assert kinds == {"held_without_task", "consumed_without_order",
                         "terminal_order_not_released"}
        assert set(report.hanging_released) == {"hang-held", "hang-no-order", "hang-terminal"}
        assert all(portfolio.get_reservation(rid).status == "released"
                   for rid in report.hanging_released)
        assert broker.order_by_id("terminal-order").status == "filled"
        assert broker.open_orders("acc") == []
        assert portfolio.availability("acc", "agent-1", "SBER", "buy").available_notional == 99_900.0
        assert "consumed_without_order" in format_lifecycle_report(report)
        assert portfolio.verify_journal().ok
    finally:
        if close:
            close()


def test_lifecycle_background_thread_releases_ttl(tmp_path):
    clock = FakeClock()
    portfolio, broker, close = make_stack("paper", tmp_path, clock_=clock)
    try:
        portfolio.reserve(reservation("bg-res", notional=None))
        clock.now = NOW + timedelta(minutes=6)
        lifecycle = ReservationLifecycle(portfolio, broker, clock=clock, interval_s=0.02)
        lifecycle.start()
        try:
            deadline = time.monotonic() + 3.0
            while time.monotonic() < deadline:
                if portfolio.get_reservation("bg-res").status == "released":
                    break
                time.sleep(0.02)
        finally:
            lifecycle.stop()
        assert portfolio.get_reservation("bg-res").status == "released"
    finally:
        if close:
            close()


@pytest.mark.parametrize("source", ["demo", "paper"])
def test_kill_switch_and_pause_block_new_reservations_only(source, tmp_path):
    gate = ReservationGate()
    portfolio, _, close = make_stack(source, tmp_path, gate=gate)
    try:
        portfolio.reserve(reservation("existing-res", notional=None))
        gate.kill_switch = True
        with pytest.raises(ReservationRejected) as exc:
            portfolio.reserve(reservation("blocked-kill", notional=None))
        assert exc.value.code == "kill_switch"
        assert portfolio.get_reservation("existing-res").status == "held"
        gate.kill_switch = False
        gate.paused = True
        with pytest.raises(ReservationRejected) as exc:
            portfolio.reserve(reservation("blocked-pause", notional=None))
        assert exc.value.code == "paused"
        assert portfolio.get_reservation("existing-res").status == "held"
        gate.paused = False
        assert portfolio.reserve(reservation("after-gate", notional=None)).status == "held"
    finally:
        if close:
            close()
