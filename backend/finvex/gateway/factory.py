"""Сборка шлюза: живой режим (ProviderHub проекта) и демо без сети."""
from __future__ import annotations

import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

import yaml

from finvex.core.models import MSK

from .context import PaperPortfolio
from .gateway import Gateway
from .prices import HubPriceSource, StaticPriceSource
from .clock import DemoClock


# агент, тикер, сторона, объём, тип, лимит, обоснование, уверенность, минут вперёд
SCENARIOS = [
    (0, "SBER", "buy", 20, "market", None, "Пробой SMA50 на росте объёма, стоп под минимумом недели", 0.72, 0),
    (0, "SBER", "buy", 20, "market", None, "Повторный вход по тому же сигналу", 0.70, 2),
    (0, "GAZP", "buy", 2000, "market", None, "Отскок от поддержки, ожидаю возврат к средней", 0.66, 18),
    (1, "LKOH", "buy", 5, "market", None, "Новостной фон по дивидендам позитивный", 0.61, 25),
    (1, "SBER", "buy", 10, "limit", 3550.0, "Лимитная заявка ниже рынка на откате", 0.64, 22),
    (1, "ROSN", "buy", 40, "market", None, "Ждём реакцию на отчётность", 0.40, 20),
    (2, "VTBR", "buy", 800, "market", None, "Перепроданность по RSI, ожидаю разворот", 0.58, 15),
    (2, "GMKN", "buy", 50, "market", None, "", 0.62, 12),
    (0, "BTCUSDT", "buy", 0.05, "market", None, "Импульс выше локального максимума, риск ограничен стопом", 0.69, 25),
    (0, "SBER", "sell", 500, "market", None, "Фиксирую прибыль по цели", 0.70, 30),
    (2, "GAZP", "sell", 300, "market", None, "Возврат к средней достигнут, сокращаю позицию", 0.63, 14),
    (1, "YNDX", "buy", 30, "market", None, "Позитивная новость по сервисам, вход на ожидании роста", 0.67, 21),
    (0, "MTSS", "buy", 100, "market", None, "Тренд вверх, ADX выше 25, вход по рынку", 0.71, 16),
    (2, "ETHUSDT", "buy", 1.5, "market", None, "Отклонение от средней, ожидаю возврат к ней в течение дня", 0.60, 19),
    (1, "SBER", "buy", 10, "limit", 35.5, "Лимитная заявка на откате, опечатка в цене возможна", 0.65, 10),
    (0, "LKOH", "sell", 5, "market", None, "Сокращаю позицию перед сезоном отчётов", 0.62, 17),
    (2, "ZZZZ", "buy", 10, "market", None, "Бумага без данных, проверка поведения шлюза", 0.60, 5),
    (1, "MOEX", "buy", 400, "market", None, "Рост оборотов биржи, ожидаю улучшение отчёта", 0.68, 12),
    (0, "GAZP", "buy", 2000, "market", None, "Дополнительная покупка по сигналу пробоя", 0.66, 3),
    (2, "ROSN", "buy", 20, "market", None, "Вход на коррекции к поддержке, риск ограничен стопом", 0.57, 18),
    (1, "SBER", "buy", 15, "market", None, "Новость после обеда, вход по подтверждённому тренду", 0.66, 0),
    (0, "SBER", "buy", 10, "market", None, "Короткий тест связи шлюза", 0.60, 8),
]
_DEMO_AGENTS = [("momentum-bot", "shadow", "standard"), ("news-trader", "shadow", "full"), ("mean-reversion", "enforce", "minimal")]


DEMO_NEWS = [
    # тикер, заголовок, тип, тон, значимость, минут назад, срок жизни в часах
    ("SBER", "Совет директоров рекомендовал дивиденды за год", "earnings", 0.62, 0.9, 55, 24),
    ("SBER", "Брокеры повысили целевую цену после отчёта", "company", 0.34, 0.6, 130, 12),
    ("GAZP", "Экспортные ограничения остаются в силе", "macro", -0.46, 0.8, 80, 12),
    ("GAZP", "Цены на газ удержались выше прогноза", "macro", 0.18, 0.5, 210, 24),
    ("LKOH", "Нефть Brent закрепилась выше локальной поддержки", "macro", 0.22, 0.55, 160, 24),
    ("ROSN", "Компания подтвердила план инвестиций", "company", 0.12, 0.45, 240, 48),
    ("VTBR", "Аналитики отметили перепроданность бумаги", "company", 0.16, 0.4, 200, 12),
    ("BTCUSDT", "Приток в спотовые фонды замедлился", "macro", -0.22, 0.65, 95, 6),
]


def _seed_analytics(gw: Gateway, now: datetime) -> None:
    """Демо-оценки новостей в памяти. Kronos намеренно не подставляется: модель в демо не загружена."""
    for sym, title, category, score, materiality, ago, ttl in DEMO_NEWS:
        try:
            gw.analytics.add_news(sym, {"id": f"demo-{sym}-{ago}", "title": title, "category": category, "score": score,
                                        "materiality": materiality, "ttl_hours": ttl,
                                        "published_at": (now - timedelta(minutes=ago)).isoformat(timespec="seconds")})
        except Exception:
            pass


