"""python -m finvex.storage info|export <папка> [--data data/gateway]

info    - версия схемы, проверка целостности SQLite и число записей.
export  - выгрузка в обычные файлы (документы JSON, журнал JSONL): резервная копия и возможность открыть данные без Finvex.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import Database


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="finvex.storage")
    ap.add_argument("cmd", choices=["info", "export"])
    ap.add_argument("dest", nargs="?", default="export")
    ap.add_argument("--data", default="data/gateway")
    a = ap.parse_args(argv)
    path = Path(a.data) / "finvex.db"
    if not path.is_file():
        print(f"БД не найдена: {path}", file=sys.stderr)
        return 2
    db = Database(path)
    if a.cmd == "info":
        counts = {t: db.one(f"SELECT COUNT(*) AS n FROM {t}")["n"] for t in ("docs", "ledger", "forecasts", "news_sources", "news_items")}
        print(json.dumps({**db.integrity(), "rows": counts}, ensure_ascii=False, indent=2))
        return 0
    out = Path(a.dest)
    out.mkdir(parents=True, exist_ok=True)
    for r in db.query("SELECT name, body FROM docs"):
        (out / f"{r['name']}.json").write_text(json.dumps(json.loads(r["body"]), ensure_ascii=False, indent=2), encoding="utf-8")
    with (out / "ledger.jsonl").open("w", encoding="utf-8") as f:
        for r in db.query("SELECT seq, prev, hash, data FROM ledger ORDER BY seq"):
            f.write(json.dumps({"seq": r["seq"], "prev": r["prev"], "data": json.loads(r["data"]), "hash": r["hash"]}, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n")
    print(f"выгружено в {out.resolve()} (agent_secrets.json содержит ключи: храните как пароль)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
