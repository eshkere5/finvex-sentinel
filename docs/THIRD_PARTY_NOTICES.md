# Third-party inference source

Kronos upstream: https://github.com/shiyu-coder/Kronos

A minimal inference-only source snapshot from the supplied project archive is bundled under
`backend/finvex/analysis/kronos/_vendor/`. Its MIT license is preserved there in `LICENSE`; provenance and
original file hashes are in `UPSTREAM.json`. The exact upstream commit is unknown. Only the absolute
internal import in `model/kronos.py` was changed to a relative one.

Model weights are not redistributed and the demo does not load them. Check each selected Hugging Face
model card and license before redistribution or deployment. The upstream license does not define the
software license of Finvex Sentinel itself (Apache-2.0).

The demo candle files under `backend/finvex/data/offline_candles/` are synthetic and contain
no third-party market data; the AAPL/BTCUSDT/SBER series are released under CC0-1.0 as
described in their README. The repository software license is Apache-2.0; see LICENSE and
NOTICE.

## Основные зависимости

| Компонент | Где используется | Лицензия upstream |
|---|---|---|
| numpy | backend, расчёты | BSD-3-Clause |
| pandas | backend, свечи и таблицы | BSD-3-Clause |
| httpx | backend, HTTP-клиент | BSD-3-Clause |
| PyYAML | backend, конфиги | MIT |
| openai | backend, LLM-клиент (в демо не вызывается) | Apache-2.0 |
| feedparser | backend, новости (в демо не используется) | BSD-2-Clause |
| requests | backend, совместимость | Apache-2.0 |
| React / React DOM | UI | MIT |
| ECharts | UI, графики | Apache-2.0 |
| lightweight-charts | UI, свечи | Apache-2.0 |
| zustand | UI, состояние | MIT |
| Vite / TypeScript / Tailwind CSS | UI, сборка | MIT / Apache-2.0 / MIT |

Точные версии и тексты лицензий находятся в `ui/package-lock.json` и upstream-пакетах;
перед публикацией сверьте их с выбранным режимом распространения. Веса модели Kronos в
репозиторий и контейнер не входят; они не распространяются.
