"""Преобразование core.contracts <-> models шлюза."""
from datetime import datetime

from finvex.core.contracts import Intent as ContractIntent, Verdict as ContractVerdict
from finvex.core.models import MSK
from finvex.gateway.contracts_adapter import (
    intent_to_contract, intent_to_model, verdict_to_contract, verdict_to_model,
)
from finvex.gateway.models import Check, Intent as ModelIntent, Verdict as ModelVerdict

T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)


def test_intent_roundtrip_common_fields():
    model = ModelIntent(client_id="c1", symbol="SBER", side="buy", quantity=3,
                        order_type="limit", limit_price=355.5, rationale="вход", confidence=0.6)
    contract = intent_to_contract(model)
    assert isinstance(contract, ContractIntent)
    back = intent_to_model(contract, client_id=model.client_id)
    assert (back.symbol, back.side, back.quantity, back.order_type, back.limit_price,
            back.rationale, back.confidence) == (model.symbol, model.side, model.quantity,
                                                model.order_type, model.limit_price,
                                                model.rationale, model.confidence)
    # потерянные при первом переходе поля восстанавливаются явно
    assert back.client_id == "c1" and back.action == "place_order"


def test_verdict_roundtrip_projection():
    model = ModelVerdict(id="vd_1", ts="2026-10-21T12:00:00+03:00", agent_id="ag_1",
                         agent_name="bot", mode="shadow", decision="revise",
                         intent={"symbol": "SBER"}, checks=[Check("max_order_value", "Сумма", "fail", "много", "block")],
                         reasons=["много"], codes=["max_order_value"], suggested_quantity=1.0)
    contract = verdict_to_contract(model)
    assert isinstance(contract, ContractVerdict)
    assert contract.decision == "revise" and contract.codes == ["max_order_value"]
    assert contract.checks[0]["rule_id"] == "max_order_value"
    back = verdict_to_model(contract, id=model.id, ts=model.ts, agent_id=model.agent_id,
                            agent_name=model.agent_name, mode=model.mode, intent=model.intent,
                            checks=model.checks)
    assert (back.decision, back.codes, back.reasons, back.executed) == (model.decision, model.codes,
                                                                       model.reasons, model.executed)
