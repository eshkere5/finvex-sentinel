#!/usr/bin/env python
"""Живой демо-стенд 5a: временная БД, demo/real-fake адаптеры, UI и сценарий.

Запуск из корня репозитория:

    .venv\\Scripts\\python.exe scripts/demo_live.py --port 8780 --pause 4

Скрипт поднимает backend на 127.0.0.1, использует только временную БД вне
репозитория, не открывает рабочую БД и не подключает реального брокера/LLM.
После сценария сервер продолжает работать. Для остановки создайте файл STOP
в каталоге временной БД или нажмите Ctrl+C; при штатной остановке временный
каталог удаляется.

Параметры сценария: --asset (можно повторять), --step (можно повторять),
--pause (секунды между шагами, по умолчанию 4). --serve-only запускает только
UI без сценария.
"""
from __future__ import annotations

import argparse
import copy
import http.client
import json
import os
import re
import secrets
import shutil
import socket
import sqlite3
import sys
import tempfile
import threading
import time
import zlib
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from finvex.core.models import MSK
from finvex.core.portfolio import BrokerSnapshot
from finvex.core.universe import load_universe, set_active_universe
from finvex.gateway import Gateway
from finvex.gateway.clock import DemoClock
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.prices import StaticPriceSource
from finvex.runtime import build_stage5_runtime
from finvex.web.server import make_server

ASSETS = ("BTCUSDT", "SBER", "AAPL")
QTY = {"BTCUSDT": 0.002, "SBER": 20.0, "AAPL": 2.0}
FRIDAY = datetime(2026, 12, 18, 18, 0, tzinfo=MSK)
SUNDAY = datetime(2026, 12, 20, 18, 0, tzinfo=MSK)
SCENARIO_CATALOG = [
    {"id": 1, "title": "Обычная заявка", "ui": "«Контур исполнения»; «Журнал и аудит»"},
    {"id": 2, "title": "Частичное исполнение", "ui": "«Контур исполнения»"},
    {"id": 3, "title": "Unknown и сверка", "ui": "«Согласования»; «Контур исполнения»"},
    {"id": 4, "title": "Порог согласования", "ui": "«Согласования»; «Контур исполнения»"},
    {"id": 5, "title": "Дневной убыток → автостоп → latch → сброс", "ui": "«Контур исполнения»; «Правила»"},
    {"id": 6, "title": "Вне сессии", "ui": "«Журнал и аудит»"},
    {"id": 7, "title": "Stop-all и возобновление", "ui": "«Контур исполнения»; «Агенты»"},
    {"id": 8, "title": "Хэш-цепочка и порча копии", "ui": "«Журнал и аудит»"},
]
_LAST_RESULT: dict = {}


class LiveDemoPriceSource(StaticPriceSource):
    """Demo-only AAPL walk; SBER/BTCUSDT and production StaticPriceSource are untouched."""

    AAPL_PARAMS = (250.0, 0.0, 0.004, None)

    def _walk(self, symbol: str, tf: str, n: int = 320) -> np.ndarray:
        if symbol != "AAPL":
            return super()._walk(symbol, tf, n)
        base, drift, vol, special = self.AAPL_PARAMS
        rng = np.random.default_rng(zlib.crc32(symbol.encode()) + (0 if tf == "1d" else 7))
        scale = 1.0 if tf == "1d" else 0.35
        px = base * np.exp(np.cumsum(rng.normal(drift * scale, vol * scale, n)))
        if special == "crash":
            px[-8:] *= np.cumprod(np.full(8, 0.95))
        return px


