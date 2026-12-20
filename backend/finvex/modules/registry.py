"""Реестр модулей. Состояние хранится в data/gateway/modules.json.

Модуль включается только при включённых обязательных зависимостях и выключается, только если от него не зависят
другие включённые модули. По умолчанию все модули включены. Выключенный модуль закрывает свои API-маршруты;
защитный слой при выключении отказывает (fail-closed), а не пропускает заявки.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
from pathlib import Path
from typing import Optional

from finvex.storage import Doc

MODULES = [
 {
  "id": "data",
  "title": "Контекст рынка",
  "version": "1.1",
  "layer": "Данные",
  "standalone": True,
  "summary": "Котировки и рыночный контекст тикера (режим, волатильность, RSI).",
  "solves": "Единый источник цен для любого агента, без защитного слоя.",
  "analog": "Плоскость данных для агентов без доступа к портфелю.",
  "requires": [],
  "optional": [],
  "api": [
   "GET /gateway/v1/market?symbol=",
   "GET /api/market-context?symbol=",
   "GET /api/adapters"
  ],
  "ui": [
   "Активы",
   "Контекст в боковой панели"
  ],
  "owns": [
   "finvex/gateway/context.py",
   "finvex/gateway/prices.py"
  ]
 },
 {
  "id": "analytics",
  "title": "Аналитика",
  "version": "1.1",
  "layer": "Данные",
  "standalone": True,
  "summary": "Новостной фон и прогноз Kronos как вход для правил.",
  "solves": "Новости и прогноз как отдельный сигнал.",
  "analog": "",
  "requires": [],
  "optional": [
   "data"
  ],
  "api": [
   "GET /api/analytics",
   "PUT /api/analytics",
   "GET /api/news/board",
   "GET /api/news/sources",
   "POST /api/news/ingest"
  ],
  "ui": [
   "Правила аналитики",
   "Новости"
  ],
  "owns": [
   "finvex/gateway/analytics.py",
   "finvex/analysis/news/textutil.py",
   "finvex/analysis/news/fetcher.py",
   "finvex/analysis/news/feed_store.py",
   "finvex/analysis/news/stages.py",
   "finvex/analysis/news/pipeline.py"
  ]
 },
 {
  "id": "guard",
  "title": "Защитный слой",
  "version": "1.1",
  "layer": "Защита",
  "standalone": False,
  "summary": "Правила, проверка намерений, ключи агентов, журнал вердиктов.",
  "solves": "Предторговый контроль с объяснением и журналом.",
  "analog": "Предторговые контроли RTS 6 и SEC 15c3-5.",
  "requires": [
   "data"
  ],
  "optional": [
   "analytics"
  ],
  "api": [
   "POST /gateway/v1/propose",
   "GET /api/verdicts",
   "GET /api/rules",
   "GET /api/agents"
  ],
  "ui": [
   "Вердикты",
   "Правила",
   "Агенты"
  ],
  "owns": [
   "finvex/gateway/gateway.py",
   "finvex/gateway/rules.py",
   "finvex/gateway/agents.py",
   "finvex/gateway/decisions.py",
   "finvex/gateway/check_rules.py",
   "finvex/gateway/check_loader.py",
   "finvex/gateway/evidence.py",
   "finvex/gateway/autostop.py"
  ],
  "checks": [
   {"id": "rules", "factory": "finvex.gateway.check_rules:RulesPolicyCheck", "priority": 10, "required": True}
  ]
 },
 {
  "id": "mandate",
  "title": "Мандаты",
  "version": "0.1",
  "layer": "Управление",
  "standalone": False,
  "summary": "Сценарий пользователя: границы действий, объёмов, частоты и срока.",
  "solves": "Действия вне согласованного сценария отклоняются до защитного слоя.",
  "analog": "Policy-as-code и мандаты исполнения.",
  "requires": [
   "guard"
  ],
  "optional": [],
  "api": [
   "GET /api/mandates",
   "POST /api/mandates",
   "PATCH /api/mandates"
  ],
  "ui": [
   "Мандаты"
  ],
  "owns": [
   "finvex/gateway/mandates.py",
   "finvex/gateway/check_mandate.py",
   "finvex/gateway/approvals.py",
   "finvex/gateway/stop_all.py"
  ],
  "checks": [
   {"id": "mandate", "factory": "finvex.gateway.check_mandate:MandatePolicyCheck", "priority": 20, "required": False}
  ]
 },
 {
  "id": "verify",
  "title": "Проверка фактов",
  "version": "1.1",
  "layer": "Проверка",
  "standalone": False,
  "summary": "Сверка цен, изменения за день, RSI и волатильности из текста с рыночным контекстом.",
  "solves": "Галлюцинации и устаревшие данные в ответах ИИ.",
  "analog": "Guardrails AI, NeMo Guardrails.",
  "requires": [
   "data"
  ],
  "optional": [],
  "api": [
   "POST /gateway/v1/verify",
   "POST /api/verify",
   "GET /api/verify/stats"
  ],
  "ui": [
   "Факты"
  ],
  "owns": [
   "finvex/gateway/verify.py",
   "finvex/gateway/check_verify.py"
  ],
  "checks": [
   {"id": "verify", "factory": "finvex.gateway.check_verify:VerifyCheck", "priority": 30, "required": False}
  ]
 },
 {
  "id": "monitor",
  "title": "Мониторинг агентов",
  "version": "1.1",
  "layer": "Наблюдение",
  "standalone": False,
  "summary": "Доля остановленных намерений во времени, повторы, причины.",
  "solves": "Видно, какой агент ухудшается.",
  "analog": "Langfuse, Arize Phoenix.",
  "requires": [
   "guard"
  ],
  "optional": [],
  "api": [
   "GET /api/monitor"
  ],
  "ui": [
   "Мониторинг"
  ],
  "owns": [
   "finvex/gateway/monitor.py"
  ]
 },
 {
  "id": "ledger",
  "title": "Журнал и аудит",
  "version": "1.1",
  "layer": "Аудит",
  "standalone": False,
  "summary": "Проверка хэш-цепочки журнала решений.",
  "solves": "Доказать неизменность истории.",
  "analog": "Неизменяемый журнал (RTS 6).",
  "requires": [
   "guard"
  ],
  "optional": [],
  "api": [
   "GET /api/ledger"
  ],
  "ui": [
   "Аудит: журнал"
  ],
  "owns": [
   "finvex/gateway/ledger.py",
   "finvex/gateway/audit.py"
  ]
 },
 {
  "id": "comply",
  "title": "Комплаенс-отчётность",
  "version": "1.1",
  "layer": "Аудит",
  "standalone": False,
  "summary": "Сводка за период, покрытие контролей, CSV и JSON.",
  "solves": "Отчёт для комплаенса.",
  "analog": "",
  "requires": [
   "guard",
   "ledger"
  ],
  "optional": [],
  "api": [
   "GET /api/comply",
   "GET /api/comply/export.csv",
   "GET /api/comply/export.json"
  ],
  "ui": [
   "Аудит: отчётность"
  ],
  "owns": [
   "finvex/gateway/comply.py",
   "finvex/gateway/report.py"
  ]
 },
 {
  "id": "hub",
  "title": "Хаб агентов и чат",
  "version": "1.1",
  "layer": "Работа с агентами",
  "standalone": False,
  "summary": "Чат с аналитическим агентом и песочница.",
  "solves": "Проверка агентов без риска.",
  "analog": "",
  "requires": [
   "guard"
  ],
  "optional": [
   "analytics"
  ],
  "api": [
   "POST /api/chat",
   "POST /api/sandbox/run"
  ],
  "ui": [
   "Чат",
   "Песочница"
  ],
  "owns": [
   "finvex/web/sandbox.py",
   "finvex/web/chat.py",
   "finvex/gateway/mcp.py",
   "finvex/gateway/runner.py"
  ]
 }
]


class ModuleError(Exception):
    pass


class ModuleDisabled(ModuleError):
    def __init__(self, module_id: str) -> None:
        super().__init__(f"модуль «{module_id}» выключен")
        self.module_id = module_id


MANIFEST_KEYS = {"id", "title", "version", "layer", "standalone", "summary", "solves", "analog", "requires", "optional", "api", "ui", "owns"}

# Явный корень композиции gateway: эти файлы не принадлежат модулям,
# они собирают хранилища, проверки, порты и сервисы. Тест границ знает их поимённо.
GATEWAY_ROOT_FILES = frozenset({
    "finvex/gateway/__init__.py",
    "finvex/gateway/__main__.py",
    "finvex/gateway/composition.py",
    "finvex/gateway/services.py",
    "finvex/gateway/ports_impl.py",
    "finvex/gateway/factory.py",
    "finvex/gateway/clock.py",
    "finvex/gateway/models.py",
    "finvex/gateway/contracts.py",
    "finvex/gateway/contracts_adapter.py",
    "finvex/gateway/events.py",
    "finvex/gateway/evaluation.py",
})
# Порты, через которые модуль-владелец предоставляет операцию другому модулю.
PORT_OWNERS = {"ledger": "ledger", "monitor": "monitor"}
API_RE = re.compile(r"^(GET|POST|PUT|PATCH|DELETE) /[A-Za-z0-9_./?=&%-]*$")
ID_RE = re.compile(r"^[a-z][a-z0-9_-]{1,31}$")


def validate_manifests(items: list) -> list[str]:
    """Validate the public module contract; returns a list of errors instead of mutating state."""
    errors: list[str] = []
    ids: list[str] = []
    for n, m in enumerate(items):
        if not isinstance(m, dict):
            errors.append(f"manifest[{n}] is not an object")
            continue
        missing = MANIFEST_KEYS - set(m)
        if missing:
            errors.append(f"{m.get('id', n)}: missing {sorted(missing)}")
        mid = m.get("id")
        if not isinstance(mid, str) or not ID_RE.match(mid):
            errors.append(f"{mid!r}: invalid id")
        else:
            ids.append(mid)
        for key in ("title", "version", "layer", "summary"):
            if not isinstance(m.get(key), str) or not m.get(key).strip():
                errors.append(f"{mid}: {key} must be a non-empty string")
        for key in ("solves", "analog"):
            if not isinstance(m.get(key), str):
                errors.append(f"{mid}: {key} must be a string")
        if not isinstance(m.get("standalone"), bool):
            errors.append(f"{mid}: standalone must be boolean")
        for key in ("requires", "optional", "api", "ui", "owns"):
            if not isinstance(m.get(key), list) or not all(isinstance(x, str) and x for x in m.get(key, [])):
                errors.append(f"{mid}: {key} must be a list of non-empty strings")
        for api in m.get("api", []):
            if not API_RE.match(api):
                errors.append(f"{mid}: invalid API route {api!r}")
        if mid and mid in m.get("requires", []):
            errors.append(f"{mid}: depends on itself")
    if len(ids) != len(set(ids)):
        errors.append("duplicate module ids")
    known = set(ids)
    for m in items:
        mid = m.get("id")
        for dep in m.get("requires", []) + m.get("optional", []):
            if dep not in known:
                errors.append(f"{mid}: unknown dependency {dep}")
    graph = {m.get("id"): list(m.get("requires", [])) for m in items if m.get("id")}
    visiting, visited = set(), set()
    def walk(node: str) -> None:
        if node in visiting:
            errors.append(f"dependency cycle at {node}")
            return
        if node in visited:
            return
        visiting.add(node)
        for dep in graph.get(node, []):
            walk(dep)
        visiting.remove(node)
        visited.add(node)
    for node in graph:
        walk(node)
    return errors


class ModuleRegistry:
    def __init__(self, path: "str | Path | None" = None, manifests: Optional[list] = None, db=None) -> None:
        source = manifests or MODULES
        errors = validate_manifests(source)
        if errors:
            raise ModuleError("invalid module manifest: " + "; ".join(errors))
        self.path = Path(path) if path else None
        self._doc = Doc(db, "modules", self.path) if db is not None else None
        self._m = {m["id"]: m for m in source}
        self._lock = threading.RLock()
        self._enabled = {k: True for k in self._m}
        if self._doc is not None or (self.path and self.path.exists()):
            try:
                saved = self._doc.read() if self._doc is not None else json.loads(self.path.read_text(encoding="utf-8"))
                for k, v in (saved or {}).items():
                    if k in self._enabled and isinstance(v, bool):
                        self._enabled[k] = v
            except (OSError, ValueError, AttributeError):
                pass
        changed = True
        while changed:     # зависимый модуль не может остаться включённым без основы
            changed = False
            for k, m in self._m.items():
                if self._enabled[k] and any(not self._enabled.get(r, False) for r in m["requires"]):
                    self._enabled[k], changed = False, True

    def is_enabled(self, module_id: str) -> bool:
        with self._lock:
            return bool(self._enabled.get(module_id, False))

    def require(self, module_id: str) -> None:
        if not self.is_enabled(module_id):
            raise ModuleDisabled(module_id)

    def set_enabled(self, module_id: str, enabled: bool) -> list:
        with self._lock:
            if module_id not in self._m:
                raise ModuleError("неизвестный модуль")
            if enabled:
                missing = [r for r in self._m[module_id]["requires"] if not self._enabled[r]]
                if missing:
                    raise ModuleError("сначала включите: " + ", ".join(missing))
            else:
                users = [k for k, m in self._m.items() if self._enabled[k] and module_id in m["requires"]]
                if users:
                    raise ModuleError("от модуля зависят включённые: " + ", ".join(users))
            old = self._enabled[module_id]
            self._enabled[module_id] = enabled
            try:
                self._save()
            except OSError:
                self._enabled[module_id] = old
                raise ModuleError("не удалось сохранить состояние модулей")
            return self.list()

    def _save(self) -> None:
        if self._doc is not None:
            self._doc.write(self._enabled)
            return
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(self._enabled, f, ensure_ascii=False, indent=2)
            os.replace(tmp, self.path)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)

    def list(self) -> list:
        with self._lock:
            return [{**m, "enabled": self._enabled[k],
                     "can_enable": all(self._enabled[r] for r in m["requires"]),
                     "can_disable": not any(self._enabled[o] and k in x["requires"] for o, x in self._m.items())}
                    for k, m in self._m.items()]

    def capabilities(self) -> dict:
        with self._lock:
            return {"modules": [{"id": k, "version": m["version"], "api": m["api"]} for k, m in self._m.items() if self._enabled[k]]}
