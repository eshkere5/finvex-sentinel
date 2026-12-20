"""Порты записи/наблюдения за вердиктами и порты этапа 5."""
from __future__ import annotations

from datetime import datetime
from typing import Optional, Protocol, runtime_checkable

from .portfolio import (
    Availability,
    BrokerAck,
    BrokerCancelResult,
    BrokerFill,
    BrokerOrder,
    BrokerOrderState,
    BrokerSnapshot,
    JournalVerification,
    PortfolioState,
    ReconcileResult,
    Reservation,
    ReservationJournalEntry,
    ReservationRequest,
    ReconcileFinding,
)


@runtime_checkable
class VerdictSink(Protocol):
    def append(self, verdict: dict) -> str:
        ...


@runtime_checkable
class VerdictObserver(Protocol):
    def on_verdict(self, verdict: dict, timing: dict) -> None:
        ...


@runtime_checkable
class PortfolioPort(Protocol):
    """Портфель и резервы; заявки брокеру не отправляет."""

    def snapshot(self, account_id: str) -> PortfolioState:
        ...

    def availability(self, account_id: str, agent_id: str, symbol: str, side: str) -> Availability:
        ...

    def reserve(self, request: ReservationRequest, *, actor: Optional[str] = None) -> Reservation:
        ...

    def get_reservation(self, reservation_id: str) -> Optional[Reservation]:
        ...

    def orders(self, account_id: Optional[str] = None) -> list[BrokerOrderState]:
        ...

    def list_reservations(self, account_id: Optional[str] = None,
                          status: Optional[str] = None) -> list[Reservation]:
        ...

    def consume(self, reservation_id: str, order_id: str, *, actor: str = "broker",
                reason: str = "order submitted") -> Reservation:
        ...

    def release(self, reservation_id: str, reason: str, *, actor: str = "system") -> Reservation:
        ...

    def journal_entries(self) -> list[ReservationJournalEntry]:
        ...

    def verify_journal(self) -> JournalVerification:
        ...

    def reconcile_projection(self, broker_snapshot: BrokerSnapshot, *,
                             extra_findings: tuple[ReconcileFinding, ...] = ()) -> ReconcileResult:
        ...


@runtime_checkable
class BrokerPort(Protocol):
    """Исполнение и чтение состояния у брокера; approval-статусы не меняет."""

    def submit(self, order: BrokerOrder) -> BrokerAck:
        ...

    def cancel(self, broker_ref: str) -> BrokerCancelResult:
        ...

    def order_status(self, broker_ref: str) -> BrokerOrderState:
        ...

    def order_by_id(self, order_id: str) -> Optional[BrokerOrderState]:
        ...

    def orders(self, account_id: str) -> list[BrokerOrderState]:
        ...

    def snapshot(self, account_id: str) -> BrokerSnapshot:
        ...

    def open_orders(self, account_id: str) -> list[BrokerOrderState]:
        ...

    def positions(self, account_id: str) -> PortfolioState:
        ...

    def fills(self, account_id: str, since: Optional[datetime] = None) -> list[BrokerFill]:
        ...
