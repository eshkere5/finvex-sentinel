# Таблица для жюри

> **Шаблон — заполнить после получения условий соревнования.**

Критерии соревнования будут добавлены после получения формального списка; строки ниже
показывают, что именно Finvex Sentinel готов подтвердить и где это проверить. Колонка
«Критерий» заполняется после получения условий.

| Критерий (заполняется позже) | Что показано | Где проверить |
|---|---|---|
| — | Три актива: BTCUSDT, SBER, AAPL; синтетические CSV и demo/real-fake | `backend/configs/universe.yaml`, `backend/finvex/data/offline_candles/`, экран «Терминал» |
| — | Обычная заявка: allow → резерв → исполнение | `scripts/demo_live.py` шаг 1, экраны «Сценарий» и «Контур исполнения» |
| — | Частичное исполнение и consumed-резерв | шаг 2, `tests/test_stage5a_runtime.py`, экран «Контур исполнения» |
| — | Unknown и разрешение сверкой | шаг 3, `backend/tests/test_stage5_reconcile.py`, экран «Согласования» |
| — | Порог согласования и оператор | шаг 4, `backend/tests/test_stage5_step4.py`, экран «Согласования» |
| — | Дневной убыток → автостоп → latch → сброс | шаг 5, `backend/tests/test_stage5_autostop.py`, «Контур исполнения», «Правила» |
| — | Вне сессии: SBER/AAPL отказ, BTCUSDT 24/7 | шаг 6, `backend/tests/test_stage5a_runtime.py`, «Журнал и аудит» |
| — | Stop-all и возобновление | шаг 7, `backend/tests/test_stage5_stop_all.py`, «Агенты» |
| — | Хэш-цепочка и порча копии | шаг 8, `backend/tests/test_stage5_autostop.py`, `test_stage5a_restart.py`, «Журнал» |
| — | Рестарт: lease, резервы, unknown, latch | `backend/tests/test_stage5a_restart.py` |
| — | TSFM-кэш q10/q90, metadata, status unavailable | `docs/TSFM.md`, `GET /api/tsfm/forecasts`, экран «Аналитика» |
| — | Деньги не двигаются; реальный брокер недоступен | `docs/SECURITY.md`, `backend/finvex/gateway/factory.py`, `backend/tests/test_demo_repo.py` |
| — | Read-only, rate-limit, reset | `.env.hosting.example`, `backend/finvex/web/server.py`, `test_demo_repo.py`, экран «Сценарий» |
| — | Публичная гигиена: без личных путей/секретов, gitleaks и Markdown-ссылки | CI workflow, `scripts/check_markdown_links.py`, отчёт gitleaks |

## Быстрые ссылки

- Сценарий: `scripts/demo_live.py`, экран `#scenario`.
- Архитектура: [ARCHITECTURE.md](ARCHITECTURE.md).
- Безопасность: [SECURITY.md](SECURITY.md).
- TSFM: [TSFM.md](TSFM.md).
- Питч: [PITCH.md](PITCH.md).
