# Публикация Finvex Sentinel

Инструкция **не выполнена** и не должна выполняться без явной команды владельца
«публикуй». Хостинг, GitHub Pages, replay-режим, Codespaces и Azure в этот репозиторий
не входят.

## 1. Предпубликационный чек-лист

- [ ] Рабочая директория: `finvex-sentinel`, ветка `main`, `git status` чистый.
- [ ] Лицензия Apache-2.0: `LICENSE` и `NOTICE` на месте; поле `license` есть в
  `pyproject.toml` и `ui/package.json`.
- [ ] В `docs/THIRD_PARTY_NOTICES.md` отмечены Kronos/MIT, основные зависимости,
  отсутствие весов и CC0 для синтетических CSV.
- [ ] `README.md`/`README.en.md` содержат «Finvex Sentinel», подзаголовок и ограничения.
- [ ] Нет `.env`, ключей, токенов, личных путей (`D:\`, `C:\Users`), e-mail и личных
  handle; в тестах допустимы только очевидные `example.com`-литералы.
- [ ] Нет ссылок на приватные ресурсы; `OWNER` в CI-бейдже заменяется после создания
  репозитория.
- [ ] Синтетические CSV помечены `synthetic=SYNTHETIC`; AAPL/BTCUSDT/SBER — CC0.
- [ ] Read-only reset требует `X-Operator-Token`; в `.env.hosting.example` задан
  `FINVEX_OPERATOR_TOKEN`.
- [ ] Готовы `Dockerfile`, `docker-compose.yml`, `.env.example`,
  `.env.hosting.example`.
- [ ] CI workflow содержит tests, import-linter, AST, UI build/static, gitleaks
  `--redact`, Markdown-ссылки и compose-smoke.

## 2. Локальные проверки перед push

```powershell
# из корня finvex-sentinel
.venv\Scripts\python.exe -m pytest -q -m "not requires_data" -W error::pytest.PytestUnhandledThreadExceptionWarning
$env:PYTHONPATH = "backend"; lint-imports --no-cache --no-logo
gitleaks git . --config .gitleaks.toml --redact --no-banner --log-opts="--all --diff-merges=first-parent"
.venv\Scripts\python.exe scripts/check_markdown_links.py
```

UI:

```powershell
cd ui
npm ci
npm run typecheck
npm run build
python ../ui/scripts/install.py --finvex ../backend
git status --short -- ../backend/finvex/web/static
```

Если Docker установлен:

```powershell
docker compose build
docker compose up -d
# дождитесь healthcheck и проверьте http://127.0.0.1:8780/
docker compose down -v
```

Если Docker на машине нет, compose-smoke остаётся обязательным job в CI; локально
проверяются YAML и fallback-запуск.

## 3. Создание репозитория

Команды выполняет владелец после отдельного подтверждения. Замените `OWNER` на
владельца/организацию GitHub.

```powershell
# 1) создать ПРИВАТНЫЙ репозиторий (без push кода)
gh repo create OWNER/finvex-sentinel --private --description "Finvex Sentinel: контроль AI-агентов в финансовых процессах"

# 2) добавить remote и запушить существующую локальную историю
git remote add origin https://github.com/OWNER/finvex-sentinel.git
git push -u origin main
```

Не используйте `git push --force`, не удаляйте ветки и не переписывайте историю.
Репозиторий создаётся приватным; публичный режим — только после проверки CI и
решения владельца.

## 4. Проверка CI

1. Открыть вкладку Actions репозитория.
2. Убедиться, что workflow **Finvex Sentinel CI** запустился на `main`/PR.
3. Проверить jobs: backend, ui, compose-smoke, gitleaks, изменения.
4. Дождаться зелёного `CI required`.
5. Если compose-smoke недоступен, это блокер; не публиковать репозиторий.
6. После стабильного CI можно включить branch protection с обязательным
   `CI required`.

## 5. Переход в публичный режим

Только по команде владельца:

```powershell
gh repo edit OWNER/finvex-sentinel --visibility public
```

Перед переключением ещё раз проверить:

- [ ] CI на последнем `main` зелёный.
- [ ] В репозитории нет секретов и приватных ссылок.
- [ ] `OWNER` заменён в README/README.en и CI badge.
- [ ] Apache-2.0/LICENSE/NOTICE и third-party notices актуальны.
- [ ] Synthetic/CC0 данные не содержат рыночных данных третьих лиц.
- [ ] Read-only reset и операторский токен задокументированы.
- [ ] Нет GitHub Pages, Codespaces, Azure и внешнего хостинга.

## 6. После публикации

- Проверить, что CI badge открывается и показывает успешный workflow.
- Проверить ссылки в README и docs на GitHub.
- Проверить, что `docker compose up` и `make demo` воспроизводятся из чистого clone.
- Зафиксировать версию/тег только при необходимости; тег не заменяет проверки.

## 7. Что не входит

- Хостинг и домен.
- GitHub Pages.
- Replay-режим.
- Codespaces.
- Azure.
- Реальный брокер, реальные деньги и этап 5b.

Эти пункты не реализуются и не публикуются в рамках текущей задачи.
