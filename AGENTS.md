# AGENTS.md — Finvex Sentinel

Демо-репозиторий Finvex. Рабочая БД, порты 8765/8771, реальные брокеры, ключи и LLM не
используются. Основной `finvex-mono` не изменяется из этого каталога.

## Правила

- Работать только с временными БД (`.venv`/`temp`/tmpfs) и портом `8780`.
- Не включать реальное исполнение: `gateway/factory.py` принудительно держит его off.
- Данные — синтетические; AAPL/BTCUSDT/SBER помечены `SYNTHETIC`.
- TSFM-кэш справочный; модель/веса не загружаются.
- Не коммитить `.env`, ключи, персональные пути, e-mail и рабочие БД.
- 5b (реальный брокер) не начинать.

## Команды

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -e ".[dev]"
make demo
make test
```

CI: тесты, import-linter, AST-границы, сборка UI, gitleaks `--redact`,
Markdown-ссылки и smoke-тест compose.

## Документы

См. [docs/README.md](docs/README.md).
