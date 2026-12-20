import json

from finvex.gateway.ledger import Ledger
from finvex.storage import Database, Doc
from finvex.storage.__main__ import main


def test_export_roundtrip_keeps_chain_valid(tmp_path, capsys):
    data = tmp_path / "gw"
    db = Database(data / "finvex.db")
    led = Ledger(None, db=db)
    led.append({"a": 1})
    led.append({"a": 2})
    Doc(db, "rules").write({"x": 1})
    assert main(["info", "--data", str(data)]) == 0
    assert json.loads(capsys.readouterr().out)["rows"]["ledger"] == 2
    assert main(["export", str(tmp_path / "out"), "--data", str(data)]) == 0
    assert json.loads((tmp_path / "out" / "rules.json").read_text(encoding="utf-8")) == {"x": 1}
    assert Ledger(tmp_path / "out" / "ledger.jsonl").verify()["ok"]      # выгрузка проходит проверку хэш-цепочки прежним кодом
    assert main(["info", "--data", str(tmp_path / "none")]) == 2
