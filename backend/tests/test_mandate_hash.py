"""Стабильность structure_hash при добавлении необязательных полей."""
from datetime import datetime

from finvex.core.models import MSK
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.gateway import Gateway
from finvex.gateway.mandates import STRUCTURE_KEYS, digest, normalize_structure
from finvex.gateway.prices import StaticPriceSource

T = datetime(2026, 10, 21, 12, 0, tzinfo=MSK)
LEGACY = {
    "symbols": ["SBER"], "sides": ["buy"], "allowed_actions": ["place_order"],
    "max_quantity": 10, "max_notional": None, "max_orders_per_day": 5,
    "valid_from": "2026-10-21T12:00:00+03:00", "valid_until": "2026-12-31T23:59:00+03:00",
    "agents": [], "require_approval": False, "approval_mode": "operator",
    "windows": [], "conditions": [],
}


def test_structure_hash_same_without_drift_field():
    body = normalize_structure(LEGACY)
    assert body["max_price_drift_pct"] is None
    legacy_keys = [k for k in STRUCTURE_KEYS
                   if k not in ("max_price_drift_pct", "approval_above_notional")]
    expected = digest({k: body.get(k) for k in legacy_keys})

    gw = Gateway(None, StaticPriceSource(), PaperPortfolio(1_000_000, {"SBER": 300.0}), clock=lambda: T)
    without = gw.mandates.create("оператор", "legacy", dict(LEGACY))
    explicit_null = gw.mandates.create("оператор", "legacy-null", {**LEGACY, "max_price_drift_pct": None})
    assert without["structure_hash"] == expected
    assert explicit_null["structure_hash"] == expected
    assert without["structure_hash"] == explicit_null["structure_hash"]
