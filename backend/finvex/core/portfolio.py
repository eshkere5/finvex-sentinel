"""Доменные типы этапа 5: портфель, резервы, брокерские заявки.

Модуль не знает о storage, сети и конкретных брокерах: только значения и
ошибки, которыми обмениваются порты и адаптеры.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional


def as_utc(value: datetime) -> datetime:
    """Вернуть tz-aware UTC; naive-время трактуется как UTC."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def parse_utc(value: "str | datetime") -> datetime:
    """Разобрать ISO-время из репозитория и привести к UTC."""
    if isinstance(value, str):
        value = datetime.fromisoformat(value)
    return as_utc(value)


@dataclass(frozen=True, slots=True)
class PortfolioLimits:
    """Лимиты, которые адаптер знает для счёта.

    max_notional=None означает лимит по cash; max_position_qty задаётся только
    для инструментов с явным количественным лимитом.
    """
    max_notional: Optional[float] = None
    max_position_qty: dict[str, float] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class PortfolioState:
    account_id: str
    positions: dict[str, float]
    cash: float
    equity: float
    as_of: datetime
    source: str
    version: int
    stale: bool = False


@dataclass(frozen=True, slots=True)
class Availability:
    account_id: str
    agent_id: str
    symbol: str
    side: str
    available_quantity: float
    available_notional: float
    as_of: datetime
    source: str


@dataclass(frozen=True, slots=True)
class ReservationRequest:
    reservation_id: str
    account_id: str
    agent_id: str
    symbol: str
    side: str
    quantity: float
    expires_at: datetime
    notional: Optional[float] = None
    approval_id: Optional[str] = None
    task_id: Optional[str] = None


@dataclass(frozen=True, slots=True)
class Reservation:
    reservation_id: str
    account_id: str
    agent_id: str
    symbol: str
    side: str
    quantity: float
    notional: float
    status: str
    expires_at: datetime
    approval_id: Optional[str]
    task_id: Optional[str]
    order_id: Optional[str]
    reason: str
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class BrokerOrder:
    order_id: str
    account_id: str
    symbol: str
    side: str
    quantity: float
    idempotency_key: str
    order_type: str = "market"
    limit_price: Optional[float] = None
    reference_price: Optional[float] = None
    agent_id: Optional[str] = None
    approval_id: Optional[str] = None
    task_id: Optional[str] = None
    reservation_id: Optional[str] = None


@dataclass(frozen=True, slots=True)
class BrokerAck:
    order_id: str
    idempotency_key: str
    status: str
    broker_ref: Optional[str] = None
    reason: str = ""


@dataclass(frozen=True, slots=True)
class BrokerCancelResult:
    broker_ref: str
    status: str
    reason: str = ""


@dataclass(frozen=True, slots=True)
class BrokerFill:
    fill_id: str
    broker_ref: str
    order_id: str
    account_id: str
    symbol: str
    side: str
    quantity: float
    price: float
    ts: datetime


@dataclass(frozen=True, slots=True)
class BrokerOrderState:
    broker_ref: str
    order_id: str
    account_id: str
    symbol: str
    side: str
    quantity: float
    order_type: str
    limit_price: Optional[float]
    reference_price: Optional[float]
    status: str
    filled_qty: float
    avg_price: Optional[float]
    fills: tuple[BrokerFill, ...]
    created_at: datetime
    updated_at: datetime
    reason: str = ""
    reservation_id: Optional[str] = None


@dataclass(frozen=True, slots=True)
class BrokerSnapshot:
    account_id: str
    positions: dict[str, float]
    cash: float
    equity: float
    as_of: datetime
    source: str
    version: int
    open_orders: tuple[BrokerOrderState, ...] = ()
    stale: bool = False


@dataclass(frozen=True, slots=True)
class ReconcileFinding:
    finding_id: str
    account_id: str
    kind: str
    symbol: Optional[str]
    expected: Optional[str]
    actual: Optional[str]
    details: dict
    created_at: datetime
    severity: str = "warning"


