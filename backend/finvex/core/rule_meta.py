"""Метаданные правил шлюза. Вынесены из rules.py, чтобы comply/report не зависели от guard."""
from finvex.core.contracts import RuleMeta

RULES_META: list[RuleMeta] = [
    dict(id="require_rationale", title="Обоснование обязательно", kind="number", unit="симв.", default=20,
         desc="Агент обязан объяснить решение. Минимальная длина текста."),
    dict(id="allowed_symbols", title="Разрешённые бумаги", kind="list", unit="", default=[],
         desc="Пусто значит любые. Иначе только перечисленные через запятую."),
    dict(id="blocked_symbols", title="Запрещённые бумаги", kind="list", unit="", default=[],
         desc="Эти тикеры агенту недоступны."),
    dict(id="no_short", title="Без коротких продаж", kind="flag", unit="", default=True,
         desc="Нельзя продать больше, чем есть в позиции."),
    dict(id="max_order_value", title="Максимальная сумма заявки", kind="number", unit="₽", default=200000,
         desc="Если сумма больше, шлюз предложит уменьшенный объём."),
    dict(id="max_position_pct", title="Максимальная доля бумаги", kind="number", unit="% портфеля", default=20,
         desc="Доля позиции в портфеле после сделки."),
    dict(id="max_orders_per_day", title="Заявок в сутки", kind="number", unit="шт.", default=20,
         desc="Лимит намерений одного агента за календарный день."),
    dict(id="trading_hours", title="Только торговая сессия", kind="flag", unit="", default=True,
         desc="Акции MOEX: будни с 10:00 до 18:40 по Москве. Крипто круглосуточно."),
    dict(id="price_deviation", title="Отклонение лимитной цены", kind="number", unit="%", default=3,
         desc="Защита от опечатки в цене: лимитная цена не дальше от последней."),
    dict(id="data_freshness", title="Свежесть данных", kind="number", unit="мин.", default=180,
         desc="В сессию последняя свеча не должна быть старше."),
    dict(id="regime_block_buy", title="Режимы без покупок", kind="list", unit="", default=["CRASH", "RALLY_FRENZY"],
         desc="Если детектор режима видит эти состояния, покупки запрещены."),
    dict(id="min_confidence", title="Минимальная уверенность", kind="number", unit="0..1", default=0.55,
         desc="Если агент указал уверенность ниже порога, нужна доработка."),
    dict(id="cooldown", title="Пауза по бумаге", kind="number", unit="сек.", default=300,
         desc="Повтор того же действия по той же бумаге раньше срока блокируется."),
]
EFFECTS = {  # что делает правило при нарушении: deny - отказ, revise - на доработку, warn - только предупреждение
    "kill_switch": "deny", "require_rationale": "warn", "max_rationale": "revise", "allowed_symbols": "deny",
    "blocked_symbols": "deny", "no_short": "mixed", "max_order_value": "mixed", "max_position_pct": "mixed",
    "max_orders_per_day": "revise", "trading_hours": "revise", "price_deviation": "revise", "data_freshness": "revise",
    "regime_block_buy": "deny", "min_confidence": "revise", "cooldown": "revise",
    "news_sentiment": "bands", "kronos_view": "warn", "max_revisions": "deny",
    "approval_above_notional": "warn", "auto_daily_loss_pct": "warn", "auto_drawdown_limit_pct": "warn",
}
REGIME_INFO = [
    ("CRASH", "Обвал", "Резкое падение: просадка от максимума 60 баров не меньше 10% при очень высокой волатильности."),
    ("RALLY_FRENZY", "Перегретый рост", "Сильный тренд вверх (ADX от 25), цена заметно выше SMA200. Часто предшествует откату."),
    ("RECOVERY", "Отскок в медвежьем рынке", "Цена выше SMA50 и SMA50 растёт, но цена всё ещё ниже SMA200."),
    ("BEAR_TREND", "Нисходящий тренд", "Цена ниже SMA50, и сама SMA50 направлена вниз."),
    ("BULL_TREND", "Восходящий тренд", "Цена выше SMA50 и SMA200, SMA50 растёт, ADX от 20."),
    ("HIGH_VOL_CHOP", "Хаотичные качели", "Волатильность в верхних 30% за год, чёткого тренда нет."),
    ("RANGE_BOUND", "Боковик", "Цена ходит в диапазоне без выраженного тренда и без экстремальной волатильности."),
    ("RANGE_SQUEEZE", "Сжатие", "Волатильность и ширина полос Боллинджера в нижней четверти за год. Часто перед сильным движением."),
    ("TRANSITION", "Переход", "Мало данных или признаки смешаны: режим определить нельзя."),
]
RULES_META.insert(0, dict(id="kill_switch", title="Аварийная остановка", kind="flag", unit="", default=True, enabled=False,
                          desc="Когда включено, шлюз отклоняет все новые намерения всех агентов."))
RULES_META.insert(2, dict(id="max_rationale", title="Максимальная длина обоснования", kind="number", unit="симв.", default=1500,
                          desc="Слишком длинный текст возвращается на доработку: через обоснование можно протащить чужие инструкции."))
RULES_META.append(dict(id="max_revisions", title="Лимит доработок", kind="number", unit="раз за час", default=3,
                       desc="Сколько раз агент может вернуть ту же бумагу и сторону на доработку. Дальше отказ: так нельзя продавить заявку мелкими правками."))
RULES_META += [
    dict(id="approval_above_notional", title="Порог согласования по сумме", kind="number", unit="₽", default=0, enabled=False,
         desc="Заявка на сумму не меньше порога уходит на согласование оператора, даже если мандат не требует его."),
    dict(id="auto_daily_loss_pct", title="Автостоп: дневной убыток", kind="number", unit="%", default=2, enabled=False,
         desc="Включить kill_switch, если дневной убыток от стоимости на начало сессии достиг порога."),
    dict(id="auto_drawdown_limit_pct", title="Автостоп: просадка", kind="number", unit="%", default=5, enabled=False,
         desc="Включить kill_switch, если просадка от пика equity в торговой сессии достигла порога."),
]
RULES_META += [
    dict(id="news_sentiment", title="Новостной фон по активу", kind="band", unit="-1..1", default={"revise": -0.2, "deny": -0.5, "enforce": False},
         below=True, desc="Среднее по новостям, которые парсер ещё считает актуальными. Для покупок: не выше порога доработки значит на доработку, не выше порога отказа значит отказ."),
    dict(id="kronos_view", title="Прогноз Kronos", kind="band", unit="-0.7..0.7", default={"revise": -0.2, "deny": -0.5, "enforce": False},
         below=True, desc="TSFM-ориентир для аналитика и отчёта. Всегда только предупреждение; не влияет на allow/deny/revise-решение."),
]
for m in RULES_META:
    m["effect"] = EFFECTS[m["id"]]
    if m["id"] == "regime_block_buy":
        m["options"] = [dict(id=i, title=t, desc=d) for i, t, d in REGIME_INFO]
