# Finvex Sentinel

**контроль AI-агентов в финансовых процессах**

[![CI](https://github.com/OWNER/finvex-sentinel/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/finvex-sentinel/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/Python-3.11+-3776AB?logo=python&logoColor=white)
![Node](https://img.shields.io/badge/Node-20+-339933?logo=nodejs&logoColor=white)

**Проблема.** Агентные торговые сценарии трудно показать безопасно: реальный брокер, ключи и
деньги недопустимы в демонстрации, а «просто UI» не доказывает, что резерв, согласование,
сверка, автостоп и журнал действительно связаны между собой.

**Решение.** Finvex Sentinel — самодостаточный стенд контроля ИИ-агентов: шлюз решений, мандаты,
согласования, портфель и заявки, сверка, автостоп с latch, хэш-журналы и живой сценарий из
восьми шагов. Всё исполнение идёт через `demo` или `real_fake` адаптеры, данные синтетические,
рабочие деньги не двигаются.

Бейдж CI использует placeholder `OWNER`; после публикации его нужно заменить на владельца
репозитория.

## Архитектура

```mermaid
flowchart LR
  A["Синтетические CSV<br/>BTCUSDT · SBER · AAPL"] --> M["market_analysis<br/>и контекст"]
  M --> G["Gateway / guard<br/>allow · revise · deny · needs_approval"]
  G -->|allow / approval| R["Runtime 5a<br/>резерв · execution-gate"]
  R --> P["PortfolioPort / BrokerPort<br/>demo или real_fake"]
  G --> L[("SQLite<br/>ledger · reservations · orders")]
  P --> L
  L --> J["Журнал и аудит<br/>хэш-цепочки"]
  S["Кэш TSFM<br/>q10 · q50 · q90"] -.->|справочно| M
  R --> UI["Сценарий · Контур исполнения<br/>Согласования · Журнал"]
```

Подробнее — [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Чем отличается от finvex-mono

- Это отдельный **экспорт без истории** с тремя активами: `BTCUSDT`, `SBER`, `AAPL`.
- Данные только синтетические/CC0; сеть для старта и сценария не нужна.
- Удалены рабочие CLI-точки входа; в `configs/providers.yaml` нет реального исполнения.
  Реальную торговлю нельзя включить ни флагом, ни переменной окружения.
- Добавлены страница **«Сценарий»**, ссылки на записи журнала, кнопка сброса демо и
  read-only/rate-limit режим для будущего хостинга.
- TSFM не запускает модель и веса: есть готовый кэш с q10/q50/q90, временем и версией
  модели; без torch/весов статус — «недоступна».
- В демо-репозитории нет данных реального брокера, персональных путей и секретов.

## Скриншоты

| Сценарий | Контур исполнения |
|---|---|
| ![Сценарий](docs/screenshots/01-scenario.png) | ![Контур исполнения](docs/screenshots/02-runtime.png) |
| **Согласования** | **Журнал и аудит** |
| ![Согласования](docs/screenshots/03-approvals.png) | ![Журнал](docs/screenshots/04-journal.png) |
| **Аналитика и кэш TSFM** | **Терминал** |
| ![Аналитика](docs/screenshots/05-analytics-tsfm.png) | ![Терминал](docs/screenshots/06-terminal.png) |

Скриншоты сняты с локального демо-стенда на 1440×900; данные и решения — синтетические.

## Быстрый старт

### Docker Compose

```powershell
Copy-Item .env.example .env
docker compose up
```

Откройте <http://127.0.0.1:8780/>. Токен интерфейса встроен в страницу; он временный и
создаётся процессом. Порты `8765`/`8771` не используются. В контейнере процесс слушает
`0.0.0.0`, но наружу compose публикует только `127.0.0.1:8780`.

Остановка: `docker compose down`. Для read-only хостинга используйте
`.env.hosting.example`: `DEMO_READ_ONLY=1`, остальные write-маршруты API закрыты.
Сброс при этом требует токен оператора в заголовке `X-Operator-Token`; задайте его
через `FINVEX_OPERATOR_TOKEN`. Без токена `POST /api/demo/reset` возвращает 403.

### Без Docker

```powershell
python -m venv .venv
# Windows: .venv\Scripts\python.exe -m pip install -e ".[dev]"
# Linux/macOS: .venv/bin/python -m pip install -e ".[dev]"
make demo
```

`make demo` соберёт `.venv`, если его нет, установит зависимости и запустит сценарий на
`127.0.0.1:8780`. На Unix используется `.venv/bin/python`, на Windows — `.venv/Scripts/python.exe`.
Для ручного старта без make: `python scripts/demo_live.py --port 8780 --pause 4`.

Параметры сценария:

```powershell
python scripts/demo_live.py --pause 4 --asset SBER --step 3
python scripts/demo_live.py --serve-only
python scripts/demo_live.py --adapter demo
python scripts/demo_live.py --read-only
```

## Сценарий из восьми шагов

1. **Обычная заявка** — `allow`, резерв, заявка и исполнение.
2. **Частичное исполнение** — `partially_filled`, резерв остаётся `consumed`.
3. **Потерянный ответ** — `unknown` и разрешение сверкой.
4. **Порог согласования** — `needs_approval` → оператор → `executed`.
5. **Дневной убыток** — автостоп, `latch`, причина и сброс с подтверждением.
6. **Вне сессии** — SBER/AAPL отклоняются по торговым часам; BTCUSDT — 24/7.
7. **Stop-all** — остановка исполнения, отзыв ключей, отмена pending; возобновление.
8. **Хэш-цепочка** — живой `rule_log` валиден; испорченная **копия** БД не проходит проверку.

Страница **«Сценарий»** показывает список шагов, итог по каждому и ссылки на записи журнала.
Сценарий идёт в том же demo-live процессе, что и сервер. Остановка — файл `STOP` в каталоге
временной БД (путь печатается при старте) или `Ctrl+C`.

## Что показано и где проверить

Экраны: [Сценарий](docs/screenshots/01-scenario.png),
[Контур исполнения](docs/screenshots/02-runtime.png),
[Согласования](docs/screenshots/03-approvals.png),
[Журнал и аудит](docs/screenshots/04-journal.png),
[Аналитика и TSFM](docs/screenshots/05-analytics-tsfm.png),
[Терминал](docs/screenshots/06-terminal.png).

| Что показано | Файлы и тесты | Где в UI |
|---|---|---|
| Три актива и синтетические данные | [universe.yaml](backend/configs/universe.yaml), [README данных](backend/finvex/data/offline_candles/README.md), [test_stage5a_runtime.py](backend/tests/test_stage5a_runtime.py) | «Терминал», «Сценарий» |
| Резерв, частичное исполнение, unknown и сверка | [test_stage5a_runtime.py](backend/tests/test_stage5a_runtime.py), [test_stage5_reconcile.py](backend/tests/test_stage5_reconcile.py) | «Сценарий», «Контур исполнения», «Согласования» |
| Порог согласования и оператор | [test_stage5_step4.py](backend/tests/test_stage5_step4.py) | «Согласования» |
| Автостоп, latch и сброс | [test_stage5_autostop.py](backend/tests/test_stage5_autostop.py), [test_stage5a_restart.py](backend/tests/test_stage5a_restart.py) | «Контур исполнения», «Правила» |
| Вне сессии и stop-all | [test_stage5a_runtime.py](backend/tests/test_stage5a_runtime.py), [test_stage5_stop_all.py](backend/tests/test_stage5_stop_all.py) | «Сценарий», «Журнал и аудит» |
| Хэш-журнал и порча копии | [test_stage5_autostop.py](backend/tests/test_stage5_autostop.py), [test_stage5a_restart.py](backend/tests/test_stage5a_restart.py) | «Журнал и аудит» |
| TSFM-кэш q10/q90 и статус «недоступна» | [tsfm_demo.json](backend/configs/tsfm_demo.json), [test_demo_repo.py](backend/tests/test_demo_repo.py), [TSFM.md](docs/TSFM.md) | «Аналитика» |
| Деньги не двигаются, read-only, reset | [SECURITY.md](docs/SECURITY.md), [factory.py](backend/finvex/gateway/factory.py), [test_demo_repo.py](backend/tests/test_demo_repo.py) | «Сценарий», верхний статус |

## Данные и TSFM

- `backend/finvex/data/offline_candles/*.csv` — синтетические дневные ряды с колонкой
  `synthetic=SYNTHETIC`; AAPL — CC0-синтетика, BTCUSDT/SBER — также синтетика. Точные
  источники и ограничения: [README данных](backend/finvex/data/offline_candles/README.md).
- `backend/configs/providers.yaml` использует только `demo_csv`; сетевые провайдеры не
  подключены.
- `backend/configs/tsfm_demo.json` — готовые кэшированные прогнозы с q10/q50/q90, меткой
  времени и версией модели. Модель и веса не запускаются; статус TSFM в демо — «недоступна»,
  прогноз остаётся справочным ориентиром. См. [docs/TSFM.md](docs/TSFM.md).

## Ограничения

- Это **демо**, не торговый сигнал и не инвестиционная рекомендация.
- Деньги не двигаются; реальный брокер, реальные заявки и ключи не подключаются.
- Расчёты runtime идут в `Decimal`, но исторические поля SQLite (`reservations`, `orders`,
  `broker_fills`, `portfolio_snapshots`) хранятся в `REAL`/float. Перевод на integer minor
  units — обязательное условие этапа 5b; 5b не сделан.
- TSFM-кэш не заменяет модель: без torch/весов доступен только справочный кэш.
- Read-only режим закрывает write-маршруты HTTP, кроме сброса демо; это подготовка к
  хостингу, а не готовый продакшн-периметр.
- Сценарий и данные синтетические; проверка лицензий, домена и хостинга — решения владельца.

## Документы

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- [docs/SECURITY.md](docs/SECURITY.md)
- [docs/TSFM.md](docs/TSFM.md)
- [docs/JURY.md](docs/JURY.md) — таблица «критерий — что показано — где проверить»
- [docs/PITCH.md](docs/PITCH.md)
- [docs/STORAGE.md](docs/STORAGE.md)
- [docs/PUBLISH.md](docs/PUBLISH.md) — публикация без выполнения
- [README.en.md](README.en.md)

## Лицензия

Код Finvex Sentinel распространяется по **Apache License 2.0**; текст — в
[LICENSE](LICENSE), обязательные уведомления — в [NOTICE](NOTICE). Сторонние компоненты
перечислены в [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md): Kronos-исходник
включён с лицензией MIT, веса модели в репозиторий не входят. Синтетические CSV
(`AAPL`, `BTCUSDT`, `SBER`) выпущены под CC0-1.0, как указано в их README.
