"""C5: запрет sqlite3 и сырого SQL вне хранилища; время в БД — UTC ISO."""
import ast
from datetime import datetime
from pathlib import Path

from finvex.core.models import MSK

ROOT = Path(__file__).resolve().parent.parent / "finvex"
ALLOW_SQLITE = {"storage/db.py", "analysis/news/client.py", "analysis/news/feed_store.py",
                "analysis/news/risk_pipeline.py", "engine/experiment_logger.py", "engine/trade_journal.py"}


def test_sqlite3_only_in_storage_and_explicit_allowlist():
    bad = []
    for path in ROOT.rglob("*.py"):
        rel = path.relative_to(ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        imports = any(isinstance(n, ast.Import) and any(a.name == "sqlite3" for a in n.names)
                      or isinstance(n, ast.ImportFrom) and n.module == "sqlite3"
                      for n in ast.walk(tree))
        if imports and rel not in ALLOW_SQLITE:
            bad.append(rel)
    assert not bad, bad


def test_gateway_has_no_raw_sql_constructs():
    gateway = ROOT / "gateway"
    forbidden = ("INSERT OR IGNORE", "ON CONFLICT", "PRAGMA", "sqlite3.IntegrityError", "DELETE FROM", "UPDATE approval",
                 "INSERT INTO", "SELECT ", "db.execute", "db.query", "db.one")
    bad = []
    for path in gateway.glob("*.py"):
        text = path.read_text(encoding="utf-8")
        for token in forbidden:
            if token in text:
                bad.append((path.name, token))
    assert not bad, bad


def test_gateway_stores_emit_utc_iso(tmp_path):
    from finvex.gateway.context import PaperPortfolio
    from finvex.gateway.gateway import Gateway
    from finvex.gateway.prices import StaticPriceSource
    from finvex.storage.db import Database

    T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)
    db = Database(tmp_path / "t.db")
    try:
        gw = Gateway(tmp_path, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=lambda: T)
        ag, _ = gw.agents.create("utc-bot", "shadow")
        v = gw.propose(ag, {"symbol": "SBER", "side": "buy", "quantity": 1,
                            "rationale": "Вход по тренду, риск ограничен стопом", "confidence": 0.7})
        assert v["ts"].endswith("+00:00")
        snap = gw.evidence.get_snapshot(v["data_snapshot_id"])
        assert snap["created_at"].endswith("+00:00")
        m = gw.mandates.create("оператор", "utc", {"symbols": ["SBER"], "sides": ["buy"],
                                                  "max_quantity": 1, "valid_from": T.isoformat(),
                                                  "valid_until": "2026-12-31T23:59:00+03:00"})
        assert m["created_at"].endswith("+00:00")
        gw.db.close()
    finally:
        db.close()
