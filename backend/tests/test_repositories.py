"""C5: контрактные тесты репозиториев и миграция v1→v3 на копии."""
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest
from finvex.core.errors import DataIntegrityError, DuplicateError
from finvex.storage.db import Database, MIGRATIONS
from finvex.storage.repositories import (
    ApprovalRepository, EvidenceRepository, LedgerRepository, MandateRepository, utc_iso,
)


def task(task_id="task_1", approval_id="apr_1", **extra):
    now = "2026-10-21T09:00:00+00:00"
    base = {
        "task_id": task_id, "approval_id": approval_id, "verdict_id": "vd_1",
        "action_id": "act_1", "agent_id": "ag_1", "mandate_id": None, "mandate_version": None,
        "params_hash": "p", "policy_hash": "h", "policy_version": "v",
        "mandate_structure_hash": "", "directive_hash": "", "data_snapshot_id": "",
        "action_fingerprint": "fp_1", "broker_idempotency_key": approval_id,
        "fencing_token": 0, "intent": {"symbol": "SBER"}, "status": "awaiting_approval",
        "created_at": now, "expires_at": "2026-10-21T09:15:00+00:00",
        "approved_by": None, "approved_at": None, "consumed_at": None,
        "lease_owner": None, "lease_until": None, "broker_ref": None,
        "unknown_since": None, "reason": None,
    }
    base.update(extra)
    return base


@pytest.fixture
def repo(tmp_path):
    db = Database(tmp_path / "t.db")
    yield db
    db.close()


def test_ledger_insert_if_absent_and_append_chain(repo):
    r = LedgerRepository(repo)
    entry = {"seq": 1, "prev": "0" * 64, "hash": "h1", "data": {"decision": "allow"}}
    assert r.append_chain(entry) == "h1"
    assert not r.insert_if_absent({**entry, "hash": "h2"})
    assert r.insert_if_absent({"seq": 2, "prev": "h1", "hash": "h2", "data": {"x": 1}})
    assert [x["seq"] for x in r.rows()] == [1, 2]


def test_duplicate_is_domain_error(repo):
    r = LedgerRepository(repo)
    r.append_chain({"seq": 1, "prev": "0" * 64, "hash": "h", "data": {}})
    with pytest.raises(DuplicateError):
        r.append_chain({"seq": 1, "prev": "0" * 64, "hash": "h", "data": {}})


def test_other_integrity_errors_are_not_duplicate(repo):
    # NOT NULL — это не нарушение уникальности; отдельная ошибка
    with pytest.raises(DataIntegrityError):
        repo.execute("INSERT INTO docs(name,body,updated_at) VALUES(?,?,?)", ("x", None, "2026-10-21T00:00:00+00:00"))
    with pytest.raises(DuplicateError):
        repo.execute("INSERT INTO docs(name,body,updated_at) VALUES(?,?,?)", ("x", "{}", "2026-10-21T00:00:00+00:00"))
        repo.execute("INSERT INTO docs(name,body,updated_at) VALUES(?,?,?)", ("x", "{}", "2026-10-21T00:00:00+00:00"))


def test_approval_transition_is_cas(repo):
    r = ApprovalRepository(repo)
    assert r.insert_if_absent(task())
    assert not r.insert_if_absent(task(approval_id="apr_other"))
    assert r.transition("task_1", "awaiting_approval", "approved", {"approved_by": "оператор"}) is True
    assert r.transition("task_1", "awaiting_approval", "denied") is False
    got = r.get_task("apr_1")
    assert got["status"] == "approved" and got["approved_by"] == "оператор"


def test_approval_log_append_chain(repo):
    r = ApprovalRepository(repo)
    r.insert_task(task())
    entry = {"seq": 1, "prev": "0" * 64, "hash": "h1",
             "data": {**task(), "step": "create", "from": None, "to": "awaiting_approval",
                      "actor": "агент", "ts": "2026-10-21T12:00:00+03:00", "reason": "создана"}}
    r.append_chain(entry)
    log = r.list_log()
    assert log[0]["hash"] == "h1" and log[0]["data"]["approval_id"] == "apr_1"
    assert log[0]["data"]["ts"] == "2026-10-21T12:00:00+03:00"


def test_evidence_insert_if_absent_and_prune(repo):
    r = EvidenceRepository(repo)
    row = {"id": "snap_1", "created_at": "2026-10-21T12:00:00+03:00",
           "expires_at": "2020-01-01T00:00:00+03:00", "engine_version": "e", "body": "{}"}
    assert r.insert_if_absent(row)
    assert not r.insert_if_absent(row)
    assert r.insert_policy_if_absent({"hash": "p1", "engine_version": "e",
                                      "created_at": row["created_at"], "body": "{}"})
    assert r.insert_snapshot_if_absent({**row, "id": "snap_2", "expires_at": "2030-01-01T00:00:00+03:00"})
    assert r.prune("2026-10-21T00:00:00+00:00") == 1
    assert r.get_snapshot("snap_1") is None
    assert r.stats()["snapshots"] == 1


def test_mandate_repository_utc_and_save(repo):
    r = MandateRepository(repo)
    row = {"id": "man_1", "owner": "оператор", "status": "draft", "version": 1,
           "created_at": "2026-10-21T12:00:00+03:00", "updated_at": "2026-10-21T12:00:00+03:00",
           "approved_by": None, "approved_at": None, "revoked_at": None,
           "body": {"symbols": ["SBER"], "text": "т"}}
    assert r.insert_if_absent(row)
    got = r.get("man_1")
    assert got["created_at"].endswith("+00:00") and got["body"]["symbols"] == ["SBER"]
    r.save({**row, "status": "active"})
    assert r.get("man_1")["status"] == "active"


def test_utc_iso_helper():
    assert utc_iso("2026-10-21T12:00:00+03:00") == "2026-10-21T09:00:00+00:00"
    assert utc_iso(datetime(2026, 10, 21, 9, 0, tzinfo=timezone.utc)) == "2026-10-21T09:00:00+00:00"


def test_migration_v1_to_current_on_copy(tmp_path):
    src = tmp_path / "v1.db"
    con = sqlite3.connect(src)
    con.executescript(MIGRATIONS[0] + "PRAGMA user_version=1;")
    con.commit()
    con.close()
    copy = tmp_path / "v1-copy.db"
    copy.write_bytes(src.read_bytes())

    db = Database(copy)
    try:
        assert db.schema_version == len(MIGRATIONS) >= 3
        assert db.get_meta("x") is None
        names = {r["name"] for r in db.query("SELECT name FROM sqlite_master WHERE type='table'")}
        assert {"mandates", "approval_tasks", "approval_log", "data_snapshots", "policy_snapshots", "ledger", "rule_log"} <= names
        # данные v1 не потеряны
        db.execute("INSERT INTO docs(name,body,updated_at) VALUES(?,?,?)", ("x", "{}", "2026-01-01T00:00:00+00:00"))
        assert db.one("SELECT body FROM docs WHERE name='x'")["body"] == "{}"
    finally:
        db.close()
