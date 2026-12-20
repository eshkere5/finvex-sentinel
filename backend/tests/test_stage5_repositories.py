"""Этап 5, шаг 1: repositories для резервов, заявок, снимков и сверки."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from finvex.storage.db import Database
from finvex.storage.repositories import (
    OrderRepository,
    PortfolioRepository,
    ReconcileRepository,
    ReservationRepository,
)

NOW = datetime(2026, 10, 21, 9, 0, tzinfo=timezone.utc)


def test_reservation_repository_persists_utc_and_cas(tmp_path):
    db = Database(tmp_path / "t.db")
    try:
        repo = ReservationRepository(db)
        row = {
            "reservation_id": "res-1", "approval_id": "apr-1", "task_id": None,
            "account_id": "acc", "agent_id": "agent", "symbol": "SBER", "side": "buy",
            "quantity": 1.0, "notional": 100.0, "status": "held", "order_id": None, "reason": "",
            "expires_at": NOW + timedelta(minutes=5), "created_at": NOW, "updated_at": NOW,
        }
        assert repo.insert_if_absent(row)
        assert not repo.insert_if_absent(row)
        got = repo.get("res-1")
        assert got["expires_at"].endswith("+00:00")
        assert got["created_at"].endswith("+00:00")
        assert repo.transition("res-1", "held", "consumed", {"order_id": "ord-1", "updated_at": NOW}) is True
        assert repo.transition("res-1", "held", "consumed", {"order_id": "ord-2", "updated_at": NOW}) is False
        assert repo.get("res-1")["status"] == "consumed"
    finally:
        db.close()


def test_order_repository_idempotency_and_fills(tmp_path):
    db = Database(tmp_path / "t.db")
    try:
        repo = OrderRepository(db)
        row = {
            "order_id": "ord-1", "account_id": "acc", "agent_id": "agent", "symbol": "SBER",
            "side": "buy", "quantity": 1.0, "order_type": "limit", "limit_price": 100.0,
            "reference_price": 100.0, "idempotency_key": "idem-1", "status": "open",
            "broker_ref": "paper:ord-1", "filled_qty": 0.0, "avg_price": None, "fills": [],
            "approval_id": None, "task_id": None, "reason": "", "created_at": NOW, "updated_at": NOW,
        }
        assert repo.insert_if_absent(row)
        assert repo.get_by_idempotency_key("idem-1")["order_id"] == "ord-1"
        assert repo.get_by_broker_ref("paper:ord-1")["order_id"] == "ord-1"
        fill = {"fill_id": "f-1", "broker_ref": "paper:ord-1", "order_id": "ord-1", "account_id": "acc",
                "symbol": "SBER", "side": "buy", "quantity": 1.0, "price": 100.0,
                "ts": "2026-10-21T09:00:00+00:00"}
        assert repo.update("ord-1", {"status": "filled", "filled_qty": 1.0, "avg_price": 100.0,
                                     "fills": [fill], "updated_at": NOW})
        got = repo.get("ord-1")
        assert got["status"] == "filled" and got["fills"]
        assert repo.list("acc", statuses=("filled",))[0]["order_id"] == "ord-1"
    finally:
        db.close()


def test_portfolio_snapshots_and_reconcile_repositories(tmp_path):
    db = Database(tmp_path / "t.db")
    try:
        snapshots = PortfolioRepository(db)
        snapshots.save_snapshot({"account_id": "acc", "version": 1, "as_of": NOW, "source": "paper",
                                 "cash": 1000.0, "equity": 1000.0, "positions": {"SBER": 1.0}, "stale": False})
        snapshots.save_snapshot({"account_id": "acc", "version": 2, "as_of": NOW + timedelta(seconds=1),
                                 "source": "paper", "cash": 900.0, "equity": 1000.0,
                                 "positions": {"SBER": 2.0}, "stale": False})
        latest = snapshots.latest("acc")
        assert latest["version"] == 2
        assert latest["as_of"].endswith("+00:00")

        reconcile = ReconcileRepository(db)
        reconcile.insert_run({"run_id": "run-1", "account_id": "acc", "started_at": NOW, "finished_at": NOW,
                              "source": "broker", "version": 2, "status": "completed", "discrepancies": 1,
                              "payload": {}})
        reconcile.insert_finding({"finding_id": "find-1", "run_id": "run-1", "account_id": "acc",
                                  "kind": "position_mismatch", "symbol": "SBER", "expected": "1.0",
                                  "actual": "2.0", "details": {}, "created_at": NOW})
        findings = reconcile.findings("acc")
        assert [f["finding_id"] for f in findings] == ["find-1"]
    finally:
        db.close()
