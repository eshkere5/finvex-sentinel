# Архитектура Finvex Sentinel

## Поток

```mermaid
flowchart LR
  CSV["Синтетические CSV<br/>BTCUSDT · SBER · AAPL"] --> MA["market_analysis<br/>контекст, режим, свечи"]
  MA --> GW["Gateway / guard<br/>allow · revise · deny · needs_approval"]
  GW -->|allow / approval| RT["Runtime 5a<br/>резерв · execution-gate"]
  RT --> PORT["PortfolioPort / BrokerPort<br/>demo или real_fake"]
  GW --> DB[("SQLite<br/>ledger · reservations · orders · rule_log")]
  PORT --> DB
  DB --> J["Журнал и аудит<br/>хэш-цепочки"]
  TSFM["TSFM-кэш<br/>q10 · q50 · q90"] -.->|справочно| MA
  RT --> UI["Сценарий · Контур исполнения<br/>Согласования · Журнал"]
```

## Модули backend

| Пакет | Назначение |
|---|---|
| `finvex/core` | модели, порты, проверки, календарь, Decimal-хелперы |
| `finvex/gateway` | guard, мандаты, согласования, ledger, автостоп, stop-all, композиция |
| `finvex/execution` | `PortfolioPort`/`BrokerPort`, demo, paper, real-fake, сверка, lifecycle резервов |
| `finvex/runtime.py` | верхнеуровневая композиция 5a: три счёта, резервы, execution-gate, фоновые циклы |
| `finvex/web` | HTTP API, статика React, demo UI, сценарий и TSFM-кэш |
| `finvex/analysis/kronos` | TSFM-адаптер и локальный vendor; в демо модель не запускается |
| `finvex/storage` | SQLite, миграции, репозитории и хэш-журналы |

Границы: `gateway` не импортирует `execution`; `runtime.py` — композиционный слой
верхнего уровня. UI и analysis не получают путь к брокеру. Это проверяют import-linter и
AST-тесты.

## Режимы исполнения

- `demo` — in-memory demo-портфель и брокер, без сети.
- `real_fake` — SQLite-проекция и детерминированный fake-брокер; unknown, частичное
  исполнение, отказ и сверка воспроизводимы.
- Реальный брокер не подключён. `gateway/factory.py` принудительно создаёт шлюз с
  `executor=None` и `execution_enabled=False`, а рабочая CLI-точка `finvex.app` удалена.

## Резерв и отправка

`Gateway.propose` различает `allow`, `revise`, `deny`, `needs_approval`. Для `allow` и
`needs_approval` создаётся ровно один резерв; `needs_approval` удерживает его до решения
оператора. Перед отправкой runtime проверяет lease, execution-gate, сессию актива и
held-резерв. Подтверждение, отказ, отмена и истечение связаны с резервом и ledger.
Неизвестный ответ брокера остаётся `unknown` до сверки; частичное исполнение не
превращается в `executed`.

## Автостоп и latch

Автостоп оценивает снимок брокера из цикла сверки, а не локальную проекцию. Дневной
убыток или просадка включает `kill_switch` актором «система» и сохраняет latch с причиной,
актором, run id и метриками. Ручное выключение `kill_switch` latch не снимает: следующий
тик снова включает остановку. Сброс возможен только оператором с подтверждением; запись
`autostop_latch_reset` уходит в хэш-журнал `rule_log`.

## Журналы и целостность

- `ledger` — решения агентов с хэш-цепочкой.
- `rule_log` — переключения правил, автостоп, stop-all, сброс latch.
- `reservation_journal` — append-only переходы резервов.
- `broker_fills` — идемпотентные исполнения с composite key.

Сценарий проверяет живую цепочку `rule_log`, затем портит **копию** БД и показывает
`ok=false`; живая временная БД не изменяется.

## UI

React/Vite UI раздаётся из committed static. Страница **«Сценарий»** получает
`GET /api/scenario`: список шагов, итог, `verdict_id`/`ledger_hash` и ссылки в журнал.
Кнопка сброса вызывает `POST /api/demo/reset`: demo-live процесс пересоздаёт временную БД,
runtime и сценарий, не перезапуская HTTP-сервер. В read-only режиме все write-маршруты,
кроме сброса, возвращают 403; сам сброс дополнительно требует `X-Operator-Token`
(значение из `FINVEX_OPERATOR_TOKEN`). API ограничен rate-limit.

## Наблюдаемость

`GET /api/runtime` отдаёт резервы, заявки, находки сверки, latch и последний автостоп.
`GET /api/tsfm/forecasts` отдаёт готовый кэш с q10/q50/q90, временем и версией модели;
`GET /api/tsfm` показывает статус «недоступна», если torch/веса отсутствуют.

## Ограничения архитектуры

- SQLite хранит деньги/количества в `REAL`; Decimal используется в runtime-расчётах.
  Integer minor units — условие этапа 5b, который не входит в демо.
- Демо-контур использует синтетические данные и не является торговым сигналом.
- Read-only/rate-limit — подготовка к хостингу, а не полноценный продакшн-периметр:
  TLS, аутентификацию оператора и внешний reverse proxy нужно добавить отдельно.
