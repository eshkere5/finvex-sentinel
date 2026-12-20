"""Корень композиции: собирает хранилища, проверки, порты и сервисы."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

from finvex.storage import Doc, open_database

from . import rules as R
from .agents import AgentStore
from .analytics import AnalyticsStore
from .approvals import ApprovalStore
from .check_loader import load_checks
from .context import ContextBuilder, PaperPortfolio
from .evidence import EvidenceStore
from .events import EventBus
from .ledger import Ledger
from .mandates import MandateStore
from .ports_impl import LedgerSink, MonitorBusObserver
from .services import GatewayServices
from .verify import Verifier
from finvex.storage.repositories import RuleLogRepository


@dataclass
class GatewayConfig:
    data_dir: Optional[str | Path] = None
    prices: object = None
    portfolio: object = None
    clock: Optional[Callable] = None
    executor: object = None
    execution_enabled: bool = False
    idempotency_ttl_s: Optional[float] = None


def build_gateway(config: GatewayConfig):
    from .gateway import Gateway
    return Gateway(config.data_dir, config.prices, config.portfolio, config.clock,
                   config.executor, config.execution_enabled, config.idempotency_ttl_s)


def compose_gateway(gw, prices, portfolio) -> None:
    db = open_database(gw.data_dir)
    gw.db = db
    gw.agents = AgentStore(gw.data_dir / "agents.json" if gw.data_dir else None, db=db)
    gw.ledger = Ledger(gw.data_dir / "ledger.jsonl" if gw.data_dir else None, db=db)
    gw.evidence = EvidenceStore(db, clock=gw.clock)
    gw.mandates = MandateStore(db, clock=gw.clock)
    gw.approvals = ApprovalStore(db, clock=gw.clock)
    from finvex.modules.registry import ModuleRegistry
    gw.modules = ModuleRegistry(gw.data_dir / "modules.json" if gw.data_dir else None, db=db)
    legacy_rules = gw.data_dir / "rules.json" if gw.data_dir else None
    gw.rules_path = Doc(db, "rules", legacy_rules) if db is not None else None
    gw.rule_log = RuleLogRepository(db) if db is not None else None
    gw._rule_log = gw.rule_log.list() if gw.rule_log is not None else []
    gw.rules = R.load_rules(gw.rules_path)
    gw.context = ContextBuilder(prices, portfolio or PaperPortfolio(), gw.clock)
    gw.analytics = AnalyticsStore(gw.data_dir / "analytics.json" if gw.data_dir else None, gw.clock, db=db)
    gw.verifier = Verifier(gw.context, gw.clock)
    gw.bus = EventBus()
    gw.checks = load_checks(gw)
    gw.sink = LedgerSink(gw.ledger)
    gw.observers = [MonitorBusObserver(gw)]
    gw.services = GatewayServices(gw)
    gw._reindex()
