"""C4: composition root, порты записи/наблюдения."""
from finvex.core.ports import VerdictObserver, VerdictSink
from finvex.gateway.composition import GatewayConfig, build_gateway
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.prices import StaticPriceSource


def _gw():
    return build_gateway(GatewayConfig(prices=StaticPriceSource(),
                                       portfolio=PaperPortfolio(1_000_000, {"SBER": 300.0})))


def test_composition_builds_stores_checks_services_ports():
    gw = _gw()
    assert gw.mandates is not None and gw.approvals is not None and gw.ledger is not None
    assert gw.checks.ids == ["rules", "mandate", "verify"]
    assert gw.services is not None and callable(gw.services.comply)
    assert isinstance(gw.sink, VerdictSink) and isinstance(gw.observers[0], VerdictObserver)


def test_guard_writes_through_sink_and_notifies_observer():
    gw = _gw()
    ag, _ = gw.agents.create("ports-bot", "shadow")

    appended, observed = [], []

    class Sink:
        def __init__(self, inner):
            self.inner = inner

        def append(self, verdict):
            appended.append(verdict["id"])
            return self.inner.append(verdict)

        def purge_agent(self, agent_id, ts):
            return self.inner.purge_agent(agent_id, ts)

    class Observer:
        def on_verdict(self, verdict, timing):
            observed.append((verdict["id"], verdict["decision"]))

    gw.sink = Sink(gw.sink)
    gw.observers = [Observer()]
    v = gw.propose(ag, {"symbol": "SBER", "side": "buy", "quantity": 1,
                        "rationale": "Вход по тренду, риск ограничен стопом", "confidence": 0.7})
    assert appended == [v["id"]]
    assert observed == [(v["id"], v["decision"])]
    assert gw.ledger.verify()["ok"]