def _seed_telemetry(gw: Gateway) -> None:
    """Правдоподобная история вызовов модулей: корзины, средние и p95. Только память, без БД."""
    now, plan = time.time(), {
        "data": ([(54, 21.4), (47, 18.8), (39, 24.6), (31, 19.1), (23, 22.5), (15, 17.9), (8, 20.3), (3, 18.2)], [19.8, 22.1, 17.6]),
        "analytics": ([(51, 41.2), (43, 38.7), (35, 45.9), (27, 39.4), (19, 42.8), (11, 37.5), (5, 40.1)], [40.5, 44.2, 38.9]),
        "guard": ([(56, 2.4), (49, 2.1), (42, 2.8), (35, 2.2), (28, 2.6), (21, 2.3), (14, 2.9), (7, 2.2), (2, 2.5)], [2.3, 2.8, 2.1]),
        "verify": ([(45, 8.7), (37, 9.4), (29, 8.1), (21, 9.8), (13, 8.4), (6, 9.1)], [8.6, 9.2, 8.2]),
        "monitor": ([(52, 12.2), (44, 11.8), (36, 13.1), (28, 12.5), (20, 11.9), (12, 13.4), (4, 12.1)], [12.4, 13.0, 11.7]),
        "ledger": ([(57, 1.8), (50, 1.7), (43, 1.9), (36, 1.6), (29, 1.8), (22, 1.7), (15, 2.0), (8, 1.6), (1, 1.8)], [1.7, 1.9, 1.6]),
        "comply": ([(40, 35.5), (32, 37.2), (24, 34.8), (16, 36.1), (8, 33.9)], [35.2, 36.4, 34.1]),
        "hub": ([(38, 28.4), (30, 31.2), (22, 29.7), (14, 30.5), (6, 28.9)], [29.6, 30.8, 28.1]),
    }
    for module, (hits, fills) in plan.items():
        for ago, ms in hits:
            gw.bus.record(module, now - ago, ms)
        for i, ms in enumerate(fills):
            gw.bus.record(module, now - 65 - i * 7, ms)


def seed(gw: Gateway, clock: DemoClock) -> None:
    agents = [gw.agents.create(n, m, p, created=clock().isoformat(timespec="seconds"))[0] for n, m, p in _DEMO_AGENTS]
    for k, (ai, sym, side, qty, ot, lim, why, conf, mins) in enumerate(SCENARIOS):
        if mins:
            clock.t += timedelta(minutes=mins)
        raw = dict(client_id=f"demo-{k}", symbol=sym, side=side, quantity=qty, order_type=ot, limit_price=lim,
                   rationale=why, confidence=conf)
        try:
            gw.propose(agents[ai], raw)
        except Exception:
            pass
    # Демо живёт после последней сцены, а не в прошлом относительно собственных вердиктов.
    clock.t += timedelta(minutes=12)
    _seed_analytics(gw, clock.t)
    _seed_telemetry(gw)
    # История обращений внешних агентов: экран не должен показывать «последнее —» при наличии вердиктов.
    counts = gw.agent_counts()
    for ag in agents:
        for _ in range(min(int(counts.get(ag.id, 0)), 50)):
            gw.agents.touch(ag.id, clock.t.isoformat(timespec="seconds"))


def build(root: "str | Path" = ".", demo: bool = False) -> Gateway:
    root = Path(root)
    cfg_path = root / "configs" / "gateway.yaml"
    cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {}
    cfg = cfg or {}
    if demo:
        clock = DemoClock(datetime(2026, 10, 21, 10, 20, tzinfo=MSK))
        pf = PaperPortfolio(700_000, {"SBER": 300.0, "GAZP": 500.0, "LKOH": 20.0})
        gw = Gateway(None, StaticPriceSource(), pf, clock=clock)
        gw.demo = True
        seed(gw, clock)
        return gw
    from finvex.core.registry import ProviderHub
    from finvex.core.providers_config import merged_config   # providers.yaml + источники, добавленные в интерфейсе
    hub = ProviderHub.from_config(merged_config(root))
    pf_cfg = cfg.get("portfolio") or {}
    gw = Gateway(root / cfg.get("data_dir", "data/gateway"), HubPriceSource(hub),
                 PaperPortfolio(pf_cfg.get("cash", 1_000_000), pf_cfg.get("positions") or {}),
                 executor=None, execution_enabled=False)  # demo repo: real execution is not wired
    gw.demo = False
    stage5 = cfg.get("stage5") or {}
    if stage5.get("enabled"):
        # Ленивый импорт runtime сохраняет статическую границу web/analysis -> execution.
        import importlib
        runtime_mod = importlib.import_module("finvex.runtime")
        gw.runtime = runtime_mod.build_stage5_runtime(
            gw, root, stage5, auto_fill=stage5.get("auto_fill"))
    return gw
