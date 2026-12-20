"""Append-only журнал переходов резервов с глобальной хэш-цепочкой.

Чистые функции не знают о SQLite: storage хранит готовые записи, а
demo-адаптер держит их в памяти. Любая правка/подмена/удаление записи
ломает проверку цепочки.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime
from typing import Iterable, Optional

from finvex.core.portfolio import JournalVerification, ReservationJournalEntry, as_utc, parse_utc

GENESIS = "0" * 64


def _canon(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _iso(value: datetime) -> str:
    return as_utc(value).isoformat(timespec="seconds")


def _payload(entry: ReservationJournalEntry) -> dict:
    return {
        "seq": int(entry.seq), "reservation_id": entry.reservation_id,
        "from_status": entry.from_status, "to_status": entry.to_status,
        "actor": entry.actor, "reason": entry.reason, "ts": _iso(entry.created_at),
    }


def _digest(prev_hash: str, payload: dict) -> str:
    return hashlib.sha256((prev_hash + _canon(payload)).encode("utf-8")).hexdigest()


def make_journal_entry(prev: Optional[ReservationJournalEntry], *, reservation_id: str,
                       from_status: str, to_status: str, actor: str, reason: str,
                       created_at: datetime) -> ReservationJournalEntry:
    seq = int(prev.seq) + 1 if prev is not None else 1
    prev_hash = prev.entry_hash if prev is not None else GENESIS
    now = as_utc(created_at)
    payload = {
        "seq": seq, "reservation_id": reservation_id, "from_status": from_status,
        "to_status": to_status, "actor": actor, "reason": reason, "ts": _iso(now),
    }
    return ReservationJournalEntry(
        seq=seq, reservation_id=reservation_id, from_status=from_status, to_status=to_status,
        actor=actor, reason=reason, created_at=now, prev_hash=prev_hash,
        entry_hash=_digest(prev_hash, payload),
    )


def verify_journal(entries: Iterable[ReservationJournalEntry]) -> JournalVerification:
    prev = GENESIS
    expected_seq = 1
    errors: list[str] = []
    checked = 0
    for entry in entries:
        checked += 1
        if entry.seq != expected_seq:
            errors.append(f"seq {entry.seq}: ожидался {expected_seq}")
        if entry.prev_hash != prev:
            errors.append(f"seq {entry.seq}: prev_hash не совпадает с вершиной цепочки")
        expected = _digest(entry.prev_hash, _payload(entry))
        if entry.entry_hash != expected:
            errors.append(f"seq {entry.seq}: hash не совпадает с содержимым")
        prev = entry.entry_hash
        expected_seq += 1
    return JournalVerification(ok=not errors, checked=checked, head=prev, errors=tuple(errors))


def journal_row(entry: ReservationJournalEntry) -> dict:
    return {
        "seq": entry.seq, "reservation_id": entry.reservation_id,
        "from_status": entry.from_status, "to_status": entry.to_status,
        "actor": entry.actor, "reason": entry.reason, "ts": _iso(entry.created_at),
        "prev_hash": entry.prev_hash, "entry_hash": entry.entry_hash,
    }


def journal_entry_from_row(row: dict) -> ReservationJournalEntry:
    return ReservationJournalEntry(
        seq=int(row["seq"]), reservation_id=row["reservation_id"],
        from_status=row["from_status"], to_status=row["to_status"],
        actor=row["actor"], reason=row["reason"], created_at=parse_utc(row["ts"]),
        prev_hash=row["prev_hash"], entry_hash=row["entry_hash"],
    )


def journal_entries_from_rows(rows: Iterable[dict]) -> list[ReservationJournalEntry]:
    return [journal_entry_from_row(row) for row in rows]
