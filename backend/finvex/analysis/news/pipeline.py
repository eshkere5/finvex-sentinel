"""Трёхступенчатый новостной конвейер.

0. Сбор: RSS и внешний ввод, очистка HTML, отсев дублей (точный хэш и SimHash). Моделей нет, затрат нет.
1. Малая модель: пакет заголовков + контекст Finvex -> строгий JSON с релевантностью по тикерам из списка наблюдения.
2. Большая модель: только для событий с релевантностью выше порога; результат (оценка, срок жизни) уходит в аналитику шлюза.

Конвейер ничего не отправляет брокеру и не создаёт заявок. Всё состояние лежит в SQLite (таблицы news_*).
"""
from __future__ import annotations

import json
import logging
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

from finvex.analysis.news.feed_store import NewsStore
from finvex.analysis.news.fetcher import FetchError, fetch_feed
from finvex.analysis.news.stages import ANALYST_SYSTEM, GATE_SYSTEM, build_analyst_prompt, build_gate_prompt, parse_analyst, parse_gate
from finvex.analysis.news.textutil import clean_html, hamming, simhash, text_hash

log = logging.getLogger(__name__)
SIMHASH_MAX_DISTANCE = 3
DEDUP_WINDOW_H = 72
MIN_GATE_RELEVANCE = 0.3           # ниже этого значения заголовок считается шумом и в борд «прошли малую модель» не попадает
LlmCall = Callable[[str, str], str]


def _utc() -> datetime:
    return datetime.now(timezone.utc)


