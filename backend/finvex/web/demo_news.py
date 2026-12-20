"""Демо-лента новостей в памяти: те же формы ответов, что у SQLite-конвейера, но без сети и БД."""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from finvex.analysis.news.feed_store import normalize_settings


class DemoNews:
    def __init__(self, gw) -> None:
        self.gw = gw
        self._settings = normalize_settings({
            "enabled": False,
            "small_model": "demo-gate",
            "large_model": "demo-analyst",
        })
        self._sources = [{
            "id": "demo", "title": "Демо-лента", "url": "demo://in-memory",
            "kind": "rss", "enabled": 1, "poll_sec": 300, "builtin": 1,
            "last_fetch_at": None, "last_status": "ok", "last_error": None,
            "last_count": 0, "total_items": 0,
        }]

    def _now(self) -> datetime:
        return self.gw.clock()

    def _rows(self) -> list[dict]:
        rows, n = [], 0
        for symbol, item in (self.gw.analytics.all() or {}).items():
            for news in item.get("news") or []:
                n += 1
                score = float(news.get("score") or 0)
                materiality = float(news.get("materiality") or 0)
                rows.append({
                    "id": n + 1000,
                    "source_id": "demo",
                    "title": news.get("title") or f"Новость {symbol}",
                    "url": None,
                    "published_at": news.get("published_at"),
                    "fetched_at": self._now().isoformat(timespec="seconds"),
                    "stage": "analyzed",
                    "ticker": symbol,
                    "relevance": round(min(0.99, max(0.55, 0.55 + abs(score) * 0.35 + materiality * 0.10)), 2),
                    "event_type": news.get("category") or "other",
                    "sentiment": score,
                    "facts": [],
                    "analyst": {
                        "sentiment": score,
                        "materiality": materiality,
                        "category": news.get("category") or "other",
                        "ttl_hours": news.get("ttl_hours") or 4,
                        "summary": "Демо-оценка из памяти, без вызова модели.",
                        "suggested_action": "watch",
                    },
                    "gate_model": "demo-gate",
                    "analyst_model": "demo-analyst",
                    "pushed": 1,
                    "error": None,
                })
        return sorted(rows, key=lambda r: str(r["published_at"] or ""), reverse=True)

    def _watchlist(self) -> list[dict]:
        symbols = list((self.gw.analytics.all() or {}).keys())
        defaults = {w["symbol"]: w for w in self._settings.get("watchlist", [])}
        out, seen = [], set()
        for symbol in symbols + list(defaults):
            symbol = symbol.upper()
            if symbol in seen:
                continue
            seen.add(symbol)
            base = defaults.get(symbol) or {"symbol": symbol, "exchange": "Bybit" if symbol.endswith(("USDT", "USDC")) else "MOEX", "names": []}
            out.append(base)
        return out

    def settings(self) -> dict:
        return {**self._settings, "watchlist": self._watchlist()}

    def save_settings(self, patch: dict) -> dict:
        self._settings = normalize_settings({**self._settings, **(patch or {})})
        return self.settings()

    def sources(self) -> list:
        rows = self._rows()
        latest = rows[0]["published_at"] if rows else self._now().isoformat(timespec="seconds")
        self._sources[0].update({"last_fetch_at": latest, "last_count": len(rows), "total_items": len(rows), "last_status": "ok", "last_error": None})
        return [dict(x) for x in self._sources]

    def source(self, source_id: str) -> Optional[dict]:
        return next((dict(x) for x in self.sources() if x["id"] == source_id), None)

    def update_source(self, source_id: str, patch: dict) -> dict:
        row = self.source(source_id)
        if row is None:
            raise ValueError("источник не найден")
        for key in ("title", "url", "poll_sec", "enabled"):
            if key in patch:
                row[key] = patch[key]
        for i, cur in enumerate(self._sources):
            if cur["id"] == source_id:
                self._sources[i] = row
                break
        return row

    def add_source(self, title: str, url: str, poll_sec: int = 300) -> dict:
        title, url = str(title or "").strip()[:80], str(url or "").strip()
        if not title:
            raise ValueError("название источника обязательно")
        sid = "demo-" + str(len(self._sources) + 1)
        row = {"id": sid, "title": title, "url": url, "kind": "rss", "enabled": 1, "poll_sec": int(poll_sec),
               "builtin": 0, "last_fetch_at": None, "last_status": "ok", "last_error": None, "last_count": 0, "total_items": 0}
        self._sources.append(row)
        return dict(row)

    def delete_source(self, source_id: str) -> None:
        self._sources = [x for x in self._sources if x["id"] != source_id]

    def stage_counts(self) -> dict:
        n = len(self._rows())
        return {"analyzed": n} if n else {}

    def board(self, view: str = "large", symbol: str = "", limit: int = 100) -> list:
        if view == "dup":
            return []
        rows = self._rows()
        if symbol:
            rows = [r for r in rows if r["ticker"] == symbol.upper()]
        return rows[:max(1, min(int(limit), 300))]


class DemoPipeline:
    def __init__(self, news: DemoNews) -> None:
        self.news = news
        self.last_report = self._report()

    def _report(self) -> dict:
        return {"new": 0, "duplicates": 0, "gated": 0, "filtered": 0, "analyzed": len(self.news.board("all")),
                "pushed": 0, "errors": [], "notes": ["демо: сеть и модели не вызываются"], "ms": 0,
                "at": self.news._now().isoformat(timespec="seconds")}

    def run_once(self, force_collect: bool = False) -> dict:
        self.last_report = self._report()
        return {**self.last_report, "skipped": "демо-лента работает только в памяти"}

    def ingest_external(self, items) -> dict:
        return {"ok": True, "demo": True, "accepted": 0}
