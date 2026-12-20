"""Доказательства решений: снимок входа и снимок политики.

В ledger остаются только идентификаторы и хэши. Тяжёлые данные лежат в
data_snapshots/policy_snapshots, поэтому журнал не растёт вместе с контекстом.
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timedelta
from typing import Callable, Optional

from .contracts import ENGINE_VERSION, SCHEMA_VERSION, canonical_json, digest
from finvex.storage.repositories import EvidenceRepository, utc_iso

SNAPSHOT_VERSION = 1
SNAPSHOT_DAYS = max(1, int(os.environ.get("FINVEX_SNAPSHOT_DAYS", "90")))
CONTEXT_FIELDS = (
    "symbol", "price", "price_time", "data_age_min", "regime", "change_1d_pct",
    "volatility_20d_pct", "rsi14", "adx", "drawdown_60d_pct", "position_qty",
    "equity", "cash", "positions", "limits",
)
ANALYTICS_FIELDS = ("news_score", "news_ids", "kronos_score", "kronos_valid_until",
                    "kronos_generated_at", "kronos_model_version", "kronos_stale")


def normalize_context(ctx: Optional[dict]) -> dict:
    if not isinstance(ctx, dict):
        return {}
    return {k: ctx.get(k) for k in CONTEXT_FIELDS if k in ctx}


def normalize_analytics(raw: Optional[dict]) -> dict:
    if not isinstance(raw, dict):
        return {}
    return {k: raw.get(k) for k in ANALYTICS_FIELDS if k in raw}


def policy_hash(policy: dict, engine_version: str = ENGINE_VERSION) -> str:
    """Только политика guard: engine/schema + правила. Мандат сюда не входит."""
    return digest({"schema": SCHEMA_VERSION, "engine": engine_version, "policy": policy})


def policy_version(hash_value: str, engine_version: str = ENGINE_VERSION) -> str:
    return f"{engine_version}:{hash_value[:12]}"


class EvidenceStore:
    """Хранилище снимков. Без SQLite (demo) работает в памяти процесса."""

    def __init__(self, db=None, *, clock: Optional[Callable[[], datetime]] = None, retention_days: int = SNAPSHOT_DAYS) -> None:
        self.db = db
        self.repo = EvidenceRepository(db) if db is not None else None
        self.clock = clock or datetime.now
        self.retention_days = max(1, int(retention_days))
        self._data: dict[str, dict] = {}
        self._policies: dict[str, dict] = {}

    def capture(self, *, ctx: Optional[dict], analytics: Optional[dict], state: dict,
                policy: dict, now: datetime, engine_version: str = ENGINE_VERSION,
                mandate_structure_hash: str = "", directive_hash: str = "") -> dict:
        body = {
            "snapshot_version": SNAPSHOT_VERSION,
            "schema": SCHEMA_VERSION,
            "engine_version": engine_version,
            "captured_at": utc_iso(now),
            "context": normalize_context(ctx),
            "analytics": normalize_analytics(analytics),
            "mandate_structure_hash": mandate_structure_hash,
            "directive_hash": directive_hash,
            "state": state,
        }
        sid = "snap_" + digest(body)[:32]
        expires = utc_iso(now + timedelta(days=self.retention_days))
        ph = policy_hash(policy, engine_version)
        pv = policy_version(ph, engine_version)
        if self.db is not None:
            self.repo.insert_snapshot_if_absent({"id": sid, "created_at": utc_iso(now), "expires_at": expires,
                                                 "engine_version": engine_version, "body": canonical_json(body)})
            self.repo.insert_policy_if_absent({"hash": ph, "engine_version": engine_version,
                                               "created_at": utc_iso(now), "body": canonical_json(policy)})
            self.repo.prune(utc_iso(now))
        else:
            self._data[sid] = {"id": sid, "created_at": utc_iso(now), "expires_at": expires,
                               "engine_version": engine_version, "body": body}
            self._policies[ph] = {"hash": ph, "engine_version": engine_version, "body": policy}
            expired = [k for k, v in self._data.items() if v.get("expires_at") and v["expires_at"] < utc_iso(now)]
            for k in expired:
                self._data.pop(k, None)
        return {"data_snapshot_id": sid, "policy_hash": ph, "policy_version": pv, "engine_version": engine_version}

    def get_snapshot(self, snapshot_id: str) -> Optional[dict]:
        if not snapshot_id:
            return None
        if self.db is not None:
            result = self.repo.get_snapshot(snapshot_id)
            if not result:
                return None
        else:
            result = self._data.get(snapshot_id)
            if not result:
                return None
        expires = result.get("expires_at")
        expired = False
        if expires:
            try:
                expired = datetime.fromisoformat(str(expires)) < self.clock()
            except (TypeError, ValueError):
                expired = False
        result["expired"] = expired
        return result

    def get_policy(self, hash_value: str) -> Optional[dict]:
        if not hash_value:
            return None
        if self.db is not None:
            return self.repo.get_policy(hash_value)
        return self._policies.get(hash_value)

    def stats(self) -> dict:
        if self.db is not None:
            return self.repo.stats()
        return {"snapshots": len(self._data), "policies": len(self._policies),
                "oldest": min((v.get("created_at") for v in self._data.values()), default=None)}
