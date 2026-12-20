"""Процессный lease фоновых циклов с fencing-токеном.

Один и тот же ключ (например, ``reconcile:paper``) может быть активен только
в одном сервисе. При повторном старте выдаётся новый fencing-токен; старый
поток перед каждым тиком проверяет, что его токен всё ещё последний, и
останавливается, если владение потеряно.
"""
from __future__ import annotations

import itertools
import threading


def stop_worker(stop_event: threading.Event, thread: threading.Thread | None,
                timeout: float = 2.0) -> bool:
    """Set the stop event and join a background loop with a bounded wait."""
    stop_event.set()
    if thread is None:
        return True
    thread.join(timeout)
    return not thread.is_alive()


class BackgroundLease:
    _guard = threading.RLock()
    _active: dict[str, tuple[int, int]] = {}
    _counter = itertools.count(1)

    def __init__(self, key: str, owner: object) -> None:
        self.key = key
        self.owner = id(owner)
        self.token: int | None = None

    def acquire(self) -> bool:
        with self._guard:
            if self.key in self._active:
                return False
            self.token = next(self._counter)
            self._active[self.key] = (self.owner, self.token)
            return True

    def valid(self) -> bool:
        with self._guard:
            return self.token is not None and self._active.get(self.key) == (self.owner, self.token)

    def release(self) -> None:
        with self._guard:
            if self.token is not None and self._active.get(self.key) == (self.owner, self.token):
                del self._active[self.key]
            self.token = None
