"""Загрузка проверок из манифестов модулей. Живёт в gateway-слое, не в core."""
from __future__ import annotations

import importlib

from finvex.core.check_registry import CheckRegistry


def load_checks(gateway) -> CheckRegistry:
    from finvex.modules.registry import MODULES
    reg = CheckRegistry()
    loaded: set[str] = set()
    for module in MODULES:
        for spec in module.get("checks") or []:
            key = str(spec.get("id") or "")
            if not key or key in loaded:
                continue
            path, _, attr = str(spec.get("factory") or "").partition(":")
            if not path or not attr:
                continue
            factory = getattr(importlib.import_module(path), attr)
            reg.register(factory(gateway))
            loaded.add(key)
    reg._checks.sort(key=lambda c: (int(c.priority), c.id))
    return reg
