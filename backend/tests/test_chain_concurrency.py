"""C5: конкурентная запись цепочек ledger и approval_log."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from finvex.gateway.approvals import ApprovalStore
from finvex.gateway.ledger import Ledger
from finvex.storage.db import Database

NOW = datetime(2026, 10, 21, 10, 0, tzinfo=timezone.utc)


def test_ledger_append_chain_concurrent_chain_valid(tmp_path):
    db = Database(tmp_path / "ledger.db")
    try:
        ledger = Ledger(None, db)

        def append(i):
            ledger.append({"n": i, "kind": "test"})

        with ThreadPoolExecutor(max_workers=16) as pool:
            list(pool.map(append, range(16 * 20)))
        assert len(ledger) == 320
        assert ledger.verify()["ok"] is True
        assert all(row["prev"] == (ledger.rows()[n - 1]["hash"] if n else "0" * 64)
                   for n, row in enumerate(ledger.rows()))
    finally:
        db.close()


def test_approval_log_append_chain_concurrent_chain_valid(tmp_path):
    db = Database(tmp_path / "approvals.db")
    try:
        store = ApprovalStore(db, clock=lambda: NOW)
        ids = []
        for i in range(16):
            card = store.create(agent_id="ag", evidence={}, verdict_id="vd", mandate=None,
                                intent={"symbol": "SBER", "side": "buy", "quantity": 1, "action_id": f"act-{i}"},
                                now=NOW)
            ids.append(card["approval_id"])

        def approve(aid):
            store.approve(aid, "оператор")

        with ThreadPoolExecutor(max_workers=16) as pool:
            list(pool.map(approve, ids))
        assert store.verify()["ok"] is True
        assert len(store.log(ids[0])) == 2
        assert len(store._log) == 32
        assert all(store._log[n]["prev"] == (store._log[n - 1]["hash"] if n else "0" * 64)
                   for n in range(len(store._log)))
    finally:
        db.close()
