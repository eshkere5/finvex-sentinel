"""Stage 5a runtime wiring: configured universe, reserves, execution gate and operators.

This module is the composition layer used by the gateway factory.  It deliberately
keeps broker adapters behind the stage-5 ports: no real broker is started by default
and the configured assets use demo, paper or real-fake adapters.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field, is_dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Mapping, Optional

from finvex.core.portfolio import ReservationGate, ReservationRejected, ReservationRequest, as_utc
from finvex.core.universe import AssetConfig, Universe, load_universe
from finvex.execution.broker_demo import DemoBrokerAdapter
from finvex.execution.broker_paper import PaperBrokerAdapter
from finvex.execution.broker_real_fake import RealFakeBrokerAdapter
from finvex.execution.portfolio_demo import DemoPortfolioAdapter
from finvex.execution.portfolio_paper import PaperPortfolioAdapter
from finvex.execution.reconciliation import ReconciliationService
from finvex.execution.reservation_lifecycle import ReservationLifecycle
from finvex.gateway.autostop import AutoStopService
from finvex.gateway.stop_all import StopAllAgentsService
from finvex.storage.repositories import ReconcileRepository


@dataclass
class AssetRuntime:
    asset: AssetConfig
    portfolio: object
    broker: object
    gate: ReservationGate
    auto_stop: AutoStopService
    reconcile: ReconciliationService
    lifecycle: ReservationLifecycle
    last_reconcile: object = None
    last_lifecycle: object = None

    @property
    def account_id(self) -> str:
        return self.asset.account_id

    @property
    def symbol(self) -> str:
        return self.asset.symbol


class RuntimeExecutionBlocked(RuntimeError):
    def __init__(self, reason: str, message: str = "") -> None:
        super().__init__(message or reason)
        self.reason = reason


def _plain(value):
    if is_dataclass(value):
        return _plain(asdict(value))
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, dict):
        return {str(k): _plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_plain(v) for v in value]
    return value


@dataclass
class Stage5Runtime:
    gateway: object
    universe: Universe
    gate: ReservationGate
    assets: tuple[AssetRuntime, ...]
    reservation_ttl_s: float = 300.0
    _prices: dict = field(default_factory=dict)
    _pending: dict = field(default_factory=dict)

    def asset(self, symbol: str) -> Optional[AssetRuntime]:
        wanted = str(symbol or "").upper()
        return next((a for a in self.assets if a.symbol.upper() == wanted), None)

    def asset_by_account(self, account_id: str) -> Optional[AssetRuntime]:
        return next((a for a in self.assets if a.account_id == account_id), None)

    def enabled(self) -> bool:
        return bool(self.assets)

    def _now(self) -> datetime:
        return as_utc(self.gateway.clock())

    def sync_gate(self) -> None:
        kill = bool((self.gateway.rules.get("kill_switch") or {}).get("enabled"))
        self.gate.kill_switch = kill

    def execution_block_reason(self, *, symbol: Optional[str] = None, agent_id: Optional[str] = None) -> str:
        self.sync_gate()
        blocked = self.gate.blocked_reason()
        if blocked:
            return str(blocked)
        if symbol is not None:
            runtime = self.asset(symbol)
            if runtime is None:
                return "unknown_asset"
            if not runtime.asset.is_open(self._now()):
                return "outside_session"
        return ""

    def _price_for(self, asset: AssetConfig) -> Optional[Decimal]:
        price = self._prices.get(asset.symbol)
        if price is None and asset.reference_price is not None:
            price = asset.reference_price
        return Decimal(str(price)) if price is not None else None

    def set_price(self, symbol: str, price) -> None:
        asset = self.asset(symbol)
        if asset is None:
            raise KeyError(symbol)
        value = Decimal(str(price))
        if value <= 0:
            raise ValueError("price must be > 0")
        self._prices[asset.symbol] = value
        self.asset(symbol).portfolio._prices[asset.symbol] = float(value)

    def reserve_for_intent(self, ag, intent, verdict, *, approval_id: Optional[str] = None,
                           task_id: Optional[str] = None):
        runtime = self.asset(str(intent.symbol))
        if runtime is None:
            raise ReservationRejected("unknown_asset", f"актив {intent.symbol} не входит в universe")
        if not runtime.asset.is_open(self._now()):
            raise ReservationRejected("outside_session", f"вне сессии: {intent.symbol}")
        price = self._price_for(runtime.asset)
        if price is None:
            raise ReservationRejected("no_price", f"нет цены для {intent.symbol}: резерв отклонён")
        quantity = runtime.asset.round_quantity(intent.quantity)
        if quantity <= 0:
            raise ReservationRejected("lot_rounding", f"количество меньше лота {runtime.asset.lot_size}")
        reservation_id = f"rsv:{verdict.id}"
        if not approval_id and not task_id:
            task_id = verdict.id
        expires = self._now() + timedelta(seconds=float(self.reservation_ttl_s))
        request = ReservationRequest(
            reservation_id=reservation_id, account_id=runtime.account_id,
            agent_id=ag.id, symbol=runtime.symbol, side=str(intent.side).lower(),
            quantity=quantity, expires_at=expires,
            notional=quantity * runtime.asset.round_price(price),
            approval_id=approval_id, task_id=task_id,
        )
        reservation = runtime.portfolio.reserve(request, actor=f"agent:{ag.id}")
        verdict.reservation_id = reservation.reservation_id
        self._pending[reservation.reservation_id] = runtime
        return reservation

    def _reservation_for_approval(self, approval_id: str) -> tuple[Optional[object], Optional[AssetRuntime]]:
        for runtime in self.assets:
            for row in runtime.portfolio.list_reservations(runtime.account_id):
                if str(getattr(row, "approval_id", "") or "") == approval_id:
                    return row, runtime
        return None, None

    def _reservation_for_verdict(self, verdict_id: str) -> tuple[Optional[object], Optional[AssetRuntime]]:
        for runtime in self.assets:
            row = runtime.portfolio.get_reservation(f"rsv:{verdict_id}")
            if row is not None and getattr(row, "account_id", runtime.account_id) == runtime.account_id:
                return row, runtime
        return None, None

    def _order_for(self, runtime: AssetRuntime, intent: dict, *, order_id: str, idempotency_key: str,
                   reservation_id: str, agent_id: Optional[str], approval_id: Optional[str]) -> object:
        from finvex.core.portfolio import BrokerOrder

        price = self._price_for(runtime.asset)
        return BrokerOrder(
            order_id=order_id, account_id=runtime.account_id, symbol=runtime.symbol,
            side=str(intent.get("side") or "").lower(),
            quantity=runtime.asset.round_quantity(intent.get("quantity") or 0),
            idempotency_key=idempotency_key,
            order_type=str(intent.get("order_type") or "market").lower(),
            limit_price=Decimal(str(intent.get("limit_price"))) if intent.get("limit_price") is not None else None,
            reference_price=price, agent_id=agent_id, approval_id=approval_id,
            task_id=str(intent.get("task_id") or "") or None, reservation_id=reservation_id,
        )

    def execute_direct(self, ag, verdict, intent):
        reservation, runtime = self._reservation_for_verdict(verdict.id)
        if runtime is None or reservation is None:
            raise RuntimeExecutionBlocked("reservation_missing", "для прямого исполнения нет резерва")
        blocked = self.execution_block_reason(symbol=runtime.symbol, agent_id=ag.id)
        if blocked:
            raise RuntimeExecutionBlocked(blocked, f"исполнение заблокировано: {blocked}")
        order = self._order_for(runtime, intent.to_dict(), order_id=f"ord:{verdict.id}",
                                idempotency_key=f"verdict:{verdict.id}",
                                reservation_id=reservation.reservation_id, agent_id=ag.id, approval_id=None)
        return runtime.broker.submit(order)

    def submit_approved(self, task: dict):
        approval_id = str(task.get("approval_id") or "")
        intent = dict(task.get("intent") or {})
        reservation, runtime = self._reservation_for_approval(approval_id)
        if runtime is None or reservation is None:
            raise RuntimeExecutionBlocked("reservation_missing", "для задачи нет резерва")
        blocked = self.execution_block_reason(symbol=runtime.symbol, agent_id=task.get("agent_id"))
        if blocked:
            raise RuntimeExecutionBlocked(blocked, f"исполнение заблокировано: {blocked}")
        order = self._order_for(runtime, intent, order_id=f"ord:{approval_id}",
                                idempotency_key=f"approval:{approval_id}",
                                reservation_id=reservation.reservation_id,
                                agent_id=task.get("agent_id"), approval_id=approval_id)
        return runtime.broker.submit(order)

    def release_for_approval(self, approval_id: str, *, reason: str, actor: str = "система") -> list[str]:
        released = []
        for runtime in self.assets:
            for row in runtime.portfolio.list_reservations(runtime.account_id):
                if str(getattr(row, "approval_id", "") or "") != approval_id:
                    continue
                if getattr(row, "status", "") in ("held", "consumed"):
                    try:
                        runtime.portfolio.release(row.reservation_id, reason, actor=actor)
                        released.append(row.reservation_id)
                    except Exception:
                        pass
        return released

    def _snapshot_for_autostop(self, account_id: str):
        runtime = self.asset_by_account(account_id)
        if runtime is None:
            raise KeyError(account_id)
        if runtime.reconcile.last_snapshot is not None:
            return runtime.reconcile.last_snapshot
        return runtime.broker.snapshot(account_id)

    def reconcile(self, account_id: Optional[str] = None) -> list[dict]:
        out = []
        for runtime in self.assets:
            if account_id and runtime.account_id != account_id:
                continue
            result = runtime.reconcile.run(runtime.account_id)
            runtime.last_reconcile = result
            approval_updates = []
            for resolution in result.resolved_unknown:
                order_id = str(getattr(resolution, "order_id", "") or "")
                if not order_id.startswith("ord:"):
                    continue
                approval_id = order_id[4:]
                try:
                    card = self.gateway.approvals.get(approval_id)
                    if not card or card.get("status") != "unknown":
                        continue
                    target = "executed" if str(resolution.to_status) in ("filled", "executed") else "failed"
                    self.gateway.reconcile_approval(
                        approval_id, target, actor="система",
                        reason="runtime reconciliation: unknown разрешён по снимку брокера",
                        broker_ref=str(getattr(resolution, "broker_ref", "") or ""),
                        without_broker_confirmation=not bool(getattr(resolution, "broker_ref", "")),
                    )
                    approval_updates.append({"approval_id": approval_id, "status": target})
                except Exception as exc:
                    approval_updates.append({"approval_id": approval_id, "error": str(exc)[:120]})
            out.append({"account_id": runtime.account_id,
                        "findings": [f.kind for f in result.findings],
                        "resolved": len(result.resolved_unknown),
                        "ingested_fills": len(result.ingested_fills),
                        "duplicate_fills": len(result.duplicate_fills),
                        "approval_updates": approval_updates})
        self._resolve_unknown_approvals()
        return out

    def _resolve_unknown_approvals(self) -> list[dict]:
        """Map terminal broker state back to gateway approval unknown (real-fake shared DB)."""
        updates = []
        for card in self.gateway.approvals.list("unknown", 500):
            approval_id = str(card.get("approval_id") or "")
            symbol = str((card.get("intent") or {}).get("symbol") or "")
            runtime = self.asset(symbol)
            if runtime is None:
                continue
            state = runtime.broker.order_by_id(f"ord:{approval_id}")
            if state is None:
                continue
            if state.status == "filled":
                target = "executed"
            elif state.status in ("rejected", "failed", "cancelled", "expired"):
                target = "failed"
            else:
                continue
            try:
                self.gateway.reconcile_approval(
                    approval_id, target, actor="система",
                    reason="runtime reconciliation: unknown разрешён по снимку брокера",
                    broker_ref=str(state.broker_ref or ""), without_broker_confirmation=not bool(state.broker_ref))
                updates.append({"approval_id": approval_id, "status": target})
            except Exception as exc:
                updates.append({"approval_id": approval_id, "error": str(exc)[:120]})
        return updates

    def release_terminal_reservations(self) -> list[str]:
        """Release reservations whose approval is already denied/cancelled/expired/failed."""
        released = []
        for runtime in self.assets:
            for row in runtime.portfolio.list_reservations(runtime.account_id):
                approval_id = str(getattr(row, "approval_id", "") or "")
                if not approval_id or getattr(row, "status", "") not in ("held", "consumed"):
                    continue
                try:
                    card = self.gateway.approvals.get(approval_id)
                except Exception:
                    card = None
                if not card or card.get("status") not in ("denied", "cancelled", "expired", "failed"):
                    continue
                try:
                    runtime.portfolio.release(row.reservation_id, f"approval {card.get('status')}",
                                              actor="система")
                    released.append(row.reservation_id)
                except Exception:
                    pass
        return released

    def sweep(self) -> list[dict]:
        self.release_terminal_reservations()
        out = []
        for runtime in self.assets:
            report = runtime.lifecycle.sweep()
            runtime.last_lifecycle = report
            out.append({"account_id": runtime.account_id, "report": _plain(report)})
        return out

    def evaluate_autostop(self, account_id: Optional[str] = None) -> list[dict]:
        out = []
        for runtime in self.assets:
            if account_id and runtime.account_id != account_id:
                continue
            report = runtime.auto_stop.evaluate()
            out.append({"account_id": runtime.account_id, "report": _plain(report)})
        return out

    def reset_latch(self, *, actor: str, reason: str, confirm: bool = False,
                    account_id: Optional[str] = None) -> list[dict]:
        out = []
        for runtime in self.assets:
            if account_id and runtime.account_id != account_id:
                continue
            out.append(runtime.auto_stop.reset_latch(actor=actor, reason=reason, confirm=confirm))
        return out

    def latch_state(self) -> list[dict]:
        return [_plain(runtime.auto_stop.latch_state()) for runtime in self.assets]

    def stop_all(self, reason: str = "остановка всех агентов", *, policy: str = "open_only",
                 actor: str = "оператор", set_kill_switch: bool = True,
                 revoke_agents: bool = True, cancel_pending_approvals: bool = True) -> dict:
        reports = []
        for index, runtime in enumerate(self.assets):
            service = StopAllAgentsService(
                self.gateway, runtime.broker, self.gate, account_id=runtime.account_id,
                portfolio=runtime.portfolio, clock=self.gateway.clock, actor=actor,
            )
            reports.append(service.stop(
                reason, policy=policy, set_kill_switch=set_kill_switch and index == 0,
                revoke_agents=revoke_agents and index == 0,
                cancel_pending_approvals=cancel_pending_approvals and index == 0,
                fingerprint=f"stop-all:{runtime.account_id}",
            ))
        released = []
        if cancel_pending_approvals:
            for runtime in self.assets:
                try:
                    for row in runtime.portfolio.list_reservations(runtime.account_id):
                        if getattr(row, "status", "") == "held":
                            runtime.portfolio.release(row.reservation_id, f"stop_all_agents: {reason}", actor=actor)
                            released.append(row.reservation_id)
                except Exception:
                    pass
        return {"reports": [_plain(r) for r in reports], "released_held": released}

    def resume_agents(self, reason: str = "возобновление выполнения", *, actor: str = "оператор") -> dict:
        if not self.assets:
            return {}
        runtime = self.assets[0]
        service = StopAllAgentsService(self.gateway, runtime.broker, self.gate, account_id=runtime.account_id,
                                       portfolio=runtime.portfolio, clock=self.gateway.clock, actor=actor)
        return _plain(service.resume(reason, fingerprint="resume-agents"))

    def start(self) -> dict:
        started = {}
        for runtime in self.assets:
            started[runtime.account_id] = {
                "autostop": runtime.auto_stop.start(),
                "reconcile": runtime.reconcile.start(),
                "lifecycle": runtime.lifecycle.start(),
            }
        return started

    def stop(self, timeout: float = 2.0) -> dict:
        stopped = {}
        for runtime in self.assets:
            stopped[runtime.account_id] = {
                "autostop": runtime.auto_stop.stop(timeout),
                "reconcile": runtime.reconcile.stop(timeout),
                "lifecycle": runtime.lifecycle.stop(timeout),
            }
        return stopped

    def status(self) -> dict:
        self.sync_gate()
        assets = []
        for runtime in self.assets:
            findings = []
            hanging = []
            reservations = []
            orders = []
            try:
                findings = ReconcileRepository(self.gateway.db).findings(runtime.account_id)
            except Exception:
                pass
            if runtime.last_lifecycle is not None:
                hanging = [{"reservation_id": h.reservation_id, "kind": h.kind, "status": h.status,
                            "order_id": h.order_id, "order_status": h.order_status}
                           for h in runtime.last_lifecycle.hanging]
            try:
                for row in runtime.portfolio.list_reservations(runtime.account_id):
                    reservations.append({"reservation_id": row.reservation_id, "status": row.status,
                                         "symbol": row.symbol, "side": row.side,
                                         "quantity": str(row.quantity), "notional": str(row.notional),
                                         "approval_id": row.approval_id, "order_id": row.order_id,
                                         "expires_at": row.expires_at.isoformat()})
                for order in runtime.broker.orders(runtime.account_id):
                    orders.append({"order_id": order.order_id, "status": order.status,
                                   "symbol": order.symbol, "side": order.side,
                                   "quantity": str(order.quantity), "filled_qty": str(order.filled_qty),
                                   "broker_ref": order.broker_ref})
            except Exception:
                pass
            assets.append({
                "symbol": runtime.symbol, "market": runtime.asset.market,
                "adapter": runtime.asset.adapter, "account_id": runtime.account_id,
                "provider": runtime.asset.provider, "currency": runtime.asset.currency,
                "timezone": runtime.asset.timezone, "session_open": runtime.asset.is_open(self._now()),
                "latch": _plain(runtime.auto_stop.latch_state()),
                "reservations": reservations, "orders": orders,
                "findings": findings, "hanging": hanging,
                "last_autostop": _plain(runtime.auto_stop.last_report) if runtime.auto_stop.last_report else None,
                "last_reconcile": None if runtime.last_reconcile is None else {
                    "run_id": runtime.last_reconcile.run_id,
                    "findings": len(runtime.last_reconcile.findings),
                    "resolved_unknown": len(runtime.last_reconcile.resolved_unknown),
                },
            })
        return {"enabled": self.enabled(), "assets": assets,
                "gate": {"kill_switch": self.gate.kill_switch, "paused": self.gate.paused,
                         "agents_stopped": self.gate.agents_stopped},
                "latch": [_plain(r.auto_stop.latch_state()) for r in self.assets]}


def build_stage5_runtime(gateway, root=None, cfg: Optional[dict] = None, *,
                         prices: Optional[Mapping] = None, adapter_overrides: Optional[Mapping] = None,
                         auto_fill: Optional[bool] = None, **broker_options) -> Stage5Runtime:
    """Build the configured universe; all adapters are demo/paper/real-fake only."""
    cfg = cfg or {}
    universe = load_universe(root)
    gate = ReservationGate()
    bag = {a.symbol: (prices or {}).get(a.symbol, a.reference_price) for a in universe.assets}
    cash = float(cfg.get("cash", 1_000_000))
    interval = float(cfg.get("autostop_interval_s", cfg.get("interval_s", 30.0)))
    reconcile_interval = float(cfg.get("reconcile_interval_s", cfg.get("interval_s", 30.0)))
    snapshot_age = float(cfg.get("snapshot_max_age_s", 120.0))
    ttl = float(cfg.get("reservation_ttl_s", 300.0))
    assets = []
    for asset in universe.assets:
        kind = str((adapter_overrides or {}).get(asset.symbol, asset.adapter)).lower()
        price = bag.get(asset.symbol)
        price_map = {asset.symbol: float(price)} if price is not None else {}
        common = dict(account_id=asset.account_id, cash=cash, prices=price_map, clock=gateway.clock, gate=gate)
        simple_broker_options = {k: v for k, v in broker_options.items()
                                 if k in {"reject_symbols", "unknown_idempotency_keys",
                                          "transient_idempotency_keys"}}
        if kind == "demo":
            portfolio = DemoPortfolioAdapter(**common)
            broker = DemoBrokerAdapter(account_id=asset.account_id, portfolio=portfolio, clock=gateway.clock,
                                       gate=gate, auto_fill=auto_fill, **simple_broker_options)
        elif kind == "real_fake":
            portfolio = PaperPortfolioAdapter(gateway.db, **common)
            broker = RealFakeBrokerAdapter(gateway.db, account_id=asset.account_id, portfolio=portfolio,
                                           clock=gateway.clock, gate=gate, auto_fill=auto_fill, **broker_options)
        else:
            portfolio = PaperPortfolioAdapter(gateway.db, **common)
            broker = PaperBrokerAdapter(gateway.db, account_id=asset.account_id, portfolio=portfolio,
                                        clock=gateway.clock, gate=gate, auto_fill=auto_fill,
                                        **simple_broker_options)
        if hasattr(portfolio, "attach_broker"):
            portfolio.attach_broker(broker)
        calendar = asset.session.calendar if asset.session.calendar in ("moex", "24h", "us") else "moex"
        auto = AutoStopService(gateway, snapshot_provider=broker.snapshot, account_id=asset.account_id,
                               db=gateway.db, clock=gateway.clock, calendar=calendar,
                               interval_s=interval, snapshot_max_age_s=snapshot_age, gate=gate)
        rec = ReconciliationService(portfolio, broker, db=gateway.db, clock=gateway.clock,
                                    interval_s=reconcile_interval, snapshot_max_age_s=snapshot_age)
        lifecycle = ReservationLifecycle(portfolio, broker, clock=gateway.clock, interval_s=interval)
        assets.append(AssetRuntime(asset, portfolio, broker, gate, auto, rec, lifecycle))
    runtime = Stage5Runtime(gateway, universe, gate, tuple(assets), reservation_ttl_s=ttl,
                            _prices={symbol: Decimal(str(price)) for symbol, price in bag.items()
                                     if price is not None})
    for runtime_asset in runtime.assets:
        runtime_asset.auto_stop.snapshot_provider = runtime._snapshot_for_autostop
    return runtime
