"""Общие чистые функции этапа 5 для demo/paper адаптеров.

Здесь нет SQL, сети и sqlite3: только преобразование значений и расчёт
доступного лимита по позиции, открытым заявкам и held-резервам.
"""
from __future__ import annotations

import json
from datetime import datetime
from typing import Iterable, Mapping, Optional

from finvex.core.portfolio import (
    Availability,
    BrokerFill,
    BrokerOrderState,
    PortfolioLimits,
    PortfolioState,
    Reservation,
    ReservationRejected,
    ReservationRequest,
    as_utc,
    parse_utc,
)

EPS = 1e-9


def normalise_side(side: str) -> str:
    value = str(side).lower()
    if value not in ("buy", "sell"):
        raise ValueError(f"Неизвестная сторона заявки: {side!r}")
    return value


def normalise_order_type(order_type: str) -> str:
    value = str(order_type).lower()
    if value not in ("market", "limit"):
        raise ValueError(f"Неизвестный тип заявки: {order_type!r}")
    return value


def price_for(symbol: str, prices: Mapping[str, float]) -> Optional[float]:
    value = prices.get(symbol.upper())
    return float(value) if value is not None else None


def open_order_remaining(order: BrokerOrderState) -> float:
    return max(0.0, float(order.quantity) - float(order.filled_qty))


def apply_fill_values(positions: Mapping[str, float], cash: float, symbol: str, side: str,
                      quantity: float, price: float) -> tuple[dict[str, float], float]:
    """Применить исполнение к позициям и cash; одинаково для demo и paper."""
    side = normalise_side(side)
    symbol = symbol.upper()
    quantity = float(quantity)
    price = float(price)
    if quantity <= 0 or price <= 0:
        raise ValueError("Исполнение должно иметь quantity > 0 и price > 0")
    updated = {str(k).upper(): float(v) for k, v in positions.items()}
    if side == "buy":
        updated[symbol] = updated.get(symbol, 0.0) + quantity
        return updated, float(cash) - quantity * price
    updated[symbol] = updated.get(symbol, 0.0) - quantity
    return updated, float(cash) + quantity * price


def positions_value(positions: Mapping[str, float], prices: Mapping[str, float],
                    fallback_symbol: Optional[str] = None,
                    fallback_price: Optional[float] = None) -> float:
    value = 0.0
    for symbol, quantity in positions.items():
        price = price_for(symbol, prices)
        if price is None and fallback_symbol is not None and symbol.upper() == fallback_symbol.upper():
            price = fallback_price
        if price is not None:
            value += float(quantity) * float(price)
    return value


def compute_availability(
    *,
    account_id: str,
    agent_id: str,
    symbol: str,
    side: str,
    positions: Mapping[str, float],
    cash: float,
    reservations: Iterable[Reservation],
    open_orders: Iterable[BrokerOrderState],
    limits: PortfolioLimits,
    prices: Mapping[str, float],
    as_of: datetime,
    source: str,
) -> Availability:
    symbol = symbol.upper()
    side = normalise_side(side)
    price = price_for(symbol, prices)
    if price is None or price <= 0:
        return Availability(account_id=account_id, agent_id=agent_id, symbol=symbol, side=side,
                            available_quantity=0.0, available_notional=0.0,
                            as_of=as_utc(as_of), source=source)
    held = [r for r in reservations if r.status == "held" and r.account_id == account_id
            and r.symbol.upper() == symbol and r.side == side]
    active_orders = [o for o in open_orders if o.account_id == account_id
                     and o.symbol.upper() == symbol and o.side == side
                     and o.status in ("open", "partially_filled", "unknown")]
    held_qty = sum(float(r.quantity) for r in held)
    held_notional = sum(float(r.notional) for r in held)
    open_qty = sum(open_order_remaining(o) for o in active_orders)
    open_notional = 0.0
    for order in active_orders:
        reference = order.limit_price or order.reference_price or price or 0.0
        open_notional += open_order_remaining(order) * float(reference)
    position = float(positions.get(symbol, 0.0))

    if side == "buy":
        notional_cap = limits.max_notional if limits.max_notional is not None else float(cash)
        position_value = max(position, 0.0) * price if price is not None else 0.0
        available_notional = max(0.0, float(notional_cap) - position_value - held_notional - open_notional)
        position_cap = limits.max_position_qty.get(symbol)
        if position_cap is not None:
            available_quantity = max(0.0, float(position_cap) - max(position, 0.0) - held_qty - open_qty)
        else:
            available_quantity = available_notional / price
    else:
        available_quantity = max(0.0, position - held_qty - open_qty)
        available_notional = available_quantity * price

    return Availability(account_id=account_id, agent_id=agent_id, symbol=symbol, side=side,
                        available_quantity=available_quantity, available_notional=available_notional,
                        as_of=as_utc(as_of), source=source)


def request_key(request: ReservationRequest) -> tuple:
    return (request.account_id, request.agent_id, request.symbol.upper(),
            normalise_side(request.side), float(request.quantity),
            request.approval_id, request.task_id)


def required_notional(request: ReservationRequest, prices: Mapping[str, float]) -> float:
    """Посчитать notional по опорной цене порта и проверить вход как нижнюю границу."""
    price = price_for(request.symbol, prices)
    if price is None or price <= 0:
        raise ReservationRejected("no_price", f"Нет опорной цены для {request.symbol}: резерв отклонён")
    computed = float(request.quantity) * price
    if request.notional is not None and float(request.notional) + EPS < computed:
        raise ReservationRejected("understated_notional",
                                  f"notional в запросе меньше расчётного {computed}")
    return computed


