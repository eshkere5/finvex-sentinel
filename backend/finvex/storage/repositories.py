"""Репозитории SQLite для таблиц шлюза.

Бизнес-код (gateway) работает с этими портами и не содержит SQL, INSERT OR IGNORE,
ON CONFLICT, PRAGMA и sqlite3. SQL-адаптер — единственное место, знающее схему.
Время в репозиториях — UTC ISO-строка.

Требования к сериализации append_chain(entry):
- entry уже содержит seq, prev и hash; вычисление seq/prev/hash — обязанность
  вызывающего кода под его цепочечным замком (Ledger/ApprovalStore используют RLock).
- append_chain атомарно вставляет одну запись и не пересчитывает цепочку.
- Конкурентные вызовы без внешней сериализации могут дать одинаковые seq/prev;
  порт не обещает упорядочивание между независимыми писателями. Несколько
  процессов-писателей должны сериализоваться на уровне БД/аренды, а не только RLock.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Iterable, Optional

from finvex.utils.errors import DuplicateError

from .db import Database

GENESIS = "0" * 64
TASK_UPDATE_FIELDS = ("approved_by", "approved_at", "consumed_at", "lease_owner", "lease_until",
                      "broker_ref", "unknown_since", "reason", "fencing_token")
RESERVATION_UPDATE_FIELDS = ("order_id", "reason", "updated_at")
ORDER_UPDATE_FIELDS = ("status", "broker_ref", "filled_qty", "avg_price", "fills", "reason", "updated_at")
RESERVATION_JOURNAL_COLUMNS = ("seq", "reservation_id", "from_status", "to_status", "actor",
                               "reason", "ts", "prev_hash", "entry_hash")
BROKER_FILL_COLUMNS = ("broker", "fill_id", "account_id", "broker_ref", "order_id", "symbol", "side",
                       "quantity", "price", "ts", "received_at", "applied")
TASK_TABLE_FIELDS = ("task_id", "approval_id", "verdict_id", "action_id", "agent_id", "mandate_id",
                     "mandate_version", "params_hash", "policy_hash", "policy_version",
                     "mandate_structure_hash", "directive_hash", "data_snapshot_id",
                     "action_fingerprint", "broker_idempotency_key", "fencing_token", "intent",
                     "status", "created_at", "expires_at", "approved_by", "approved_at", "consumed_at",
                     "lease_owner", "lease_until", "broker_ref", "unknown_since", "reason")
MANDATE_FIELDS = ("id", "owner", "status", "version", "created_at", "updated_at",
                  "approved_by", "approved_at", "revoked_at", "body")


def utc_iso(value) -> str:
    """Привести время к UTC ISO-строке (секунды). Naive-время считается UTC."""
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return value
    if not isinstance(value, datetime):
        return str(value)
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat(timespec="seconds")


def _canon(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


class _Base:
    def __init__(self, db: Database) -> None:
        self.db = db


class RuleLogRepository(_Base):
    """Журнал переключений правил (rule_log): append-only с хэш-цепочкой."""

    def list(self) -> list[dict]:
        return [{"seq": r["seq"], "prev": r["prev"], "hash": r["hash"], "data": json.loads(r["body"])}
                for r in self.db.query("SELECT seq,prev,hash,body FROM rule_log ORDER BY seq")]

    def append_chain(self, entry: dict) -> str:
        """Вставить запись rule_log; вызывающий держит цепочечный замок."""
        body = entry["data"]
        self.db.execute(
            "INSERT INTO rule_log(seq,rule,from_value,to_value,actor,fingerprint,ts,prev,hash,body) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (entry["seq"], body["rule"], json.dumps(body.get("from")), json.dumps(body.get("to")),
             body["actor"], body.get("fingerprint"), utc_iso(body["ts"]), entry["prev"], entry["hash"], _canon(body)))
        return entry["hash"]

    def insert_if_absent(self, entry: dict) -> bool:
        if self.db.one("SELECT 1 AS x FROM rule_log WHERE seq=?", (entry["seq"],)):
            return False
        try:
            self.append_chain(entry)
            return True
        except DuplicateError:
            return False


class ForecastRepository(_Base):
    """История прогнозов (таблица forecasts)."""

    def insert(self, symbol: str, row: dict, made_at) -> int:
        cur = self.db.execute(
            "INSERT INTO forecasts(symbol,tf,made_at,valid_until,score,payload) VALUES(?,?,?,?,?,?)",
            (symbol, None, utc_iso(made_at), row.get("valid_until"), row.get("score"),
             json.dumps(row, ensure_ascii=False)))
        return int(cur.lastrowid or 0)

    def history(self, symbol: str, limit: int = 200) -> list[dict]:
        return self.db.query("SELECT made_at,valid_until,score,payload FROM forecasts WHERE symbol=? ORDER BY id DESC LIMIT ?",
                             (symbol, int(limit)))


class LedgerRepository(_Base):
    """Журнал вердиктов (таблица ledger) с допустимыми только append/replace операциями."""

    def has_rows(self) -> bool:
        return self.db.one("SELECT 1 AS x FROM ledger LIMIT 1") is not None

    def rows(self) -> list[dict]:
        return [{"seq": r["seq"], "prev": r["prev"], "hash": r["hash"], "data": json.loads(r["data"])}
                for r in self.db.query("SELECT seq,prev,hash,data FROM ledger ORDER BY seq")]

    def append_chain(self, entry: dict) -> str:
        """Вставить готовую запись цепочки; вызывающий держит цепочечный замок."""
        self.db.execute("INSERT INTO ledger(seq,prev,hash,data) VALUES(?,?,?,?)",
                        (entry["seq"], entry["prev"], entry["hash"], _canon(entry["data"])))
        return entry["hash"]

    def insert_if_absent(self, entry: dict) -> bool:
        if self.db.one("SELECT 1 AS x FROM ledger WHERE seq=?", (entry["seq"],)):
            return False
        try:
            self.append_chain(entry)
            return True
        except DuplicateError:
            return False

    def replace_all(self, rows: Iterable[dict]) -> None:
        with self.db.transaction():
            self.db.execute("DELETE FROM ledger")
            for row in rows:
                self.append_chain(row)


class EvidenceRepository(_Base):
    def get_snapshot(self, snapshot_id: str) -> Optional[dict]:
        row = self.db.one("SELECT id,created_at,expires_at,engine_version,body FROM data_snapshots WHERE id=?", (snapshot_id,))
        if not row:
            return None
        return {**row, "body": json.loads(row["body"])}

    def insert_snapshot_if_absent(self, row: dict) -> bool:
        if self.db.one("SELECT 1 AS x FROM data_snapshots WHERE id=?", (row["id"],)):
            return False
        try:
            self.db.execute(
                "INSERT INTO data_snapshots(id,created_at,expires_at,engine_version,body) VALUES(?,?,?,?,?)",
                (row["id"], utc_iso(row["created_at"]), utc_iso(row["expires_at"]) if row.get("expires_at") else None,
                 row["engine_version"], row["body"]))
            return True
        except DuplicateError:
            return False

    def insert_policy_if_absent(self, row: dict) -> bool:
        if self.db.one("SELECT 1 AS x FROM policy_snapshots WHERE hash=?", (row["hash"],)):
            return False
        try:
            self.db.execute(
                "INSERT INTO policy_snapshots(hash,engine_version,created_at,body) VALUES(?,?,?,?)",
                (row["hash"], row["engine_version"], utc_iso(row["created_at"]), row["body"]))
            return True
        except DuplicateError:
            return False

    def insert_if_absent(self, row: dict) -> bool:
        return self.insert_snapshot_if_absent(row)

    def get_policy(self, hash_value: str) -> Optional[dict]:
        row = self.db.one("SELECT hash,engine_version,created_at,body FROM policy_snapshots WHERE hash=?", (hash_value,))
        return {**row, "body": json.loads(row["body"])} if row else None

    def prune(self, now: str) -> int:
        cur = self.db.execute("DELETE FROM data_snapshots WHERE expires_at IS NOT NULL AND datetime(expires_at) < datetime(?)", (utc_iso(now),))
        return int(cur.rowcount or 0)

    def stats(self) -> dict:
        data = self.db.one("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM data_snapshots") or {}
        pol = self.db.one("SELECT COUNT(*) AS n FROM policy_snapshots") or {}
        return {"snapshots": int(data.get("n") or 0), "policies": int(pol.get("n") or 0), "oldest": data.get("oldest")}


class MandateRepository(_Base):
    @staticmethod
    def _row(row: dict) -> dict:
        return {**row, "body": json.loads(row["body"])}

    def get(self, mandate_id: str) -> Optional[dict]:
        row = self.db.one("SELECT * FROM mandates WHERE id=?", (mandate_id,))
        return self._row(row) if row else None

    def list(self) -> list[dict]:
        return [self._row(r) for r in self.db.query("SELECT * FROM mandates ORDER BY julianday(updated_at) DESC")]

    def insert_if_absent(self, row: dict) -> bool:
        if self.db.one("SELECT 1 AS x FROM mandates WHERE id=?", (row["id"],)):
            return False
        try:
            self._insert(row)
            return True
        except DuplicateError:
            return False

    def _insert(self, row: dict) -> None:
        self.db.execute(
            "INSERT INTO mandates(id,owner,status,version,created_at,updated_at,approved_by,approved_at,revoked_at,body) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (row["id"], row["owner"], row["status"], int(row["version"]), utc_iso(row["created_at"]),
             utc_iso(row["updated_at"]), row.get("approved_by"), utc_iso(row.get("approved_at")) if row.get("approved_at") else None,
             utc_iso(row.get("revoked_at")) if row.get("revoked_at") else None, _canon(row["body"])))

    def save(self, row: dict) -> None:
        """Идемпотентная запись строки мандата (insert или update по id)."""
        if self.db.one("SELECT 1 AS x FROM mandates WHERE id=?", (row["id"],)):
            self.db.execute(
                "UPDATE mandates SET owner=?,status=?,version=?,updated_at=?,approved_by=?,approved_at=?,revoked_at=?,body=? WHERE id=?",
                (row["owner"], row["status"], int(row["version"]), utc_iso(row["updated_at"]), row.get("approved_by"),
                 utc_iso(row.get("approved_at")) if row.get("approved_at") else None,
                 utc_iso(row.get("revoked_at")) if row.get("revoked_at") else None, _canon(row["body"]), row["id"]))
        else:
            self._insert(row)


class ApprovalRepository(_Base):
    @staticmethod
    def _task(row: dict) -> dict:
        out = dict(row)
        raw = out.get("intent")
        out["intent"] = json.loads(raw) if isinstance(raw, str) else (raw or {})
        return out

    def list_tasks(self) -> list[dict]:
        return [self._task(r) for r in self.db.query("SELECT * FROM approval_tasks ORDER BY julianday(created_at)")]

    def get_task(self, approval_id: str) -> Optional[dict]:
        row = self.db.one("SELECT * FROM approval_tasks WHERE approval_id=?", (approval_id,))
        return self._task(row) if row else None

    def has_tasks(self) -> bool:
        return self.db.one("SELECT 1 AS x FROM approval_tasks LIMIT 1") is not None

    def _insert(self, task: dict) -> None:
        values = tuple(_canon(task[k]) if isinstance(task.get(k), (dict, list)) else task.get(k) for k in TASK_TABLE_FIELDS)
        self.db.execute("INSERT INTO approval_tasks(" + ",".join(TASK_TABLE_FIELDS) + ") VALUES(" +
                        ",".join("?" * len(TASK_TABLE_FIELDS)) + ")", values)

    def insert_if_absent(self, task: dict) -> bool:
        if self.db.one("SELECT 1 AS x FROM approval_tasks WHERE task_id=?", (task["task_id"],)):
            return False
        try:
            self._insert(task)
            return True
        except DuplicateError:
            return False

    def insert_task(self, task: dict) -> None:
        self._insert(task)

    def update_task(self, task: dict) -> None:
        fields = ["approved_by", "approved_at", "consumed_at", "lease_owner", "lease_until",
                  "broker_ref", "unknown_since", "reason", "fencing_token", "status"]
        self.db.execute("UPDATE approval_tasks SET " + ",".join(f"{f}=?" for f in fields) + " WHERE task_id=?",
                        tuple(task.get(f) for f in fields) + (task["task_id"],))

    def transition(self, task_id: str, from_status: str, to_status: str, fields: Optional[dict] = None) -> bool:
        """CAS-переход: true только если строка всё ещё в from_status."""
        fields = dict(fields or {})
        sets = ["status=?"] + [f"{f}=?" for f in TASK_UPDATE_FIELDS if f in fields]
        params = [to_status] + [fields[f] for f in TASK_UPDATE_FIELDS if f in fields] + [task_id, from_status]
        cur = self.db.execute("UPDATE approval_tasks SET " + ",".join(sets) + " WHERE task_id=? AND status=?", params)
        return int(cur.rowcount or 0) == 1

    def list_log(self) -> list[dict]:
        return [{"seq": r["seq"], "prev": r["prev"], "hash": r["hash"], "data": json.loads(r["body"])}
                for r in self.db.query("SELECT seq,prev,hash,body FROM approval_log ORDER BY seq")]

    def append_chain(self, entry: dict) -> str:
        """Вставить запись approval_log; вызывающий держит цепочечный замок."""
        body = entry["data"]
        self.db.execute(
            "INSERT INTO approval_log(seq,approval_id,task_id,step,from_status,to_status,actor,ts,reason,fencing_token,prev,hash,body) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (entry["seq"], body["approval_id"], body["task_id"], body["step"], body.get("from"), body["to"],
             body["actor"], utc_iso(body["ts"]), body.get("reason"), body.get("fencing_token"),
             entry["prev"], entry["hash"], _canon(body)))
        return entry["hash"]


class ReservationRepository(_Base):
    """Резервы лимитов этапа 5. Переходы — CAS по статусу."""

    @staticmethod
    def _row(row: dict) -> dict:
        return dict(row)

    def get(self, reservation_id: str) -> Optional[dict]:
        row = self.db.one("SELECT * FROM reservations WHERE reservation_id=?", (reservation_id,))
        return self._row(row) if row else None

    def list(self, account_id: Optional[str] = None, status: Optional[str] = None) -> list[dict]:
        sql = "SELECT * FROM reservations"
        clauses, params = [], []
        if account_id is not None:
            clauses.append("account_id=?")
            params.append(account_id)
        if status is not None:
            clauses.append("status=?")
            params.append(status)
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        return [self._row(r) for r in self.db.query(sql + " ORDER BY julianday(created_at), reservation_id", params)]

    def _insert(self, row: dict) -> None:
        self.db.execute(
            "INSERT INTO reservations(reservation_id,approval_id,task_id,account_id,agent_id,symbol,side,quantity,notional,"
            "status,order_id,reason,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (row["reservation_id"], row.get("approval_id"), row.get("task_id"), row["account_id"], row["agent_id"],
             row["symbol"], row["side"], float(row["quantity"]), float(row["notional"]), row["status"],
             row.get("order_id"), row.get("reason"), utc_iso(row["expires_at"]), utc_iso(row["created_at"]),
             utc_iso(row["updated_at"])))

    def insert_if_absent(self, row: dict) -> bool:
        if self.db.one("SELECT 1 AS x FROM reservations WHERE reservation_id=?", (row["reservation_id"],)):
            return False
        try:
            self._insert(row)
            return True
        except DuplicateError:
            return False

    def transition(self, reservation_id: str, from_statuses, to_status: str, fields: Optional[dict] = None) -> bool:
        if isinstance(from_statuses, str):
            from_statuses = (from_statuses,)
        from_statuses = tuple(from_statuses)
        if not from_statuses:
            return False
        fields = dict(fields or {})
        sets = ["status=?"] + [f"{f}=?" for f in RESERVATION_UPDATE_FIELDS if f in fields]
        params = [to_status] + [utc_iso(fields[f]) if f == "updated_at" else fields[f]
                                for f in RESERVATION_UPDATE_FIELDS if f in fields]
        marks = ",".join("?" * len(from_statuses))
        params += [reservation_id, *from_statuses]
        cur = self.db.execute("UPDATE reservations SET " + ",".join(sets) +
                              f" WHERE reservation_id=? AND status IN ({marks})", params)
        return int(cur.rowcount or 0) == 1


class ReservationJournalRepository(_Base):
    """Append-only журнал переходов резерва; seq/prev/hash считает вызывающий."""

    def last(self) -> Optional[dict]:
        return self.db.one("SELECT * FROM reservation_journal ORDER BY seq DESC LIMIT 1")

    def list(self) -> list[dict]:
        return self.db.query("SELECT * FROM reservation_journal ORDER BY seq")

    def append(self, row: dict) -> None:
        self.db.execute(
            "INSERT INTO reservation_journal(" + ",".join(RESERVATION_JOURNAL_COLUMNS) + ") "
            "VALUES(" + ",".join("?" * len(RESERVATION_JOURNAL_COLUMNS)) + ")",
            tuple(row[name] for name in RESERVATION_JOURNAL_COLUMNS))


class BrokerFillRepository(_Base):
    """Исполнения брокера: PK (broker, account_id, fill_id) делает приём идемпотентным."""

    def get(self, broker: str, account_id: str, fill_id: str) -> Optional[dict]:
        return self.db.one("SELECT * FROM broker_fills WHERE broker=? AND account_id=? AND fill_id=?",
                           (broker, account_id, fill_id))

    def list(self, account_id: Optional[str] = None) -> list[dict]:
        if account_id is None:
            return self.db.query("SELECT * FROM broker_fills ORDER BY julianday(ts), broker, fill_id")
        return self.db.query("SELECT * FROM broker_fills WHERE account_id=? "
                             "ORDER BY julianday(ts), broker, fill_id", (account_id,))

    def insert_if_absent(self, row: dict) -> bool:
        if self.get(row["broker"], row["account_id"], row["fill_id"]) is not None:
            return False
        try:
            self.db.execute(
                "INSERT INTO broker_fills(" + ",".join(BROKER_FILL_COLUMNS) + ") "
                "VALUES(" + ",".join("?" * len(BROKER_FILL_COLUMNS)) + ")",
                tuple(row[name] for name in BROKER_FILL_COLUMNS))
            return True
        except DuplicateError:
            return False


class OrderRepository(_Base):
    """Проекция брокерских заявок этапа 5 (таблица orders)."""

    def get(self, order_id: str) -> Optional[dict]:
        return self.db.one("SELECT * FROM orders WHERE order_id=?", (order_id,))

    def get_by_idempotency_key(self, key: str) -> Optional[dict]:
        return self.db.one("SELECT * FROM orders WHERE idempotency_key=?", (key,))

    def get_by_broker_ref(self, broker_ref: str) -> Optional[dict]:
        return self.db.one("SELECT * FROM orders WHERE broker_ref=?", (broker_ref,))

    def list(self, account_id: Optional[str] = None, statuses: Optional[Iterable[str]] = None) -> list[dict]:
        sql = "SELECT * FROM orders"
        clauses, params = [], []
        if account_id is not None:
            clauses.append("account_id=?")
            params.append(account_id)
        if statuses:
            values = tuple(statuses)
            clauses.append("status IN (" + ",".join("?" * len(values)) + ")")
            params.extend(values)
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        return self.db.query(sql + " ORDER BY julianday(created_at), order_id", params)

    def insert_if_absent(self, row: dict) -> bool:
        if self.get(row["order_id"]) is not None:
            return False
        try:
            self.db.execute(
                "INSERT INTO orders(order_id,account_id,agent_id,symbol,side,quantity,order_type,limit_price,reference_price,"
                "idempotency_key,status,broker_ref,filled_qty,avg_price,fills,approval_id,task_id,reason,reservation_id,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (row["order_id"], row["account_id"], row.get("agent_id"), row["symbol"], row["side"],
                 float(row["quantity"]), row["order_type"], row.get("limit_price"), row.get("reference_price"),
                 row["idempotency_key"], row["status"], row.get("broker_ref"), float(row.get("filled_qty") or 0),
                 row.get("avg_price"), _canon(row.get("fills") or []), row.get("approval_id"), row.get("task_id"),
                 row.get("reason"), row.get("reservation_id"), utc_iso(row["created_at"]),
                 utc_iso(row["updated_at"])))
            return True
        except DuplicateError:
            return False

    def update(self, order_id: str, fields: dict) -> bool:
        fields = dict(fields)
        sets = [f"{f}=?" for f in ORDER_UPDATE_FIELDS if f in fields]
        if not sets:
            return False
        params = [_canon(fields[f]) if f == "fills" else
                  (utc_iso(fields[f]) if f == "updated_at" else fields[f])
                  for f in ORDER_UPDATE_FIELDS if f in fields]
        cur = self.db.execute("UPDATE orders SET " + ",".join(sets) + " WHERE order_id=?", (*params, order_id))
        return int(cur.rowcount or 0) == 1


class PortfolioRepository(_Base):
    """Снимки локальной проекции портфеля (таблица portfolio_snapshots)."""

    def latest(self, account_id: str) -> Optional[dict]:
        return self.db.one("SELECT * FROM portfolio_snapshots WHERE account_id=? ORDER BY version DESC LIMIT 1",
                           (account_id,))

    def list(self, account_id: str) -> list[dict]:
        return self.db.query("SELECT * FROM portfolio_snapshots WHERE account_id=? ORDER BY version", (account_id,))

    def save_snapshot(self, row: dict) -> None:
        self.db.execute(
            "INSERT INTO portfolio_snapshots(account_id,version,as_of,source,cash,equity,positions,stale) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (row["account_id"], int(row["version"]), utc_iso(row["as_of"]), row["source"], float(row["cash"]),
             float(row["equity"]), _canon(row["positions"]) if isinstance(row["positions"], (dict, list))
             else row["positions"], 1 if row.get("stale") else 0))


class ReconcileRepository(_Base):
    """Прогоны и находки сверки (reconcile_runs / reconcile_findings)."""

    def insert_run(self, row: dict) -> None:
        self.db.execute(
            "INSERT INTO reconcile_runs(run_id,account_id,started_at,finished_at,source,version,status,discrepancies,payload) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (row["run_id"], row["account_id"], utc_iso(row["started_at"]),
             utc_iso(row["finished_at"]) if row.get("finished_at") else None, row["source"], int(row["version"]),
             row["status"], int(row.get("discrepancies") or 0), _canon(row.get("payload") or {})))

    def insert_finding(self, row: dict) -> None:
        self.db.execute(
            "INSERT INTO reconcile_findings(finding_id,run_id,account_id,kind,symbol,expected,actual,details,created_at,resolved,severity) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (row["finding_id"], row["run_id"], row["account_id"], row["kind"], row.get("symbol"),
             row.get("expected"), row.get("actual"), _canon(row.get("details") or {}),
             utc_iso(row["created_at"]), 1 if row.get("resolved") else 0,
             str(row.get("severity") or "warning")))

    def findings(self, account_id: Optional[str] = None) -> list[dict]:
        if account_id is None:
            return self.db.query("SELECT * FROM reconcile_findings ORDER BY julianday(created_at), finding_id")
        return self.db.query("SELECT * FROM reconcile_findings WHERE account_id=? "
                             "ORDER BY julianday(created_at), finding_id", (account_id,))


class AutoStopBaselineRepository(_Base):
    """База стоимости на начало торговой сессии; все времена хранятся в UTC ISO."""

    def get(self, account_id: str, session_key: str) -> Optional[dict]:
        return self.db.one("SELECT * FROM auto_stop_baselines WHERE account_id=? AND session_key=?",
                           (account_id, session_key))

    def upsert(self, row: dict) -> None:
        self.db.execute(
            "INSERT INTO auto_stop_baselines(account_id,session_key,session_start_utc,day_start_equity,"
            "peak_equity,updated_at) VALUES(?,?,?,?,?,?) "
            "ON CONFLICT(account_id,session_key) DO UPDATE SET "
            "session_start_utc=excluded.session_start_utc, day_start_equity=excluded.day_start_equity, "
            "peak_equity=excluded.peak_equity, updated_at=excluded.updated_at",
            (row["account_id"], row["session_key"], utc_iso(row["session_start_utc"]),
             float(row["day_start_equity"]), float(row["peak_equity"]), utc_iso(row["updated_at"])))

    def list(self, account_id: Optional[str] = None) -> list[dict]:
        if account_id is None:
            return self.db.query("SELECT * FROM auto_stop_baselines ORDER BY session_key")
        return self.db.query("SELECT * FROM auto_stop_baselines WHERE account_id=? ORDER BY session_key",
                             (account_id,))


class ExternalCashFlowRepository(_Base):
    """Внешние пополнения/выводы: они исключаются из дневного PnL."""

    def add(self, row: dict) -> int:
        cur = self.db.execute(
            "INSERT INTO external_cash_flows(account_id,ts,amount,reason) VALUES(?,?,?,?)",
            (row["account_id"], utc_iso(row["ts"]), float(row["amount"]),
             str(row.get("reason") or "")))
        return int(cur.lastrowid or 0)

    def list(self, account_id: str) -> list[dict]:
        return self.db.query("SELECT * FROM external_cash_flows WHERE account_id=? "
                             "ORDER BY julianday(ts), id", (account_id,))

    def net_since(self, account_id: str, since, until=None) -> float:
        sql = ("SELECT COALESCE(SUM(amount),0) AS total FROM external_cash_flows "
               "WHERE account_id=? AND julianday(ts) >= julianday(?)")
        params = [account_id, utc_iso(since)]
        if until is not None:
            sql += " AND julianday(ts) <= julianday(?)"
            params.append(utc_iso(until))
        row = self.db.one(sql, tuple(params))
        return float(row["total"] if row else 0.0)


class AutoStopLatchRepository(_Base):
    """Latch автостопа: причина, актор и последние метрики; сброс — отдельной командой."""

    def get(self, account_id: str) -> Optional[dict]:
        row = self.db.one("SELECT * FROM auto_stop_latch WHERE account_id=?", (account_id,))
        if row is None:
            return None
        return {**row, "metrics": json.loads(row.get("metrics") or "{}")}

    def upsert(self, row: dict) -> None:
        self.db.execute(
            "INSERT INTO auto_stop_latch(account_id,latched,reason,actor,run_id,rule_id,updated_at,metrics) "
            "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET "
            "latched=excluded.latched, reason=excluded.reason, actor=excluded.actor, run_id=excluded.run_id, "
            "rule_id=excluded.rule_id, updated_at=excluded.updated_at, metrics=excluded.metrics",
            (row["account_id"], 1 if row.get("latched") else 0, str(row.get("reason") or ""),
             str(row.get("actor") or ""), str(row.get("run_id") or ""), str(row.get("rule_id") or ""),
             utc_iso(row["updated_at"]), json.dumps(row.get("metrics") or {}, ensure_ascii=False, sort_keys=True)))

    def clear(self, account_id: str, *, actor: str, reason: str, at) -> None:
        self.upsert({"account_id": account_id, "latched": False, "reason": reason, "actor": actor,
                     "updated_at": at})

