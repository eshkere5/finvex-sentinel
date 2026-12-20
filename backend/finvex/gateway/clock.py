"""Общие часы для demo/тестов."""
from __future__ import annotations

from datetime import datetime


class DemoClock:
    def __init__(self, t: datetime) -> None:
        self.t = t

    def __call__(self) -> datetime:
        return self.t