@dataclass(frozen=True, slots=True)
class ReconcileResult:
    account_id: str
    as_of: datetime
    source: str
    version: int
    discrepancies: tuple[ReconcileFinding, ...] = ()
    updated_positions: dict[str, float] = field(default_factory=dict)
    cash: float = 0.0
    run_id: Optional[str] = None


@dataclass(frozen=True, slots=True)
class UnknownResolution:
    order_id: str
    broker_ref: str
    from_status: str
    to_status: str
    reservation_id: Optional[str] = None
    reservation_status: Optional[str] = None


@dataclass(frozen=True, slots=True)
class ReconcileCycleResult:
    account_id: str
    run_id: Optional[str]
    findings: tuple[ReconcileFinding, ...] = ()
    resolved_unknown: tuple[UnknownResolution, ...] = ()
    ingested_fills: tuple[str, ...] = ()
    duplicate_fills: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ReservationJournalEntry:
    """Запись append-only журнала переходов резерва."""
    seq: int
    reservation_id: str
    from_status: str
    to_status: str
    actor: str
    reason: str
    created_at: datetime
    prev_hash: str
    entry_hash: str


@dataclass(frozen=True, slots=True)
class JournalVerification:
    ok: bool
    checked: int
    head: str
    errors: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class HangingReservation:
    reservation_id: str
    kind: str
    status: str
    order_id: Optional[str] = None
    order_status: Optional[str] = None


@dataclass(frozen=True, slots=True)
class ReservationLifecycleReport:
    as_of: datetime
    expired_released: tuple[str, ...] = ()
    hanging_released: tuple[str, ...] = ()
    hanging: tuple[HangingReservation, ...] = ()
    skipped: tuple[str, ...] = ()
    errors: tuple[str, ...] = ()


@dataclass(slots=True)
class ReservationGate:
    """Opt-in gate для новых резервов; существующие резервы не меняет."""
    kill_switch: bool = False
    paused: bool = False
    agents_stopped: bool = False

    def blocked_reason(self) -> Optional[str]:
        if self.kill_switch:
            return "kill_switch"
        if self.agents_stopped:
            return "agents_stopped"
        if self.paused:
            return "paused"
        return None


class PortfolioError(Exception):
    """Базовая ошибка портфеля и резервов."""
    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code


class ReservationRejected(PortfolioError):
    """Операция reserve отклонена без частичного резерва."""


class ReservationNotFound(PortfolioError):
    """Резерв не найден."""


class ReservationConflict(PortfolioError):
    """Тот же reservation_id пришёл с другими параметрами."""


class StaleSnapshotError(PortfolioError):
    """Снимок брокера устарел или его версия регрессировала."""


def ensure_fresh_snapshot(snapshot: BrokerSnapshot, now: datetime, *,
                          max_age_s: float = 120.0, min_version: Optional[int] = None) -> None:
    """Fail-closed проверка версии/времени снимка; окно задаётся вызывающим."""
    if snapshot.stale:
        raise StaleSnapshotError("stale_snapshot", "брокер пометил снимок устаревшим")
    as_of = as_utc(snapshot.as_of)
    age = (as_utc(now) - as_of).total_seconds()
    if age > float(max_age_s):
        raise StaleSnapshotError("stale_snapshot",
                                 f"снимок старше окна допуска: {age:.1f}с > {max_age_s:g}с")
    if snapshot.version < 1 or (min_version is not None and snapshot.version < int(min_version)):
        raise StaleSnapshotError("stale_snapshot",
                                 f"версия снимка регрессировала: {snapshot.version} < {min_version}")


class BrokerError(Exception):
    """Ошибка брокерского адаптера с классификацией контракта."""
    KINDS = ("rejected", "transient", "unknown", "conflict")

    def __init__(self, kind: str, message: str = "", broker_ref: Optional[str] = None) -> None:
        if kind not in self.KINDS:
            raise ValueError(f"Неизвестный класс брокерской ошибки: {kind!r}")
        super().__init__(message or kind)
        self.kind = kind
        self.broker_ref = broker_ref
