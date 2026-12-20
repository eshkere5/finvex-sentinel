"""Сервисы отчётности/аудита/verify/monitor. Guard вызывает их через порты, не импортируя."""
from __future__ import annotations

import time

from .audit import build_audit
from .comply import build_comply, comply_csv
from .monitor import LEVEL, build_monitor
from .report import TITLES as RULE_TITLES, build_report
from .verify import VerifyError


class GatewayServices:
    def __init__(self, gateway) -> None:
        self.gw = gateway

    def monitor(self) -> dict:
        self.gw._need("monitor")
        return build_monitor(self.gw.list_verdicts(1000), RULE_TITLES)

    def verify(self, body: dict, agent: str = "") -> dict:
        self.gw._need("verify")
        if not isinstance(body, dict):
            from .gateway import GatewayError
            raise GatewayError("bad_request", "запрос должен быть объектом", 400)
        try:
            _t = time.perf_counter()
            res = self.gw.verifier.check(body.get("claims"), body.get("text", ""), body.get("tolerance_pct", 2.0), agent)
            ms = round((time.perf_counter() - _t) * 1000, 2)
            res = {**res, "timing_ms": {"verify": ms}}
            self.gw.bus.publish("verify", {"agent": agent or "интерфейс", "verdict": res["verdict"], "action": res["action"], "trust": res["trust_score"], "n": len(res["results"]),
                                           "message": res["agent_message"][:240], "timing_ms": {"verify": ms},
                                           "lines": [{"level": {"ok": "DEFAULT", "warn": "WARNING", "fail": "ERROR"}.get(res["verdict"], "DEFAULT"), "module": "verify", "tag": "VERIFY",
                                                      "text": f"{agent or 'интерфейс'}: проверено утверждений {len(res['results'])}, итог {res['verdict']}, действие {res['action']}."}]}, module="verify", ms=ms)
            return res
        except VerifyError as exc:
            from .gateway import GatewayError
            raise GatewayError("bad_verify", str(exc), 422)

    def ledger_audit(self) -> dict:
        self.gw._need("ledger")
        return build_audit(self.gw.ledger)

    def comply(self, days=None, agent_id: str = "") -> dict:
        self.gw._need("comply")
        return build_comply(self.gw.list_verdicts(1000), self.gw.rules, self.gw.ledger.verify(), self.gw.clock(),
                            self.gw._days(days), agent_id, executions=self.gw._approval_executions())

    def comply_csv(self, days=None, agent_id: str = "") -> str:
        self.gw._need("comply")
        return comply_csv(self.gw.list_verdicts(1000), self.gw.clock(), self.gw._days(days), agent_id)

    def report(self) -> dict:
        return build_report(self.gw._verdicts)
