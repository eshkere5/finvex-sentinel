"""Журнал решений: JSONL с цепочкой хэшей. Правка задним числом ломает проверку."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import threading
from pathlib import Path
from typing import Iterable

from finvex.storage.repositories import LedgerRepository

GENESIS = "0" * 64


def _canon(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


class Ledger:
    """Журнал с цепочкой хэшей. С db=... хранится в таблице ledger (path - прежний JSONL: однократный импорт); иначе в JSONL-файле."""

    def __init__(self, path: "str | Path | None", db=None) -> None:
        self.path = Path(path) if path else None
        self.db = db
        self.repo = LedgerRepository(db) if db is not None else None
        self._lock = threading.RLock()
        self._rows: list = []
        self._last = GENESIS
        if db is not None:
            self._load_db()
        elif self.path and self.path.exists():
            for line in self.path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    row = json.loads(line)
                    self._rows.append(row)
                    self._last = row["hash"]
        elif self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)

    def _load_db(self) -> None:
        flag = "imported:ledger"
        if not self.repo.has_rows() and self.path and self.path.is_file() and not self.db.get_meta(flag):
            old = [json.loads(line) for line in self.path.read_text(encoding="utf-8").splitlines() if line.strip()]
            with self.db.transaction():
                for r in old:
                    self.repo.append_chain(r)
                self.db.set_meta(flag, "1")
        for row in self.repo.rows():
            self._rows.append(row)
            self._last = row["hash"]

    def append(self, data: dict) -> str:
        with self._lock:
            body = {"seq": len(self._rows) + 1, "prev": self._last, "data": data}
            digest = hashlib.sha256((self._last + _canon(body)).encode("utf-8")).hexdigest()
            row = {**body, "hash": digest}
            if self.db is not None:
                self.repo.append_chain(row)
            elif self.path:
                with self.path.open("a", encoding="utf-8") as f:
                    f.write(_canon(row) + "\n")
            self._rows.append(row)
            self._last = digest
            return digest

    def purge_agent(self, agent_id: str, ts: str) -> int:
        """Убирает записи агента и пересобирает цепочку. В конец добавляется контрольная запись:
        сколько записей удалено и какой была вершина цепочки до удаления. Содержимое удалённых записей не сохраняется."""
        with self._lock:
            keep = [r["data"] for r in self._rows if r["data"].get("agent_id") != agent_id or r["data"].get("kind") == "purge"]
            removed = len(self._rows) - len(keep)
            if not removed:
                return 0
            rows, last = [], GENESIS
            for data in keep + [{"kind": "purge", "removed": removed, "previous_head": self._last, "ts": ts}]:
                body = {"seq": len(rows) + 1, "prev": last, "data": data}
                digest = hashlib.sha256((last + _canon(body)).encode("utf-8")).hexdigest()
                rows.append({**body, "hash": digest})
                last = digest
            if self.db is not None:
                self.repo.replace_all(rows)
            elif self.path:
                tmp = self.path.with_suffix(".tmp")
                tmp.write_text("".join(_canon(r) + "\n" for r in rows), encoding="utf-8")
                tmp.replace(self.path)
            self._rows, self._last = rows, last
            return removed

    def verify(self) -> dict:
        prev = GENESIS
        for row in self._rows:
            body = {"seq": row["seq"], "prev": row["prev"], "data": row["data"]}
            ok = row["prev"] == prev and row["hash"] == hashlib.sha256((prev + _canon(body)).encode("utf-8")).hexdigest()
            if not ok:
                return {"ok": False, "checked": row["seq"], "broken_at": row["seq"]}
            prev = row["hash"]
        return {"ok": True, "checked": len(self._rows), "head": prev}

    def rows(self) -> list:
        with self._lock:
            return list(self._rows)

    def __len__(self) -> int:
        return len(self._rows)

    @staticmethod
    def to_csv(verdicts: Iterable[dict]) -> str:
        buf = io.StringIO()
        wr = csv.writer(buf, delimiter=";")
        wr.writerow(["ts", "agent", "mode", "symbol", "side", "qty", "decision", "executed", "reasons", "codes", "mandate", "verdict_id", "hash"])
        for v in verdicts:
            i = v["intent"]
            wr.writerow([v["ts"], v["agent_name"], v["mode"], i["symbol"], i["side"], i["quantity"], v["decision"],
                         int(v["executed"]), " | ".join(v["reasons"]), ",".join(v.get("codes") or []),
                         (v.get("mandate_hash") or "")[:10], v["id"], v.get("ledger_hash", "")])
        return buf.getvalue()
