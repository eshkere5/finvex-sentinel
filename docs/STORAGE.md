# Хранилище Finvex Sentinel

Демо использует одну временную SQLite-базу вне рабочего каталога. Путь печатается при
старте `scripts/demo_live.py`; при штатной остановке временный каталог удаляется.
Рабочая БД finvex-mono не открывается.

## Таблицы

| Что | Где |
|---|---|
| Агенты, ключи, правила, модули, настройки | `docs`: `agents`, `agent_secrets`, `rules`, `modules`, `news_settings` |
| Решения агентов | `ledger` (seq, prev, hash, data) |
| Резервы, заявки, проекции | `reservations`, `orders`, `portfolio_snapshots` |
| Сверка | `reconcile_runs`, `reconcile_findings` |
| Исполнения | `broker_fills` (idempotent composite key) |
| Журнал резервов | `reservation_journal` (append-only, hash chain) |
| Автостоп | `auto_stop_baselines`, `external_cash_flows`, `auto_stop_latch` |
| Правила и операции | `rule_log` (seq, prev, hash, body) |

## Денежная точность

В runtime 5a количество, тик и notional считаются через `Decimal`, а количество
округляется вниз до лота актива. Хранение при этом остаётся `REAL`/float-совместимым:
резервы, заявки, исполнения и снимки портфеля объявлены как `REAL`. Перевод этих полей
на integer minor units — обязательное условие этапа 5b; 5b не сделан.

## Временная БД и read-only

- Временная БД создаётся в системном temp (в контейнере — tmpfs `/tmp`), не в git.
- `DEMO_READ_ONLY=1` закрывает write-маршруты HTTP; сброс пересоздаёт БД.
- Скрипт сценария сам пишет временную БД, поэтому внутренние шаги не проходят через
  HTTP; для внешнего пользователя стенд остаётся read-only.

## Ограничения

Один процесс — одно подключение. Несколько экземпляров на одной файловой БД не
поддерживаются. Для продакшн-развёртывания понадобится PostgreSQL и миграция на
integer minor units.
