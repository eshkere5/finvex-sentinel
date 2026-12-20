import json
import sqlite3

import pytest

from finvex.gateway.agents import AgentStore
from finvex.gateway.ledger import Ledger
from finvex.modules import ModuleRegistry
from finvex.storage import Database, Doc


def test_docs_roundtrip_and_schema_version(tmp_path):
    db = Database(tmp_path / "x.db")
    d = Doc(db, "a")
    assert d.read() is None
    d.write({"k": [1, 2, "я"]})
    assert Doc(db, "a").read() == {"k": [1, 2, "я"]}
    assert db.schema_version >= 3 and db.integrity()["ok"]


def test_legacy_json_imported_once_and_left_untouched(tmp_path):
    old = tmp_path / "rules.json"
    old.write_text(json.dumps({"x": 1}), encoding="utf-8")
    db = Database(tmp_path / "x.db")
    assert Doc(db, "rules", old).read() == {"x": 1}
    old.write_text(json.dumps({"x": 2}), encoding="utf-8")       # правка старого файла после импорта на БД не влияет
    assert Doc(db, "rules", old).read() == {"x": 1}
    assert json.loads(old.read_text(encoding="utf-8")) == {"x": 2}


def test_corrupt_legacy_file_does_not_stop_start(tmp_path):
    old = tmp_path / "agents.json"
    old.write_text("{not json", encoding="utf-8")
    assert AgentStore(old, db=Database(tmp_path / "x.db")).list() == []


def test_transaction_rolls_back_and_nests(tmp_path):
    db = Database(tmp_path / "x.db")
    with pytest.raises(RuntimeError):
        with db.transaction():
            Doc(db, "a").write(1)
            with db.transaction():
                Doc(db, "b").write(2)
            raise RuntimeError("boom")
    assert Doc(db, "a").read() is None and Doc(db, "b").read() is None


def test_newer_schema_is_refused(tmp_path):
    p = tmp_path / "x.db"
    Database(p).close()
    con = sqlite3.connect(p)
    con.execute("PRAGMA user_version=99")
    con.close()
    with pytest.raises(OSError):
        Database(p)


def test_ledger_in_db_chain_persist_purge_and_legacy_import(tmp_path):
    legacy = tmp_path / "ledger.jsonl"
    old = Ledger(legacy)
    old.append({"agent_id": "a", "n": 1})
    old.append({"agent_id": "b", "n": 2})
    head = old.verify()["head"]
    db = Database(tmp_path / "x.db")
    led = Ledger(legacy, db=db)
    assert len(led) == 2 and led.verify() == {"ok": True, "checked": 2, "head": head}      # хэши при импорте не изменились
    led.append({"agent_id": "a", "n": 3})
    assert Ledger(legacy, db=db).verify()["ok"] and len(Ledger(legacy, db=db)) == 3
    assert led.purge_agent("a", "2026-01-01T00:00:00") == 2
    again = Ledger(legacy, db=db)
    assert again.verify()["ok"] and again.rows()[-1]["data"]["kind"] == "purge"
    assert '"agent_id":"a"' not in "".join(r["data"] for r in db.query("SELECT data FROM ledger"))


def test_ledger_tamper_in_db_is_detected(tmp_path):
    db = Database(tmp_path / "x.db")
    led = Ledger(None, db=db)
    led.append({"d": "allow"})
    led.append({"d": "allow"})
    db.execute("UPDATE ledger SET data='{\"d\":\"deny\"}' WHERE seq=1")
    assert not Ledger(None, db=db).verify()["ok"]


def test_agents_and_modules_persist_in_db(tmp_path):
    db = Database(tmp_path / "x.db")
    st = AgentStore(tmp_path / "agents.json", db=db)
    ext, key = st.create("внешний")
    ag, _ = st.create("бот", api_key="test-key-not-secret", kind="llm", config={"system_prompt": "x" * 30})
    st2 = AgentStore(tmp_path / "agents.json", db=db)
    assert st2.get(ag.id) and st2.authenticate(key).id == ext.id and st2.secret(ag.id, "api_key") == "test-key-not-secret"
    assert not (tmp_path / "agents.json").exists() and not (tmp_path / "agent_secrets.json").exists()
    reg = ModuleRegistry(tmp_path / "modules.json", db=db)
    reg.set_enabled("comply", False)
    assert ModuleRegistry(tmp_path / "modules.json", db=db).is_enabled("comply") is False
