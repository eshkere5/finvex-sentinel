"""Смешанные смещения времени (MSK/UTC): порядок, очистка по сроку, выборка по периоду."""
from datetime import datetime, timezone

from finvex.gateway.approvals import ApprovalStore
from finvex.gateway.comply import filter_verdicts
from finvex.storage.db import Database
from finvex.storage.repositories import EvidenceRepository, MandateRepository

NOW = datetime(2026, 10, 21, 10, 0, tzinfo=timezone.utc)


def _mandate(db, mid, updated):
    db.execute(
        "INSERT INTO mandates(id,owner,status,version,created_at,updated_at,approved_by,approved_at,revoked_at,body) "
        "VALUES(?,?,?,?,?,?,?,?,?,?)",
        (mid, "оператор", "draft", 1, updated, updated, None, None, None, '{"symbols":["SBER"]}'))


def _task(db, tid, created):
    fields = ("task_id", "approval_id", "verdict_id", "action_id", "agent_id", "mandate_id", "mandate_version",
              "params_hash", "policy_hash", "policy_version", "mandate_structure_hash", "directive_hash",
              "data_snapshot_id", "action_fingerprint", "broker_idempotency_key", "fencing_token", "intent",
              "status", "created_at", "expires_at", "approved_by", "approved_at", "consumed_at",
              "lease_owner", "lease_until", "broker_ref", "unknown_since", "reason")
    vals = {f: None for f in fields}
    vals.update({"task_id": tid, "approval_id": "apr_" + tid, "verdict_id": "vd", "action_id": "act_" + tid,
                 "agent_id": "ag", "params_hash": "p", "policy_hash": "h", "action_fingerprint": "fp_" + tid,
                 "broker_idempotency_key": tid, "fencing_token": 0, "intent": '{"symbol":"SBER"}',
                 "status": "approved", "created_at": created, "expires_at": "2026-10-21T11:00:00+00:00"})
    db.execute("INSERT INTO approval_tasks(" + ",".join(fields) + ") VALUES(" + ",".join("?" * len(fields)) + ")",
               tuple(vals[f] for f in fields))


def test_order_expiry_and_period_with_msk_and_utc(tmp_path):
    db = Database(tmp_path / "mixed.db")
    try:
        # 1) порядок: строковая сортировка дала бы неверный результат, сравниваем моменты времени
        _mandate(db, "m1", "2026-10-21T09:00:00+03:00")   # 06:00Z
        _mandate(db, "m2", "2026-10-21T08:00:00+00:00")   # 08:00Z
        _mandate(db, "m3", "2026-10-21T07:00:00+00:00")   # 07:00Z
        assert [m["id"] for m in MandateRepository(db).list()] == ["m2", "m3", "m1"]

        _task(db, "t1", "2026-10-21T09:00:00+03:00")
        _task(db, "t2", "2026-10-21T08:00:00+00:00")
        _task(db, "t3", "2026-10-21T07:00:00+00:00")
        store = ApprovalStore(db, clock=lambda: NOW)
        store._load()
        assert [t["task_id"] for t in store.list()] == ["t2", "t3", "t1"]

        # 2) очистка по сроку: 09:00Z и 09:30Z истекли, 11:00Z жив
        for sid, expires in (("s1", "2026-10-21T12:00:00+03:00"),
                             ("s2", "2026-10-21T11:00:00+00:00"),
                             ("s3", "2026-10-21T09:30:00+00:00")):
            db.execute("INSERT INTO data_snapshots(id,created_at,expires_at,engine_version,body) VALUES(?,?,?,?,?)",
                       (sid, expires, expires, "e", "{}"))
        repo = EvidenceRepository(db)
        assert repo.prune(NOW.isoformat()) == 2
        assert [x for x in ("s1", "s2", "s3") if repo.get_snapshot(x)] == ["s2"]

        # 3) выборка за период: граница 2026-10-20T10:00Z, смешанные смещения
        verdicts = [
            {"id": "before", "agent_id": "a", "ts": "2026-10-20T12:00:00+03:00"},   # 09:00Z — раньше границы
            {"id": "at", "agent_id": "a", "ts": "2026-10-20T13:00:00+03:00"},       # 10:00Z — на границе
            {"id": "after", "agent_id": "a", "ts": "2026-10-20T11:00:00+00:00"},    # 11:00Z
            {"id": "after-msk", "agent_id": "a", "ts": "2026-10-20T13:30:00+03:00"},  # 10:30Z
        ]
        got = [v["id"] for v in filter_verdicts(verdicts, NOW, 1, agent_id="a")]
        assert got == ["at", "after", "after-msk"]
    finally:
        db.close()