class NewsPipeline:
    def __init__(self, store: NewsStore, *, small_llm: Optional[LlmCall] = None, large_llm: Optional[LlmCall] = None,
                 context: Optional[Callable[[], dict]] = None, sink: Optional[Callable[[str, dict], object]] = None,
                 kronos: Optional[Callable[[str], Optional[dict]]] = None, fetch: Callable[[str], list] = fetch_feed,
                 clock: Callable[[], datetime] = _utc) -> None:
        self.store, self.small, self.large = store, small_llm, large_llm
        self.context, self.sink, self.kronos, self.fetch, self.clock = context, sink, kronos, fetch, clock
        self._lock = threading.Lock()
        self.last_report: dict = {}

    # ---- ступень 0
    def _ingest(self, source_id: str, raw_items: list, now: datetime, max_age_h: int, report: dict) -> int:
        since = (now - timedelta(hours=DEDUP_WINDOW_H)).isoformat(timespec="seconds")
        recent = [(r["id"], r["text_hash"], int(r["simhash"], 16)) for r in self.store.recent_hashes(since)]
        by_hash = {h: i for i, h, _ in recent}
        added = 0
        for it in raw_items:
            title, body = clean_html(it.get("title"), 300), clean_html(it.get("body"), 3000)
            if not title:
                continue
            pub = it.get("published_at")
            if pub:
                try:
                    if datetime.fromisoformat(pub) < now - timedelta(hours=max_age_h):
                        report["too_old"] += 1
                        continue
                except ValueError:
                    pub = None
            h, sh = text_hash(title, body), simhash(title + " " + body[:300])
            dup = by_hash.get(h)
            if dup is None:
                dup = next((i for i, _h, s in recent if hamming(s, sh) <= SIMHASH_MAX_DISTANCE), None)
            iid = self.store.insert_item(source_id=source_id, guid=str(it.get("guid") or h)[:300], url=it.get("url"), title=title, body=body, published_at=pub,
                                         fetched_at=now.isoformat(timespec="seconds"), text_hash=h, simhash=f"{sh:016x}", stage="dup" if dup else "new", dup_of=dup)
            if iid is None:
                continue
            added += 1
            report["duplicates" if dup else "new"] += 1
            if dup is None:
                recent.append((iid, h, sh))
                by_hash[h] = iid
        return added

    def collect(self, now: datetime, report: dict, force: bool = False) -> None:
        s = self.store.settings()
        for src in self.store.sources():
            if src["kind"] != "rss" or not src["enabled"]:
                continue
            if not force and src["last_fetch_at"]:
                try:
                    if now < datetime.fromisoformat(src["last_fetch_at"]) + timedelta(seconds=src["poll_sec"]):
                        continue
                except ValueError:
                    pass
            try:
                n = self._ingest(src["id"], self.fetch(src["url"]), now, s["max_age_hours"], report)
                self.store.mark_fetch(src["id"], True, n)
                report["sources_ok"] += 1
            except FetchError as exc:
                self.store.mark_fetch(src["id"], False, 0, str(exc))
                report["errors"].append(f'{src["id"]}: {exc}')
            except Exception as exc:    # источник не должен ронять цикл
                self.store.mark_fetch(src["id"], False, 0, f"{type(exc).__name__}: {exc}")
                report["errors"].append(f'{src["id"]}: {type(exc).__name__}')

    def ingest_external(self, items: list) -> dict:
        """Внешний ввод (API, n8n): та же очистка и дедупликация, источник 'ingest'."""
        if not isinstance(items, list) or len(items) > 100:
            raise ValueError("ожидается список до 100 записей")
        sid = self.store.ensure_push_source()
        rep = {"new": 0, "duplicates": 0, "too_old": 0}
        clean = [{"title": str(i.get("title", ""))[:600], "body": str(i.get("body", ""))[:8000], "url": str(i.get("url", ""))[:500],
                  "guid": i.get("guid"), "published_at": i.get("published_at")} for i in items if isinstance(i, dict)]
        with self._lock:
            self._ingest(sid, clean, self.clock(), self.store.settings()["max_age_hours"], rep)
        return rep

    # ---- ступень 1
    def _context(self, s: dict) -> dict:
        ctx = dict(self.context() if self.context else {})
        ctx["watchlist"] = s["watchlist"]
        ctx["recent_facts"] = {w["symbol"]: f for w in s["watchlist"] if (f := self.store.recent_facts(w["symbol"]))}
        return ctx

    def gate(self, s: dict, report: dict) -> None:
        if self.small is None:
            report["notes"].append("малая модель не настроена: заголовки ждут на ступени 1")
            return
        symbols = {w["symbol"] for w in s["watchlist"]}
        if not symbols:
            report["notes"].append("список наблюдения пуст")
            return
        ctx = self._context(s)
        for _ in range(s["max_small_calls"]):
            batch = self.store.items_by_stage("new", s["batch_size"])
            if not batch:
                return
            try:
                res, rejected = parse_gate(self.small(GATE_SYSTEM, build_gate_prompt(ctx, batch)), {b["id"] for b in batch}, symbols)
            except Exception as exc:      # ошибка модели или сети: заголовки не теряются, помечаются и не зацикливаются
                for b in batch:
                    self.store.update_item(b["id"], stage="error", error=f"ступень 1: {str(exc)[:160]}")
                report["errors"].append(f"малая модель: {str(exc)[:120]}")
                report["gate_errors"] += 1
                continue
            report["rejected"] += rejected
            stamp = self.clock().isoformat(timespec="seconds")
            for b in batch:
                g = res.get(b["id"])
                if g and g["relevance"] >= MIN_GATE_RELEVANCE:
                    self.store.update_item(b["id"], stage="gated", ticker=g["ticker"], relevance=g["relevance"], event_type=g["event_type"],
                                           sentiment=g["sentiment"], facts=g["facts"], gate_model=s["small_model"] or "default", gate_at=stamp)
                    report["gated"] += 1
                else:
                    self.store.update_item(b["id"], stage="filtered", relevance=g["relevance"] if g else 0.0, ticker=g["ticker"] if g else None, gate_at=stamp)
                    report["filtered"] += 1

    # ---- ступень 2
    def analyze(self, s: dict, report: dict) -> None:
        if s["max_large_calls"] <= 0:
            return
        rows = [r for r in self.store.items_by_stage("gated", 200) if (r["relevance"] or 0) > s["relevance_threshold"]]
        if rows and self.large is None:
            report["notes"].append("большая модель не настроена: события выше порога ждут на ступени 2")
            return
        ctx = self._context(s)
        for r in rows[: s["max_large_calls"]]:
            gate = {"ticker": r["ticker"], "relevance": r["relevance"], "event_type": r["event_type"], "sentiment": r["sentiment"], "facts": json.loads(r["facts"] or "[]")}
            kr = self.kronos(r["ticker"]) if self.kronos else None
            try:
                a = parse_analyst(self.large(ANALYST_SYSTEM, build_analyst_prompt(r, gate, ctx, kr)))
            except Exception as exc:
                self.store.update_item(r["id"], stage="error", error=f"ступень 2: {str(exc)[:160]}")
                report["errors"].append(f"большая модель: {str(exc)[:120]}")
                continue
            pushed = 0
            if self.sink is not None:
                try:
                    pushed = 1 if self.sink(r["ticker"], {"sentiment": a["sentiment"], "materiality": a["materiality"], "category": a["category"], "ttl_hours": a["ttl_hours"],
                                                          "title": r["title"], "time": r["published_at"] or r["fetched_at"]}) else 0
                except Exception as exc:
                    report["errors"].append(f"аналитика шлюза: {str(exc)[:120]}")
            self.store.update_item(r["id"], stage="analyzed", analyst=a, analyst_model=s["large_model"] or "default", analyst_at=self.clock().isoformat(timespec="seconds"), pushed=pushed)
            report["analyzed"] += 1
            report["pushed"] += pushed

    def run_once(self, force_collect: bool = False) -> dict:
        if not self._lock.acquire(blocking=False):
            return {"skipped": "цикл уже выполняется"}
        try:
            t0, now, s = time.perf_counter(), self.clock(), self.store.settings()
            rep = {"new": 0, "duplicates": 0, "too_old": 0, "gated": 0, "filtered": 0, "analyzed": 0, "pushed": 0, "rejected": 0, "gate_errors": 0,
                   "sources_ok": 0, "errors": [], "notes": []}
            self.collect(now, rep, force_collect)
            self.gate(s, rep)
            self.analyze(s, rep)
            rep["ms"] = round((time.perf_counter() - t0) * 1000)
            rep["at"] = now.isoformat(timespec="seconds")
            self.last_report = rep
            return rep
        finally:
            self._lock.release()


class NewsScheduler(threading.Thread):
    """Фоновый запуск. Настройки читаются каждый цикл: включение в интерфейсе действует без перезапуска."""

    def __init__(self, pipeline: NewsPipeline, allowed: Callable[[], bool] = lambda: True) -> None:
        super().__init__(daemon=True, name="finvex-news")
        self.p, self.allowed, self.stop_event = pipeline, allowed, threading.Event()
        self._next = 0.0

    def run(self) -> None:
        while not self.stop_event.wait(2.0):
            try:
                s = self.p.store.settings()
                if s["enabled"] and self.allowed() and time.monotonic() >= self._next:
                    self._next = time.monotonic() + s["interval_sec"]
                    self.p.run_once()
            except Exception:
                log.exception("цикл новостей")

    def stop(self) -> None:
        self.stop_event.set()
