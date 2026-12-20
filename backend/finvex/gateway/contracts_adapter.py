"""Мост между контрактными типами core и моделями шлюза.

Пока модели шлюза богаче контракта (client_id, action, idempotency, checks),
поэтому преобразование одностороннее по общим полям, а обратное — с явными
обязательными аргументами. План объединения: сделать core.Intent единственным
источником, а models.Intent — тонкой обёрткой/алиасом.
"""
from __future__ import annotations

from finvex.core.contracts import Intent as ContractIntent, Verdict as ContractVerdict
from finvex.gateway.models import Intent as ModelIntent, Verdict as ModelVerdict


def intent_to_contract(model: ModelIntent) -> ContractIntent:
    return ContractIntent(symbol=model.symbol, side=model.side, quantity=model.quantity,
                          order_type=model.order_type, limit_price=model.limit_price,
                          rationale=model.rationale, confidence=model.confidence)


def intent_to_model(contract: ContractIntent, *, client_id: str, **extra) -> ModelIntent:
    return ModelIntent(client_id=client_id, symbol=contract.symbol, side=contract.side,
                       quantity=contract.quantity, order_type=contract.order_type,
                       limit_price=contract.limit_price, rationale=contract.rationale,
                       confidence=contract.confidence, **extra)


def verdict_to_contract(model: ModelVerdict) -> ContractVerdict:
    return ContractVerdict(decision=model.decision, codes=list(model.codes), reasons=list(model.reasons),
                           checks=[{"rule_id": c.rule_id, "name": c.name, "status": c.status,
                                    "message": c.message, "severity": c.severity} for c in model.checks],
                           suggested_quantity=model.suggested_quantity, executed=model.executed)


def verdict_to_model(contract: ContractVerdict, *, id: str, ts: str, agent_id: str, agent_name: str,
                     mode: str, intent: dict, checks: list) -> ModelVerdict:
    return ModelVerdict(id=id, ts=ts, agent_id=agent_id, agent_name=agent_name, mode=mode,
                        decision=contract.decision, intent=intent, checks=checks,
                        reasons=list(contract.reasons), suggested_quantity=contract.suggested_quantity,
                        executed=contract.executed, codes=list(contract.codes))
