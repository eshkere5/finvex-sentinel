"""SQLite-хранилище: документы (реестры и настройки), журнал решений с цепочкой хэшей, новости, история прогнозов.

Один процесс Finvex = одно подключение под блокировкой. Режим WAL допускает чтение другими программами (например, для выгрузок).
Прежние JSON-файлы не удаляются и не меняются: при первом чтении они однократно импортируются, дальше источник данных - БД.
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Iterator, Optional


class StorageError(OSError):
    """Ошибка хранилища. Наследует OSError: прежние обработчики «не удалось сохранить» продолжают работать."""


# Каждый элемент - миграция до версии i+1. Выпущенные менять нельзя: добавляется новая.
MIGRATIONS = [
    """
    CREATE TABLE docs (name TEXT PRIMARY KEY, body TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE ledger (seq INTEGER PRIMARY KEY, prev TEXT NOT NULL, hash TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE forecasts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, symbol TEXT NOT NULL, tf TEXT, made_at TEXT NOT NULL,
        valid_until TEXT, score REAL, payload TEXT NOT NULL);
    CREATE INDEX ix_forecasts_symbol ON forecasts(symbol, made_at);
    CREATE TABLE news_sources (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'rss',
        enabled INTEGER NOT NULL DEFAULT 1, poll_sec INTEGER NOT NULL DEFAULT 300, builtin INTEGER NOT NULL DEFAULT 0,
        last_fetch_at TEXT, last_status TEXT, last_error TEXT, last_count INTEGER NOT NULL DEFAULT 0,
        total_items INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE news_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, guid TEXT NOT NULL, url TEXT, title TEXT NOT NULL,
        body TEXT, published_at TEXT, fetched_at TEXT NOT NULL, text_hash TEXT NOT NULL, simhash TEXT NOT NULL,
        stage TEXT NOT NULL, dup_of INTEGER, ticker TEXT, relevance REAL, event_type TEXT, sentiment REAL, facts TEXT,
        gate_model TEXT, gate_at TEXT, analyst TEXT, analyst_model TEXT, analyst_at TEXT, pushed INTEGER NOT NULL DEFAULT 0,
        error TEXT, UNIQUE(source_id, guid));
    CREATE INDEX ix_news_stage ON news_items(stage, id);
    CREATE INDEX ix_news_hash ON news_items(text_hash);
    CREATE INDEX ix_news_time ON news_items(fetched_at);
    """,
    # v2: доказательства решений и мандаты. Снимки отделены от ledger,
    # чтобы журнал не раздувался, но вердикт оставался воспроизводимым.
    """
    CREATE TABLE policy_snapshots (
        hash TEXT PRIMARY KEY, engine_version TEXT NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE data_snapshots (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT,
        engine_version TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX ix_data_snapshots_expires ON data_snapshots(expires_at);
    CREATE TABLE mandates (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, approved_by TEXT, approved_at TEXT,
        revoked_at TEXT, body TEXT NOT NULL);
    CREATE INDEX ix_mandates_status ON mandates(status, updated_at);
    """,
    # v3: runtime согласований (этап 4). Задача на действие, шаги и append-only
    # журнал переходов с цепочкой хэшей; журнал связан с ledger через approval_id.
    """
    CREATE TABLE approval_tasks (
        task_id TEXT PRIMARY KEY, approval_id TEXT NOT NULL UNIQUE, verdict_id TEXT,
        action_id TEXT NOT NULL, agent_id TEXT NOT NULL, mandate_id TEXT, mandate_version INTEGER,
        params_hash TEXT NOT NULL, policy_hash TEXT NOT NULL, policy_version TEXT,
        mandate_structure_hash TEXT, directive_hash TEXT, data_snapshot_id TEXT,
        action_fingerprint TEXT NOT NULL, broker_idempotency_key TEXT NOT NULL,
        fencing_token INTEGER NOT NULL DEFAULT 0, intent TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
        approved_by TEXT, approved_at TEXT, consumed_at TEXT,
        lease_owner TEXT, lease_until TEXT, broker_ref TEXT, unknown_since TEXT, reason TEXT);
    CREATE UNIQUE INDEX ux_approval_action ON approval_tasks(action_id, action_fingerprint)
        WHERE status IN ('approved', 'executing', 'executed', 'unknown');
    CREATE INDEX ix_approval_status ON approval_tasks(status, created_at);
    CREATE INDEX ix_approval_agent ON approval_tasks(agent_id, created_at);
    CREATE TABLE approval_log (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, approval_id TEXT NOT NULL, task_id TEXT NOT NULL,
        step TEXT NOT NULL, from_status TEXT, to_status TEXT NOT NULL, actor TEXT NOT NULL,
        ts TEXT NOT NULL, reason TEXT, fencing_token INTEGER,
        prev TEXT NOT NULL, hash TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX ix_approval_log_approval ON approval_log(approval_id, seq);
    """,
    # v4: журнал переключений правил (kill_switch) с хэш-цепочкой и отпечатком токена/сессии.
    """
    CREATE TABLE rule_log (
        seq INTEGER PRIMARY KEY, rule TEXT NOT NULL, from_value TEXT, to_value TEXT,
        actor TEXT NOT NULL, fingerprint TEXT, ts TEXT NOT NULL,
        prev TEXT NOT NULL, hash TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX ix_rule_log_rule ON rule_log(rule, seq);
    """,
    # v5: этап 5, шаг 1 — резервы, проекция заявок, снимки портфеля и сверка.
    # Бизнес-код работает только через repositories; времена — UTC ISO.
    """
    CREATE TABLE reservations (
        reservation_id TEXT PRIMARY KEY, approval_id TEXT, task_id TEXT,
        account_id TEXT NOT NULL, agent_id TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL,
        quantity REAL NOT NULL, notional REAL NOT NULL, status TEXT NOT NULL,
        order_id TEXT, reason TEXT, expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX ix_reservations_account ON reservations(account_id, status);
    CREATE INDEX ix_reservations_expiry ON reservations(status, expires_at);
    CREATE TABLE orders (
        order_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, agent_id TEXT,
        symbol TEXT NOT NULL, side TEXT NOT NULL, quantity REAL NOT NULL,
        order_type TEXT NOT NULL, limit_price REAL, reference_price REAL,
        idempotency_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, broker_ref TEXT UNIQUE,
        filled_qty REAL NOT NULL DEFAULT 0, avg_price REAL, fills TEXT NOT NULL DEFAULT '[]',
        approval_id TEXT, task_id TEXT, reason TEXT, reservation_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX ix_orders_account_status ON orders(account_id, status);
    CREATE TABLE portfolio_snapshots (
        account_id TEXT NOT NULL, version INTEGER NOT NULL, as_of TEXT NOT NULL,
        source TEXT NOT NULL, cash REAL NOT NULL, equity REAL NOT NULL,
        positions TEXT NOT NULL, stale INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account_id, version));
    CREATE INDEX ix_portfolio_snapshots_account ON portfolio_snapshots(account_id, version);
    CREATE TABLE reconcile_runs (
        run_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, started_at TEXT NOT NULL,
        finished_at TEXT, source TEXT NOT NULL, version INTEGER NOT NULL,
        status TEXT NOT NULL, discrepancies INTEGER NOT NULL DEFAULT 0,
        payload TEXT NOT NULL DEFAULT '{}');
    CREATE INDEX ix_reconcile_runs_account ON reconcile_runs(account_id, started_at);
    CREATE TABLE reconcile_findings (
        finding_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, account_id TEXT NOT NULL,
        kind TEXT NOT NULL, symbol TEXT, expected TEXT, actual TEXT,
        details TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY(run_id) REFERENCES reconcile_runs(run_id));
    CREATE INDEX ix_reconcile_findings_account ON reconcile_findings(account_id, created_at);
    """,
    # v6: этап 5, шаг 2 — append-only журнал переходов резервов и защита от правок.
    """
    CREATE TABLE reservation_journal (
        seq INTEGER PRIMARY KEY,
        reservation_id TEXT NOT NULL,
        from_status TEXT NOT NULL,
        to_status TEXT NOT NULL,
        actor TEXT NOT NULL,
        reason TEXT NOT NULL,
        ts TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        entry_hash TEXT NOT NULL);
    CREATE INDEX ix_reservation_journal_reservation ON reservation_journal(reservation_id, seq);
    CREATE TRIGGER reservation_journal_no_update
        BEFORE UPDATE ON reservation_journal
        BEGIN SELECT RAISE(ABORT, 'reservation_journal is append-only'); END;
    CREATE TRIGGER reservation_journal_no_delete
        BEFORE DELETE ON reservation_journal
        BEGIN SELECT RAISE(ABORT, 'reservation_journal is append-only'); END;
    """,
    # v7: этап 5, шаг 3 — идемпотентная таблица исполнений брокера.
    """
    CREATE TABLE broker_fills (
        fill_id TEXT PRIMARY KEY,
        broker_ref TEXT,
        order_id TEXT,
        account_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        quantity REAL NOT NULL,
        price REAL NOT NULL,
        ts TEXT NOT NULL,
        source TEXT NOT NULL,
        received_at TEXT NOT NULL,
        applied INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX ix_broker_fills_order ON broker_fills(order_id);
    CREATE INDEX ix_broker_fills_account ON broker_fills(account_id, ts);
    """,
    # v8: ревью шага 3 — severity находок и PK исполнений (broker, account_id, fill_id).
    """
    ALTER TABLE reconcile_findings ADD COLUMN severity TEXT NOT NULL DEFAULT 'warning';
    ALTER TABLE broker_fills RENAME TO broker_fills_v7;
    DROP INDEX IF EXISTS ix_broker_fills_order;
    DROP INDEX IF EXISTS ix_broker_fills_account;
    CREATE TABLE broker_fills (
        broker TEXT NOT NULL,
        fill_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        broker_ref TEXT,
        order_id TEXT,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        quantity REAL NOT NULL,
        price REAL NOT NULL,
        ts TEXT NOT NULL,
        received_at TEXT NOT NULL,
        applied INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (broker, account_id, fill_id));
    INSERT INTO broker_fills(broker, fill_id, account_id, broker_ref, order_id, symbol, side,
                             quantity, price, ts, received_at, applied)
        SELECT source, fill_id, account_id, broker_ref, order_id, symbol, side,
               quantity, price, ts, received_at, applied
        FROM broker_fills_v7;
    DROP TABLE broker_fills_v7;
    CREATE INDEX ix_broker_fills_order ON broker_fills(order_id);
    CREATE INDEX ix_broker_fills_account ON broker_fills(account_id, ts);
    """,
    # v9: этап 5, шаг 4 — база стоимости на начало сессии и внешние потоки.
    """
    CREATE TABLE auto_stop_baselines (
        account_id TEXT NOT NULL,
        session_key TEXT NOT NULL,
        session_start_utc TEXT NOT NULL,
        day_start_equity REAL NOT NULL,
        peak_equity REAL NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (account_id, session_key));
    CREATE TABLE external_cash_flows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL,
        ts TEXT NOT NULL,
        amount REAL NOT NULL,
        reason TEXT NOT NULL DEFAULT '');
    CREATE INDEX ix_external_cash_flows_account ON external_cash_flows(account_id, ts);
    """,
    # v10: этап 5a — latch автостопа; сброс только явным подтверждением оператора.
    """
    CREATE TABLE auto_stop_latch (
        account_id TEXT PRIMARY KEY,
        latched INTEGER NOT NULL DEFAULT 0,
        reason TEXT NOT NULL DEFAULT '',
        actor TEXT NOT NULL DEFAULT '',
        run_id TEXT NOT NULL DEFAULT '',
        rule_id TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        metrics TEXT NOT NULL DEFAULT '{}');
    """,
]


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Database:
    def __init__(self, path: "str | Path") -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        new = not self.path.exists()
        self._lock = threading.RLock()
        self._depth = 0
        self._conn = sqlite3.connect(str(self.path), check_same_thread=False, isolation_level=None, timeout=15)
        self._conn.row_factory = sqlite3.Row
        for pragma in ("journal_mode=WAL", "synchronous=FULL", "foreign_keys=ON", "busy_timeout=15000"):
            self._conn.execute(f"PRAGMA {pragma}")
        self._migrate()
        if new:
            try:
                os.chmod(self.path, 0o600)       # в БД лежат ключи агентов
            except OSError:
                pass

    def _migrate(self) -> None:
        with self._lock:
            ver = self._conn.execute("PRAGMA user_version").fetchone()[0]
            if ver > len(MIGRATIONS):
                raise StorageError(f"БД создана более новой версией Finvex (схема {ver}, поддерживается {len(MIGRATIONS)})")
            for i in range(ver, len(MIGRATIONS)):
                self._conn.executescript("BEGIN;" + MIGRATIONS[i] + f"PRAGMA user_version={i + 1};COMMIT;")

    @property
    def schema_version(self) -> int:
        return len(MIGRATIONS)

    def execute(self, sql: str, params: Iterable = ()) -> sqlite3.Cursor:
        from finvex.utils.errors import DataIntegrityError, DuplicateError
        with self._lock:
            try:
                return self._conn.execute(sql, tuple(params))
            except sqlite3.IntegrityError as exc:
                name = str(getattr(exc, "sqlite_errorname", "") or "")
                code = getattr(exc, "sqlite_errorcode", None)
                if "UNIQUE" in name or "PRIMARYKEY" in name or code in (1555, 2067):
                    raise DuplicateError(str(exc)) from exc
                raise DataIntegrityError(str(exc)) from exc
            except sqlite3.Error as exc:
                raise StorageError(f"БД: {exc}") from exc

    def query(self, sql: str, params: Iterable = ()) -> "list[dict]":
        with self._lock:
            return [dict(r) for r in self.execute(sql, params).fetchall()]

    def one(self, sql: str, params: Iterable = ()) -> Optional[dict]:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """Вложенные вызовы входят во внешнюю транзакцию. Исключение откатывает всё."""
        with self._lock:
            outer = self._depth == 0
            if outer:
                self._conn.execute("BEGIN IMMEDIATE")
            self._depth += 1
            try:
                yield
            except BaseException:
                self._depth -= 1
                if outer:
                    self._conn.execute("ROLLBACK")
                raise
            else:
                self._depth -= 1
                if outer:
                    self._conn.execute("COMMIT")

    def get_meta(self, key: str) -> Optional[str]:
        row = self.one("SELECT value FROM meta WHERE key=?", (key,))
        return row["value"] if row else None

    def set_meta(self, key: str, value: str) -> None:
        self.execute("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))

    def integrity(self) -> dict:
        row = self.one("PRAGMA integrity_check")
        return {"ok": bool(row) and list(row.values())[0] == "ok", "schema": self.schema_version, "path": str(self.path)}

    def close(self) -> None:
        with self._lock:
            self._conn.close()


class Doc:
    """Один JSON-документ в таблице docs. Старый файл (legacy) однократно импортируется, сам файл не меняется."""

    def __init__(self, db: Database, name: str, legacy: "str | Path | None" = None) -> None:
        self.db, self.name = db, name
        self.legacy = Path(legacy) if legacy else None

    def read(self) -> Any:
        row = self.db.one("SELECT body FROM docs WHERE name=?", (self.name,))
        if row:
            return json.loads(row["body"])
        flag = f"imported:{self.name}"
        if self.legacy and self.legacy.is_file() and not self.db.get_meta(flag):
            try:
                data = json.loads(self.legacy.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return None      # битый старый файл не должен останавливать запуск
            with self.db.transaction():
                self.write(data)
                self.db.set_meta(flag, now_iso())
            return data
        return None

    def write(self, obj: Any) -> None:
        self.db.execute(
            "INSERT INTO docs(name,body,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET body=excluded.body, updated_at=excluded.updated_at",
            (self.name, json.dumps(obj, ensure_ascii=False), now_iso()))


def open_database(data_dir: "str | Path | None", name: str = "finvex.db") -> Optional[Database]:
    return Database(Path(data_dir) / name) if data_dir else None
