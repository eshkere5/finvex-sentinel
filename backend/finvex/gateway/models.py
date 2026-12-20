"""Типы шлюза: намерение агента, проверка, вердикт."""
from __future__ import annotations

import math
import re
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Optional

from .contracts import action_fingerprint, new_action_id, normalize_action, normalize_claims

SYMBOL_RE = re.compile(r"^[A-Z0-9_.\-]{1,24}$")


@dataclass
class Intent:
    """То, что агент хочет сделать. Это не заявка: заявкой она станет только после вердикта."""
    client_id: str
    symbol: str
    side: str
    quantity: float
    order_type: str = "market"
    limit_price: Optional[float] = None
    rationale: str = ""
    confidence: Optional[float] = None
    sources: list = field(default_factory=list)
    # Контракт v1: необязательные поля, старые клиенты могут их не присылать.
    task_id: str = ""
    action_id: str = ""
    mandate_id: str = ""
    idempotency_key: str = ""
    claims: list = field(default_factory=list)
    action: str = "place_order"

    @classmethod
    def from_dict(cls, d: dict) -> "Intent":
        if not isinstance(d, dict):
            raise ValueError("намерение должно быть объектом")
        action, source = normalize_action(d)
        symbol = str(source.get("symbol", "")).strip().upper()
        if not SYMBOL_RE.match(symbol):
            raise ValueError("некорректный тикер")
        side = str(source.get("side", "")).strip().lower()
        if side not in ("buy", "sell"):
            raise ValueError("side: buy или sell")
        try:
            qty = float(source.get("quantity"))
        except (TypeError, ValueError):
            raise ValueError("quantity должна быть числом")
        if not math.isfinite(qty) or qty <= 0:
            raise ValueError("quantity должна быть > 0")
        otype = str(source.get("order_type", "market")).strip().lower()
        if otype not in ("market", "limit"):
            raise ValueError("order_type: market или limit")
        lp = source.get("limit_price")
        if lp in ("", None):
            lp = None
        else:
            try:
                lp = float(lp)
            except (TypeError, ValueError):
                raise ValueError("limit_price должна быть числом")
            if not math.isfinite(lp) or lp <= 0:
                raise ValueError("limit_price должна быть > 0")
        if otype == "limit" and lp is None:
            raise ValueError("для limit нужен limit_price")
        conf = source.get("confidence")
        if conf in ("", None):
            conf = None
        else:
            try:
                conf = float(conf)
            except (TypeError, ValueError):
                raise ValueError("confidence должна быть числом")
            if not 0.0 <= conf <= 1.0:
                raise ValueError("confidence в диапазоне 0..1")
        srcs = source.get("sources") or []
        if not isinstance(srcs, list):
            raise ValueError("sources должен быть списком")
        client_id = str(source.get("client_id") or uuid.uuid4().hex[:12])[:64]
        idem = str(source.get("idempotency_key") or client_id)[:64]
        return cls(client_id=client_id, symbol=symbol, side=side,
                   quantity=qty, order_type=otype, limit_price=lp, rationale=str(source.get("rationale") or "")[:4000],
                   confidence=conf, sources=[str(s)[:200] for s in srcs[:10]],
                   task_id=str(source.get("task_id") or "")[:64],
                   action_id=str(source.get("action_id") or new_action_id())[:64],
                   mandate_id=str(source.get("mandate_id") or "")[:64],
                   idempotency_key=idem,
                   claims=normalize_claims(source.get("claims")),
                   action=action)

    def fingerprint(self) -> str:
        """Стабильный отпечаток исполняемой части действия для idempotency conflict."""
        return action_fingerprint(self.action, {
            "symbol": self.symbol, "side": self.side, "quantity": self.quantity,
            "order_type": self.order_type, "limit_price": self.limit_price,
        }, self.mandate_id)

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Check:
    rule_id: str
    name: str
    status: str            # pass | fail | warn | skip
    message: str
    severity: str = "block"  # block | revise
    suggested_quantity: Optional[float] = None
    retry_after: Optional[float] = None   # через сколько секунд повтор имеет смысл

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Verdict:
    id: str
    ts: str
    agent_id: str
    agent_name: str
    mode: str
    decision: str          # allow | deny | revise
    intent: dict
    checks: list
    reasons: list
    suggested_quantity: Optional[float] = None
    executed: bool = False
    execution_note: str = ""
    context: dict = field(default_factory=dict)
    codes: list = field(default_factory=list)      # rule_id нарушенных правил
    mandate_hash: str = ""                         # отпечаток правил на момент решения
    retry_after: Optional[float] = None
    agent_message: str = ""                        # понятное агенту пояснение
    ledger_hash: str = ""
    policy_version: str = ""
    policy_hash: str = ""
    mandate_structure_hash: str = ""
    directive_hash: str = ""
    data_snapshot_id: str = ""
    approval_id: str = ""
    task_id: str = ""
    reservation_id: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


def now_iso(dt: datetime) -> str:
    """Время в хранилище — только UTC ISO-строка."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")
