# Интерфейс стенда

React, TypeScript, Tailwind и Vite. Как запустить, написано в [README репозитория](../README.md), как устроен слой ответов,
в [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

```powershell
npm ci
npm run dev          # разработка
npm run build        # проверка типов и сборка в dist
npm test             # построители графиков, метки, поток, цвета
npm run test:stand   # обход собранного стенда в браузере
npm run screenshots  # снимки для README
```

Экраны в `src` совпадают с рабочей версией Finvex. Код стенда лежит отдельно в `src/stand`.
