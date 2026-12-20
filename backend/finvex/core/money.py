"""Decimal helpers for configured tick/lot arithmetic.

Runtime chooses quantity and notional in Decimal and rounds quantity down to a
whole asset lot before it reaches the stage-5 ports.  The legacy stage-5 port
types still accept floats for backward compatibility, so conversion happens only
at that boundary.
"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation, ROUND_FLOOR, ROUND_HALF_UP


def money(value, name: str = "money") -> Decimal:
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError(f"{name}: нужно десятичное число")
    if not result.is_finite():
        raise ValueError(f"{name}: должно быть конечным")
    return result


def positive(value, name: str = "money") -> Decimal:
    result = money(value, name)
    if result <= 0:
        raise ValueError(f"{name}: должно быть > 0")
    return result


def round_quantity(quantity, lot) -> Decimal:
    lot = positive(lot, "lot_size")
    return (money(quantity, "quantity") / lot).to_integral_value(rounding=ROUND_FLOOR) * lot


def round_price(price, tick) -> Decimal:
    tick = positive(tick, "tick_size")
    return (money(price, "price") / tick).to_integral_value(rounding=ROUND_HALF_UP) * tick