def validate_reservation_request(request: ReservationRequest) -> None:
    if not request.reservation_id:
        raise ValueError("reservation_id обязателен")
    if not request.account_id or not request.agent_id:
        raise ValueError("account_id и agent_id обязательны")
    if not request.symbol:
        raise ValueError("symbol обязателен")
    normalise_side(request.side)
    if float(request.quantity) <= 0:
        raise ValueError("quantity должна быть > 0")
    if request.notional is not None and float(request.notional) < 0:
        raise ValueError("notional не может быть отрицательным")
    if not request.approval_id and not request.task_id:
        raise ValueError("нужен approval_id или task_id")


def existing_request_matches(existing: Reservation, request: ReservationRequest) -> bool:
    return (existing.account_id == request.account_id and existing.agent_id == request.agent_id
            and existing.symbol.upper() == request.symbol.upper()
            and existing.side == normalise_side(request.side)
            and abs(existing.quantity - float(request.quantity)) <= EPS
            and existing.approval_id == request.approval_id
            and existing.task_id == request.task_id)


def reservation_from_row(row: dict) -> Reservation:
    return Reservation(
        reservation_id=row["reservation_id"], account_id=row["account_id"], agent_id=row["agent_id"],
        symbol=row["symbol"], side=row["side"], quantity=float(row["quantity"]),
        notional=float(row["notional"]), status=row["status"], expires_at=parse_utc(row["expires_at"]),
        approval_id=row.get("approval_id"), task_id=row.get("task_id"), order_id=row.get("order_id"),
        reason=row.get("reason") or "", created_at=parse_utc(row["created_at"]),
        updated_at=parse_utc(row["updated_at"]),
    )


def reservation_row(reservation: Reservation) -> dict:
    return {
        "reservation_id": reservation.reservation_id, "account_id": reservation.account_id,
        "agent_id": reservation.agent_id, "symbol": reservation.symbol, "side": reservation.side,
        "quantity": reservation.quantity, "notional": reservation.notional, "status": reservation.status,
        "expires_at": reservation.expires_at, "approval_id": reservation.approval_id,
        "task_id": reservation.task_id, "order_id": reservation.order_id, "reason": reservation.reason,
        "created_at": reservation.created_at, "updated_at": reservation.updated_at,
    }


def fill_from_dict(data: dict) -> BrokerFill:
    return BrokerFill(
        fill_id=data["fill_id"], broker_ref=data["broker_ref"], order_id=data["order_id"],
        account_id=data["account_id"], symbol=data["symbol"], side=data["side"],
        quantity=float(data["quantity"]), price=float(data["price"]), ts=parse_utc(data["ts"]),
    )


def fill_to_dict(fill: BrokerFill) -> dict:
    return {"fill_id": fill.fill_id, "broker_ref": fill.broker_ref, "order_id": fill.order_id,
            "account_id": fill.account_id, "symbol": fill.symbol, "side": fill.side,
            "quantity": float(fill.quantity), "price": float(fill.price),
            "ts": as_utc(fill.ts).isoformat(timespec="seconds")}


def broker_fill_row(fill: BrokerFill, *, broker: str, received_at: datetime,
                    applied: bool = True) -> dict:
    return {
        "broker": broker, "account_id": fill.account_id, "fill_id": fill.fill_id,
        "broker_ref": fill.broker_ref, "order_id": fill.order_id,
        "symbol": fill.symbol.upper(), "side": fill.side,
        "quantity": float(fill.quantity), "price": float(fill.price),
        "ts": as_utc(fill.ts).isoformat(timespec="seconds"),
        "received_at": as_utc(received_at).isoformat(timespec="seconds"),
        "applied": 1 if applied else 0,
    }


def order_state_from_row(row: dict) -> BrokerOrderState:
    raw_fills = row.get("fills") or "[]"
    fills = tuple(fill_from_dict(x) for x in (json.loads(raw_fills) if isinstance(raw_fills, str) else raw_fills))
    return BrokerOrderState(
        broker_ref=row["broker_ref"] or "", order_id=row["order_id"], account_id=row["account_id"],
        symbol=row["symbol"], side=row["side"], quantity=float(row["quantity"]),
        order_type=row["order_type"], limit_price=row.get("limit_price"),
        reference_price=row.get("reference_price"), status=row["status"],
        filled_qty=float(row.get("filled_qty") or 0), avg_price=row.get("avg_price"), fills=fills,
        created_at=parse_utc(row["created_at"]), updated_at=parse_utc(row["updated_at"]),
        reason=row.get("reason") or "", reservation_id=row.get("reservation_id"),
    )


def order_row(order, *, status: str, broker_ref: str, now: datetime) -> dict:
    return {
        "order_id": order.order_id, "account_id": order.account_id, "agent_id": order.agent_id,
        "symbol": order.symbol.upper(), "side": order.side, "quantity": float(order.quantity),
        "order_type": order.order_type,
        "limit_price": float(order.limit_price) if order.limit_price is not None else None,
        "reference_price": float(order.reference_price) if order.reference_price is not None else None,
        "idempotency_key": order.idempotency_key,
        "status": status, "broker_ref": broker_ref, "filled_qty": 0.0, "avg_price": None,
        "fills": [], "approval_id": order.approval_id, "task_id": order.task_id,
        "reason": "", "reservation_id": order.reservation_id, "created_at": now, "updated_at": now,
    }


def portfolio_state_from_row(row: dict) -> PortfolioState:
    positions = row.get("positions") or "{}"
    if isinstance(positions, str):
        positions = json.loads(positions)
    return PortfolioState(
        account_id=row["account_id"], positions={k: float(v) for k, v in positions.items()},
        cash=float(row["cash"]), equity=float(row["equity"]), as_of=parse_utc(row["as_of"]),
        source=row["source"], version=int(row["version"]), stale=bool(row.get("stale")),
    )
