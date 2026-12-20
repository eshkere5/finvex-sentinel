"""
KronosDefaultStrategy — legacy-режим для сидирования watchlist.

TSFM больше не является торговым сигналом: on_bar не создаёт заявки.
Класс оставлен для совместимости и `seed_watch_terms()`.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Dict, List, Optional

from finvex.core.market_state import MarketState
from finvex.core.orders import Order
from finvex.decision.signal_types import TradingSignal
from finvex.analysis.kronos.adapter import KronosAdapter
from finvex.analysis.kronos.features import extract_features
from finvex.analysis.news.ticker_intelligence import AliasGenerator, TickerResolver, ResolveResult

logger = logging.getLogger(__name__)

@dataclass
class KronosDefaultConfig:
    tickers: tuple = field(default_factory=tuple)   # фиксированный watchlist, e.g. ("SBER","BTCUSD")
    qty_per_trade: float = 100.0
    max_positions: int = 10
    min_confidence: float = 0.4            # ниже — Kronos-сигнал игнорируется
    flat_confidence: float = 0.15          # ниже этого — считаем сигнал "flat", закрываем позицию
    negative_asymmetry_factor: float = 1.5
    alias_generator_cfg: dict = field(default_factory=dict)  # конфиг для AliasGenerator (DeepSeek api_key/model/...)
    ticker_resolver_cfg: dict = field(default_factory=dict)  # конфиг для TickerResolver (тот же DeepSeek-ключ)


@dataclass
class _OpenPos:
    ticker: str
    direction: int
    confidence: float


class KronosDefaultStrategy:
    """
    Legacy-совместимый режим: TSFM даёт только ориентир, а не торговый сигнал.
    `on_bar` не создаёт заявки; `seed_watch_terms` остаётся для watchlist.
    """

    def __init__(
        self,
        cfg: KronosDefaultConfig,
        kronos: KronosAdapter,
        ohlcv: Dict[str, object],
    ) -> None:
        self.cfg = cfg
        self._kronos = kronos
        self._ohlcv = ohlcv
        self.tickers: List[str] = list(cfg.tickers)
        self._positions: Dict[str, _OpenPos] = {}
        self._alias_generator = AliasGenerator(cfg.alias_generator_cfg)
        self._ticker_resolver = TickerResolver(cfg.ticker_resolver_cfg or cfg.alias_generator_cfg)
        # user_bias: {ticker: direction} — стартовое направление из текстового запроса пользователя
        # (например "шорт по Газпрому"). Используется как override для первого сигнала Kronos,
        # затем Kronos продолжает управлять позицией сам.
        self.user_bias: Dict[str, int] = {}

        logger.info(
            "KronosDefaultStrategy init | tickers=%d min_confidence=%.2f",
            len(self.tickers), cfg.min_confidence,
        )

    # ── интеграция с NewsRiskPipeline: сидирование watch_terms без LLM ──────

    def seed_watch_terms(self) -> Dict[str, List[str]]:
        """
        Отдаёт готовые watch_terms для этого watchlist — вызывается ОДИН РАЗ
        при старте LiveEngine (до первого strategist-цикла). DeepSeek САМ
        определяет полное название компании/монеты, синонимы и ключевые
        фигуры по тикеру — никакого статичного справочника не требуется.
        Это разовый (не событийный) вызов — не влияет на скорость парсера.
        """
        if not self.tickers:
            return {}
        generated = self._alias_generator.generate(self.tickers)
        return {ticker: list({ticker, *terms})[:8] for ticker, terms in generated.items()}

    def set_watchlist_from_text(self, user_text: str) -> ResolveResult:
        """
        Принимает свободный текст пользователя ("играть на Сбербанк шорт",
        "ai сектор лонг", "биткоин и эфир") и:
          1. Резолвит его в конкретные тикеры через DeepSeek (TickerResolver).
          2. Прямые совпадения (названные компании/монеты) сразу добавляются
             в watchlist с указанным направлением как user_bias.
          3. Предложения по сектору возвращаются В ЭТОМ ЖЕ ResolveResult —
             вызывающий код (UI/CLI) решает, показывать подтверждение
             пользователю перед добавлением в watchlist.
        """
        result = self._ticker_resolver.resolve(user_text)

        for r in result.direct_matches():
            if not r.ticker:
                continue
            if r.ticker not in self.tickers:
                self.tickers.append(r.ticker)
            if r.direction != 0:
                self.user_bias[r.ticker] = r.direction

        logger.info(
            "KronosDefault: watchlist из текста | direct=%d sector_suggestions=%d ambiguous=%d",
            len(result.direct_matches()), len(result.sector_suggestions()), len(result.ambiguous),
        )
        return result

    def confirm_sector_tickers(self, tickers_with_direction: Dict[str, int]) -> None:
        """Вызывается UI/CLI после того, как пользователь подтвердил предложенные по сектору тикеры."""
        for ticker, direction in tickers_with_direction.items():
            ticker = ticker.upper()
            if ticker not in self.tickers:
                self.tickers.append(ticker)
            if direction != 0:
                self.user_bias[ticker] = direction

    def set_universe(self, tickers: list) -> None:
        """Позволяет расширять watchlist динамически (UniverseSelector), как у AITacticStrategy."""
        self.tickers = sorted(set(self.tickers) | set(tickers))

    # ── основной хук ──────────────────────────────────────────────────────

    def on_bar(self, state: MarketState) -> List[Order]:
        """TSFM — ориентир для аналитика/отчёта; этот legacy-режим не торгует."""
        logger.warning("KronosDefaultStrategy: TSFM is advisory only; on_bar returns no orders")
        return []

    def _get_kronos_signal(self, ticker: str, state: MarketState) -> Optional[TradingSignal]:
        if self._kronos is None or getattr(self._kronos, "is_mock", True):
            return None
        try:
            source = self._ohlcv.get(ticker)
            if source is None:
                return None
            kstate = self._kronos.encode_prices(source, ticker=ticker)
            kf = extract_features(kstate, last_price=state.prices.get(ticker, 0.0))
            return TradingSignal(
                ticker=ticker, direction=kf.trend_direction, strength=abs(kf.expected_return),
                confidence=kf.confidence, expected_return=kf.expected_return,
                source="kronos", kronos_state=kstate,
            )
        except Exception as exc:
            logger.debug("KronosDefault: Kronos signal for %s failed: %s", ticker, exc)
            return None
