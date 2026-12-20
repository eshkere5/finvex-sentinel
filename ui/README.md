# Finvex UI (React + TypeScript + Tailwind + Vite)

Интерфейс оператора Finvex. Работает с API из `../backend` и содержит страницы:

- Терминал — цена, контекст, поток и метки вердиктов;
- Журнал и Аудит — вердикты, цепочка хэшей, причины остановки, выгрузки;
- Агенты — режимы, ключи, пауза/остановка и предупреждения;
- Мандаты — структура, окна, условия и хэши мандатов;
- Согласования — очередь задач и история решений оператора;
- Аналитик — диалог с аналитиком, песочница и проверка фактов;
- Аналитика — новости, оценки и TSFM/Kronos;
- Правила, Модули, Настройки — защитный слой, состав модулей и подключения.

## Разработка

1. Из корня монорепозитория установите backend:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev,crypto]"
```

2. Запустите Finvex:

```powershell
python -m finvex.web --root backend --demo
```

Демо откроется на `http://127.0.0.1:8765/` (для проверок используйте свободный порт).

3. В каталоге `ui` установите зависимости, скопируйте `.env.example` в `.env.local`
   и укажите токен из `<meta name="finvex-token">` открытой страницы Finvex.
   `FINVEX_URL` по умолчанию — `http://127.0.0.1:8765`.

```powershell
cd ui
npm ci
copy .env.example .env.local
npm run dev
```

Vite откроет `http://localhost:5173/` и проксирует `/api` и `/gateway` на backend.

## Сборка и установка в backend

```powershell
cd ui
npm run build
python scripts/install.py --finvex ../backend
```

Скрипт копирует `dist/assets` и `dist/index.html` в `finvex/web/static`; сервер
отдаёт `/assets/*` и вставляет интерфейсный токен в `index.html`. Повторный
запуск безопасен.

## Проверки

```powershell
npm run typecheck
npm run build
npm run test:chart-builders
npm run test:terminal-markers

# DOM-смоук поднимает demo-backend и Vite на свободных портах
npm run test:rules-dom
npm run test:approvals-dom
npm run test:agents-dom
npm run test:mobile-dom
```

`ui/scripts/dom-harness.mjs` сам ищет backend в `../backend` и Python в
`backend/.venv` или корневом `.venv`; путь можно задать через `FINVEX_PYTHON`.
