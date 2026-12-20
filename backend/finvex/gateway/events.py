"""Шина событий и счётчики работы модулей шлюза (только память и чтение, выдуманных событий нет)."""
from __future__ import annotations

import threading
import time
from collections import deque
from typing import Callable, Optional

BUCKET_S, BUCKETS, HOUR_S = 5, 12, 3600
ERROR_TTL_S = 900


class EventBus:
    def __init__(self, cap: int = 500, clock: Callable[[], float] = time.time) -> None:
        self.clock = clock
        self._ev: deque = deque(maxlen=cap)
        self._seq = 0
        self._cv = threading.Condition()
        self._hits: dict = {}                      # модуль -> deque (метка времени, мс или None)
        self._errors: dict = {}                    # модуль -> (метка времени, сообщение)

    @property
    def last_id(self) -> int:
        return self._seq

    def record(self, module: str, at: float, ms: Optional[float] = None) -> None:
        """Записать вызов с явной меткой времени. Нужен демо-наполнению и тестам; живые вызовы идут через touch/publish."""
        with self._cv:
            self._hits.setdefault(module, deque(maxlen=4000)).append((float(at), None if ms is None else float(ms)))

    def touch(self, module: str, ms: Optional[float] = None) -> None:
        self.record(module, self.clock(), ms)

    def fail(self, module: str, message: str) -> None:
        """Remember the last failure without changing the last-success timestamp."""
        with self._cv:
            self._errors[module] = (self.clock(), str(message)[:300])

    def publish(self, kind: str, data: dict, module: Optional[str] = None, ms: Optional[float] = None,
                action: Optional[str] = None, correlation_id: Optional[str] = None) -> int:
        with self._cv:
            self._seq += 1
            event = {"id": self._seq, "ts": round(self.clock(), 3), "kind": kind, "data": data}
            if module:
                event.update({"module": module, "action": action, "duration_ms": None if ms is None else round(float(ms), 2),
                              "correlation_id": correlation_id})
                self._hits.setdefault(module, deque(maxlen=4000)).append((self.clock(), None if ms is None else float(ms)))
            self._ev.append(event)
            self._cv.notify_all()
            return self._seq

    def since(self, last_id: int) -> list:
        with self._cv:
            return [e for e in self._ev if e["id"] > last_id]

    def wait(self, last_id: int, timeout: float) -> list:
        with self._cv:
            if self._seq <= last_id:
                self._cv.wait(timeout)
            return [e for e in self._ev if e["id"] > last_id]

    def activity(self, modules: list) -> dict:
        """По модулю: давность последнего вызова, вызовы за минуту и час, 12 корзин по 5 с, средняя и p95 задержка за час (мс)."""
        now = self.clock()
        out = {}
        with self._cv:
            for m in modules:
                hits = list(self._hits.get(m, ()))
                buckets = [0] * BUCKETS
                hour = [(t, ms) for t, ms in hits if 0 <= now - t < HOUR_S]
                for t, _ in hour:
                    if now - t < BUCKET_S * BUCKETS:
                        buckets[BUCKETS - 1 - int((now - t) // BUCKET_S)] += 1
                lat = sorted(ms for _, ms in hour if ms is not None)
                out[m] = {"last_ago_s": round(now - hits[-1][0], 1) if hits else None, "per_min": sum(buckets), "calls_1h": len(hour), "buckets": buckets,
                          "bucket_sec": BUCKET_S, "bucket_count": BUCKETS, "window_sec": BUCKET_S * BUCKETS,
                          "avg_ms": round(sum(lat) / len(lat), 1) if lat else None, "p95_ms": round(lat[min(len(lat) - 1, int(0.95 * len(lat)))], 1) if lat else None}
        return out

    def history(self, module: str, limit: int = 100) -> list:
        """Recent calls for one module, newest first. Only real touches are stored."""
        with self._cv:
            hits = list(self._hits.get(module, ()))
        return [{"ts": round(t, 3), "ms": None if ms is None else round(float(ms), 2)} for t, ms in reversed(hits[-max(1, min(int(limit), 500)):])]

    def health(self, modules: list) -> dict:
        """Health per module: last call, last failure and a conservative state."""
        now = self.clock()
        out = {}
        with self._cv:
            for m in modules:
                hits = list(self._hits.get(m, ()))
                error = self._errors.get(m)
                last_hit = hits[-1][0] if hits else None
                err_ago = None if error is None else round(now - error[0], 1)
                active = last_hit is not None and now - last_hit < 300
                stale_error = (error is not None and (last_hit is None or error[0] >= last_hit)
                               and now - error[0] < ERROR_TTL_S)
                out[m] = {
                    "state": "error" if stale_error else ("active" if active else "idle"),
                    "last_call_ago_s": None if last_hit is None else round(now - last_hit, 1),
                    "last_error": None if error is None else error[1],
                    "last_error_ago_s": err_ago,
                }
        return out