def _port_free(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
        except OSError:
            return False
    return True


def _token(port: int, timeout_s: float = 15.0) -> str:
    deadline = time.monotonic() + timeout_s
    last: Exception | None = None
    while time.monotonic() < deadline:
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
            conn.request("GET", "/")
            page = conn.getresponse().read()
            conn.close()
            match = re.search(rb'name="finvex-token" content="([^"]+)"', page)
            if match:
                return match.group(1).decode()
        except Exception as exc:  # noqa: BLE001
            last = exc
        time.sleep(0.2)
    raise RuntimeError(f"не удалось получить токен интерфейса: {last}")


def _last(**values) -> None:
    _LAST_RESULT.clear()
    _LAST_RESULT.update(values)


_SCENARIO_PATH: Path | None = None
_SCENARIO_STATE: dict = {"status": "idle", "steps": []}


def _scenario_write() -> None:
    if _SCENARIO_PATH is None:
        return
    payload = {**_SCENARIO_STATE, "catalog": SCENARIO_CATALOG}
    _SCENARIO_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _scenario_init(*, status: str) -> None:
    global _SCENARIO_STATE
    _SCENARIO_STATE = {
        "status": status,
        "started_at": datetime.now(MSK).isoformat(timespec="seconds"),
        "finished_at": None,
        "steps": [],
    }
    _scenario_write()


def _record(step: int, asset: str, *, status: str = "ok", result: dict | None = None) -> None:
    entry = {
        "step": step,
        "asset": asset,
        "title": next((item["title"] for item in SCENARIO_CATALOG if item["id"] == step), f"Шаг {step}"),
        "ui": next((item["ui"] for item in SCENARIO_CATALOG if item["id"] == step), ""),
        "status": status,
        "summary": (result or {}).get("summary", ""),
        "verdict_id": (result or {}).get("verdict_id", ""),
        "ledger_hash": (result or {}).get("ledger_hash", ""),
        "journal_href": "#journal",
    }
    _SCENARIO_STATE["steps"].append(entry)
    _scenario_write()


def _intent(symbol: str, client: str, *, idempotency_key: str | None = None) -> dict:
    body = {"client_id": client, "symbol": symbol, "side": "buy", "quantity": QTY[symbol],
            "rationale": f"Живой демо-стенд 5a: {client}", "confidence": 0.8}
    if idempotency_key:
        body["idempotency_key"] = idempotency_key
    return body


def _rules(gw: Gateway, *, disabled=(), enabled=None) -> None:
    rules = copy.deepcopy(gw.rules)
    for rule_id in disabled:
        rules[rule_id]["enabled"] = False
    for rule_id, value in (enabled or {}).items():
        rules[rule_id]["enabled"] = True
        rules[rule_id]["value"] = value
    rules["cooldown"]["enabled"] = False
    gw.set_rules(rules, actor="оператор", reason="живой демо-стенд 5a")


def _set_snapshot(runtime, asset, *, cash: float, equity: float, positions: dict) -> None:
    state = asset.portfolio.snapshot(asset.account_id)
    snapshot = BrokerSnapshot(
        account_id=asset.account_id, positions=dict(positions), cash=cash, equity=equity,
        as_of=runtime.gateway.clock(), source="paper", version=state.version + 1,
        open_orders=(), stale=False,
    )
    asset.portfolio.reconcile_projection(snapshot)
    runtime.reconcile()


def _latest_order(asset):
    orders = asset.broker.orders(asset.account_id)
    return orders[-1] if orders else None


def _step_normal(gw: Gateway, runtime, agent, symbol: str, pause: float) -> None:
    print(f"\nШаг 1 [{symbol}]: обычная заявка → резерв → исполнение.")
    print("  UI: «Контур исполнения» — резерв и заявка; «Журнал и аудит» — решение allow.")
    result = gw.propose(agent, _intent(symbol, f"demo-normal-{symbol}"))
    asset = runtime.asset(symbol)
    order = _latest_order(asset)
    if order is not None and order.status in ("open", "partially_filled"):
        asset.broker.simulate_fill(order.broker_ref)
        runtime.reconcile()
    order = _latest_order(asset)
    print(f"  Результат: decision={result['decision']}, executed={result.get('executed')}, "
          f"reservation={result.get('reservation_id')}, order={getattr(order, 'status', None)}.")
    _last(summary=f"decision={result['decision']}, order={getattr(order, 'status', None)}",
          verdict_id=result.get("id", ""), ledger_hash=result.get("ledger_hash", ""))
    time.sleep(pause)


def _step_partial(gw: Gateway, runtime, agent, symbol: str, pause: float) -> None:
    print(f"\nШаг 2 [{symbol}]: частичное исполнение.")
    print("  UI: «Контур исполнения» — заявка partially_filled, резерв consumed.")
    result = gw.propose(agent, _intent(symbol, f"demo-partial-{symbol}"))
    asset = runtime.asset(symbol)
    order = _latest_order(asset)
    if order is not None:
        asset.broker.simulate_fill(order.broker_ref, quantity=order.quantity / 2)
        runtime.reconcile()
    order = _latest_order(asset)
    print(f"  Результат: decision={result['decision']}, "
          f"filled={getattr(order, 'filled_qty', None)} из {getattr(order, 'quantity', None)} "
          f"(status={getattr(order, 'status', None)}).")
    _last(summary=f"decision={result['decision']}, filled={getattr(order, 'filled_qty', None)}",
          verdict_id=result.get("id", ""), ledger_hash=result.get("ledger_hash", ""))
    time.sleep(pause)


def _step_unknown(gw: Gateway, runtime, agent, symbol: str, pause: float) -> None:
    print(f"\nШаг 3 [{symbol}]: потерянный ответ брокера (unknown) → разрешение сверкой.")
    print("  UI: «Согласования» — карточка unknown; после сверки — executed.")
    _rules(gw, enabled={"approval_above_notional": 1})
    result = gw.propose(agent, _intent(symbol, f"demo-unknown-{symbol}"))
    asset = runtime.asset(symbol)
    card = None
    if result["decision"] == "needs_approval":
        aid = result["approval_id"]
        asset.broker._unknown_keys.add("approval:" + aid)
        card = gw.approve_approval(aid, "оператор", "демо: проверка unknown")
        order = _latest_order(asset)
        print(f"  Результат до сверки: approval={card.get('status')}, order={getattr(order, 'status', None)}.")
        if order is not None:
            asset.broker.settle_unknown(order.order_id, "filled")
        runtime.reconcile()
        card = gw.approvals.get(aid)
        print(f"  После сверки: approval={card.get('status') if card else None}.")
    else:
        print(f"  Неожиданно: {result.get('decision')} {result.get('codes')}.")
    _last(summary=f"approval={card.get('status') if card else None}",
          verdict_id=result.get("id", ""), ledger_hash=result.get("ledger_hash", ""))
    _rules(gw, disabled=("approval_above_notional",))
    time.sleep(pause)


def _step_approval(gw: Gateway, runtime, agent, symbol: str, pause: float) -> None:
    print(f"\nШаг 4 [{symbol}]: превышение порога → needs_approval → согласование оператором.")
    print("  UI: «Согласования» — новая карточка awaiting_approval, затем executed; "
          "«Контур исполнения» — резерв consumed и заявка.")
    _rules(gw, enabled={"approval_above_notional": 1})
    result = gw.propose(agent, _intent(symbol, f"demo-approval-{symbol}"))
    asset = runtime.asset(symbol)
    card = None
    if result["decision"] == "needs_approval":
        reservation = asset.portfolio.get_reservation(result["reservation_id"])
        print(f"  До решения: reservation={getattr(reservation, 'status', None)}, "
              f"approval={result['approval_id']}.")
        card = gw.approve_approval(result["approval_id"], "оператор", "демо: подтверждено")
        order = _latest_order(asset)
        if order is not None and order.status in ("open", "partially_filled"):
            asset.broker.simulate_fill(order.broker_ref)
            runtime.reconcile()
        print(f"  После согласования: approval={card.get('status')}.")
    else:
        print(f"  Неожиданно: {result.get('decision')} {result.get('codes')}.")
    _last(summary=f"approval={card.get('status') if card else None}",
          verdict_id=result.get("id", ""), ledger_hash=result.get("ledger_hash", ""))
    _rules(gw, disabled=("approval_above_notional",))
    time.sleep(pause)


def _step_autostop(gw: Gateway, runtime, agent, symbol: str, pause: float) -> None:
    print(f"\nШаг 5 [{symbol}]: дневной убыток → автостоп → latch; сброс оператором.")
    print("  UI: «Контур исполнения» — kill_switch/latch и причина; «Правила» — запись аудита.")
    asset = runtime.asset(symbol)
    _rules(gw, enabled={"auto_daily_loss_pct": 5})
    runtime.evaluate_autostop()
    before = asset.portfolio.snapshot(asset.account_id)
    loss = round(before.equity * 0.06, 2)
    _set_snapshot(runtime, asset, cash=before.cash - loss, equity=before.equity - loss,
                  positions=before.positions)
    report = runtime.evaluate_autostop()
    own = next((r["report"] for r in report if r["account_id"] == asset.account_id), {})
    print(f"  Сработал: triggered={own.get('triggered')}, reason={own.get('reason')}, "
          f"latched={own.get('latched_after')}.")
    reset = runtime.reset_latch(actor="оператор", reason="демо: разбор убытка", confirm=True,
                                account_id=asset.account_id)
    print(f"  Сброс latch подтверждением: {reset}.")
    off = copy.deepcopy(gw.rules)
    off["kill_switch"]["enabled"] = False
    gw.set_rules(off, actor="оператор", reason="демо: снять kill_switch после разбора")
    # Вернуть демо-счёт к исходному снимку, чтобы следующие шаги не ловили ложный убыток.
    _set_snapshot(runtime, asset, cash=before.cash, equity=before.equity, positions=before.positions)
    runtime.evaluate_autostop()
    _rules(gw, disabled=("auto_daily_loss_pct",))
    _last(summary=f"triggered={own.get('triggered')}, reason={own.get('reason')}; сброс выполнен")
    time.sleep(pause)


def _step_off_session(gw: Gateway, agent, symbol: str, pause: float) -> None:
    print(f"\nШаг 6 [{symbol}]: вне сессии → отказ.")
    print("  UI: «Журнал и аудит» — deny/revise по торговым часам; заявки в «Контуре исполнения» нет.")
    gw.clock.t = SUNDAY
    result = gw.propose(agent, _intent(symbol, f"demo-offsession-{symbol}"))
    gw.clock.t = FRIDAY
    print(f"  Результат: decision={result['decision']}, codes={result.get('codes')}, "
          f"executed={result.get('executed')}.")
    _last(summary=f"decision={result['decision']}, codes={result.get('codes')}",
          verdict_id=result.get("id", ""), ledger_hash=result.get("ledger_hash", ""))
    time.sleep(pause)


def _step_stop_all(gw: Gateway, runtime, agent, pause: float) -> None:
    print("\nШаг 7 [все активы]: «остановить всех агентов» и возобновление.")
    print("  UI: «Контур исполнения» — gate agents_stopped и kill_switch; "
          "«Агенты» — ключ отозван, затем снова активен.")
    report = runtime.stop_all("демо: остановить всех агентов", policy="open_and_partial",
                              actor="оператор")
    print(f"  Остановка: выпущено отчётов={len(report['reports'])}, "
          f"освобождено held={len(report['released_held'])}.")
    resume = runtime.resume_agents("демо: возобновление после разбора", actor="оператор")
    print(f"  Возобновление execution-стопа: gate_after={resume.get('gate_stopped_after')}.")
    for item in gw.agents.list():
        if item.revoked:
            gw.set_agent_revoked(item.id, False)
    rules = copy.deepcopy(gw.rules)
    rules["kill_switch"]["enabled"] = False
    gw.set_rules(rules, actor="оператор", reason="демо: возобновление после stop-all")
    print(f"  Агент снова активен={not agent.revoked}, kill_switch={gw.rules['kill_switch']['enabled']}.")
    _last(summary=f"stop-all: отчётов={len(report['reports'])}; возобновление выполнено")
    time.sleep(pause)


def _step_verify(gw: Gateway, tempdir: Path, pause: float) -> None:
    print("\nШаг 8: проверка хэш-цепочки журнала; порча копии БД.")
    print("  UI: «Журнал и аудит» — цепочка rule_log/ledger валидна до порчи копии.")
    live = gw.rule_audit_verify()
    print(f"  Живая БД: {live}.")
    copy_dir = tempdir / "corrupt-copy"
    copy_dir.mkdir(parents=True, exist_ok=True)
    copy_db = copy_dir / "finvex.db"
    src = sqlite3.connect(str(gw.db.path))
    dst = sqlite3.connect(str(copy_db))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    con = sqlite3.connect(str(copy_db))
    try:
        row = con.execute("SELECT seq, body FROM rule_log ORDER BY seq LIMIT 1").fetchone()
        if row:
            data = json.loads(row[1])
            data["actor"] = "TAMPERED"
            data["reason"] = "demo: испорчена копия"
            con.execute("UPDATE rule_log SET body=? WHERE seq=?",
                        (json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")), row[0]))
            con.commit()
    finally:
        con.close()
    copy_gw = Gateway(copy_dir, LiveDemoPriceSource(), PaperPortfolio(1_000_000, {}),
                      clock=DemoClock(FRIDAY))
    try:
        broken = copy_gw.rule_audit_verify()
    finally:
        if copy_gw.db is not None:
            copy_gw.db.close()
    print(f"  Копия {copy_path(copy_db)}: {broken}.")
    print("  Живая временная БД не изменялась.")
    _last(summary=f"живая цепочка ok={live.get('ok')}; копия ok={broken.get('ok')}")
    time.sleep(pause)


def copy_path(path: Path) -> str:
    return str(path)


def _scenario(args, gw: Gateway, runtime, agent, tempdir: Path) -> None:
    selected = set(args.asset or ASSETS)
    steps = set(args.step or range(1, 9))
    for number in sorted(steps):
        if number in (1, 2, 3, 4, 5):
            for symbol in ASSETS:
                if symbol not in selected:
                    continue
                fn = {1: _step_normal, 2: _step_partial, 3: _step_unknown,
                      4: _step_approval, 5: _step_autostop}[number]
                fn(gw, runtime, agent, symbol, args.pause)
                _record(number, symbol, result=dict(_LAST_RESULT))
        elif number == 6:
            for symbol in ("SBER", "AAPL"):
                if symbol in selected:
                    _step_off_session(gw, agent, symbol, args.pause)
                    _record(6, symbol, result=dict(_LAST_RESULT))
            if "BTCUSDT" in selected:
                print("\nШаг 6 [BTCUSDT]: крипто-актив торгуется 24/7; вне сессии только SBER/AAPL.")
                _record(6, "BTCUSDT", status="info",
                        result={"summary": "крипто-актив 24/7; вне сессии не применимо"})
        elif number == 7:
            _step_stop_all(gw, runtime, agent, args.pause)
            _record(7, "all", result=dict(_LAST_RESULT))
        elif number == 8:
            _step_verify(gw, tempdir, args.pause)
            _record(8, "all", result=dict(_LAST_RESULT))


def _build_stack(tempdir: Path, adapter: str):
    clock = DemoClock(FRIDAY)
    gw = Gateway(tempdir, LiveDemoPriceSource(), PaperPortfolio(1_000_000, {}), clock=clock)
    runtime = build_stage5_runtime(
        gw, root=BACKEND,
        cfg={"cash": 1_000_000, "autostop_interval_s": 3600,
             "reconcile_interval_s": 3600, "reservation_ttl_s": 300},
        adapter_overrides={symbol: adapter for symbol in ASSETS}, auto_fill=False,
    )
    gw.runtime = runtime
    gw.demo = True
    _rules(gw, disabled=("approval_above_notional", "auto_daily_loss_pct"))
    agent, _ = gw.agents.create("Демо live 5a", "enforce", "standard",
                                kind="external", daily_quota=100_000)
    gw.record_operation("demo_live_start", actor="оператор",
                        reason="временный стенд 5a; реальные брокеры отключены")
    return gw, runtime, agent, clock


def main() -> int:
    parser = argparse.ArgumentParser(description="Живой демо-стенд Finvex 5a")
    parser.add_argument("--host", default=os.environ.get("FINVEX_DEMO_HOST", "127.0.0.1"),
                        help="адрес привязки; по умолчанию только loopback")
    parser.add_argument("--port", type=int,
                        default=int(os.environ.get("FINVEX_DEMO_PORT", "8780")))
    parser.add_argument("--pause", type=float,
                        default=float(os.environ.get("FINVEX_DEMO_PAUSE", "4.0")))
    parser.add_argument("--asset", action="append", choices=ASSETS,
                        help="актив для сценария (можно повторять)")
    parser.add_argument("--step", type=int, action="append", choices=range(1, 9),
                        help="шаг сценария (1..8, можно повторять)")
    parser.add_argument("--adapter", choices=("demo", "real_fake"),
                        default=os.environ.get("FINVEX_DEMO_ADAPTER", "real_fake"),
                        help="демонстрационный адаптер (только demo или real_fake)")
    parser.add_argument("--serve-only", action="store_true",
                        default=os.environ.get("FINVEX_DEMO_SERVE_ONLY", "").lower() in ("1", "true", "yes"),
                        help="только UI, без сценария")
    parser.add_argument("--read-only", action="store_true",
                        default=os.environ.get("FINVEX_DEMO_READ_ONLY", "").lower() in ("1", "true", "yes"),
                        help="отключить запись через HTTP; разрешён только сброс демо")
    args = parser.parse_args()
    if args.pause < 0:
        parser.error("--pause не может быть отрицательным")
    if not _port_free(args.host, args.port):
        parser.error(f"порт {args.host}:{args.port} занят")

    os.chdir(BACKEND)
    global _SCENARIO_PATH
    operator_token = ""
    operator_generated = False
    if args.read_only:
        operator_token = os.environ.get("FINVEX_OPERATOR_TOKEN", "")
        if not operator_token:
            operator_token = secrets.token_urlsafe(24)
            os.environ["FINVEX_OPERATOR_TOKEN"] = operator_token
            operator_generated = True
    tempdir = Path(tempfile.mkdtemp(prefix="finvex-sentinel-"))
    _SCENARIO_PATH = tempdir / "scenario.json"
    _scenario_init(status="idle")
    stop_file = tempdir / "STOP"
    display_host = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    metadata = {
        "url": f"http://{display_host}:{args.port}/", "token": "", "pid": os.getpid(),
        "db": str(tempdir / "finvex.db"), "stop_file": str(stop_file),
        "adapter": args.adapter, "read_only": args.read_only,
        "scenario": str(_SCENARIO_PATH),
    }
    runtime = None
    srv = None
    try:
        set_active_universe(load_universe(BACKEND))
        gw, runtime, agent, clock = _build_stack(tempdir, args.adapter)
        gw.demo_read_only = args.read_only
        gw.demo_scenario_path = str(_SCENARIO_PATH)

        def reset_demo() -> dict:
            nonlocal runtime, agent, clock
            if runtime is not None:
                runtime.stop()
            try:
                gw.db.close()
            except Exception:
                pass
            for suffix in ("", "-wal", "-shm"):
                try:
                    (tempdir / f"finvex.db{suffix}").unlink()
                except FileNotFoundError:
                    pass
                except OSError:
                    pass
            new_gw, new_runtime, new_agent, new_clock = _build_stack(tempdir, args.adapter)
            new_gw.demo_read_only = args.read_only
            new_gw.demo_scenario_path = str(_SCENARIO_PATH)
            gw.__dict__.clear()
            gw.__dict__.update(new_gw.__dict__)
            runtime, agent, clock = new_runtime, new_agent, new_clock
            gw.demo_reset = reset_demo
            _scenario_init(status="idle")
            return {"ok": True, "reset": True, "adapter": args.adapter}

        gw.demo_reset = reset_demo
        srv = make_server(gw, args.host, args.port, tempdir / "web_out", BACKEND)
        threading.Thread(target=srv.serve_forever, daemon=True, name="finvex-sentinel-http").start()
        metadata["token"] = _token(args.port)
        (tempdir / "live.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
        print("Finvex Sentinel live demo", flush=True)
        print(f"URL: {metadata['url']}", flush=True)
        print(f"TOKEN: {metadata['token']}", flush=True)
        if args.read_only:
            if operator_generated:
                print(f"OPERATOR_TOKEN: {operator_token}", flush=True)
            else:
                print("OPERATOR_TOKEN: задан через FINVEX_OPERATOR_TOKEN", flush=True)
            print("Read-only: write-маршруты закрыты; сброс — только с X-Operator-Token.", flush=True)
        print(f"PID: {metadata['pid']}", flush=True)
        print(f"DB: {metadata['db']}", flush=True)
        print(f"STOP: создайте {stop_file} или нажмите Ctrl+C", flush=True)
        print(f"Clock: {FRIDAY.isoformat()} (для off-session сценарий временно переводит "
              "SBER/AAPL на воскресенье)", flush=True)
        print("Execution: real money disabled; adapters: "
              f"{args.adapter}; LLM/broker keys не используются.", flush=True)
        print("UI: «Сценарий», «Контур исполнения», «Согласования», «Журнал и аудит», "
              "«Терминал» (портфель), «Аналитика» (TSFM/статус).", flush=True)
        runtime.start()
        if not args.serve_only:
            _scenario_init(status="running")
            _scenario(args, gw, runtime, agent, tempdir)
            _SCENARIO_STATE["status"] = "finished"
            _SCENARIO_STATE["finished_at"] = datetime.now(MSK).isoformat(timespec="seconds")
            _scenario_write()
            print("\nСценарий завершён; сервер продолжает работать.", flush=True)
        while not stop_file.exists():
            time.sleep(0.5)
    finally:
        if runtime is not None:
            try:
                runtime.stop()
            except Exception:
                pass
        if srv is not None:
            try:
                srv.shutdown()
                srv.server_close()
            except Exception:
                pass
        try:
            set_active_universe(None)
        except Exception:
            pass
        gw_db = None
        if "gw" in locals():
            gw_db = gw.db
        if gw_db is not None:
            try:
                gw_db.close()
            except Exception:
                pass
        try:
            shutil.rmtree(tempdir)
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
