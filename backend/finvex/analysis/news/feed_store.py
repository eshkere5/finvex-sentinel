"""Хранилище новостного конвейера в SQLite: источники, заголовки, настройки."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from finvex.core.urlguard import UnsafeUrl, check_llm_url
from finvex.storage import Database, Doc
from finvex.storage.db import now_iso
from finvex.utils.errors import DuplicateError

# Три крупных открытых источника включены по умолчанию; остальные выключены, их можно включить в интерфейсе.
BUILTIN_SOURCES = [
    ("rbc", "РБК. Экономика", "https://rssexport.rbc.ru/rbcnews/news/30/full.rss", 1),
    ("interfax", "Интерфакс", "https://www.interfax.ru/rss.asp", 1),
    ("finam", "Финам. Новости компаний", "https://www.finam.ru/analysis/conews/rsspoint/", 1),
    ("forklog", "Forklog (крипто)", "https://forklog.com/feed/", 0),
    ("cointelegraph", "Cointelegraph (крипто)", "https://cointelegraph.com/rss", 0),
]
EVENT_TYPES = ("DIVIDENDS", "EARNINGS", "MA_DEAL", "GUIDANCE", "REGULATORY", "SANCTIONS", "MACRO", "MANAGEMENT", "INCIDENT", "LISTING", "OTHER")
DEFAULT_SETTINGS = {
    "enabled": False,            # без явного включения конвейер не ходит в сеть и не тратит токены
    "interval_sec": 60,
    "batch_size": 20,            # заголовков в одном запросе малой модели
    "max_small_calls": 5,        # запросов малой модели за цикл
    "max_large_calls": 10,       # запросов большой модели за цикл
    "relevance_threshold": 0.75,  # большая модель просыпается только выше этого значения
    "max_age_hours": 24,
    "small_model": "",           # пусто = модель из настроек LLM
    "large_model": "",
    "watchlist": [{"symbol": "SBER", "exchange": "MOEX", "names": ["Сбербанк", "Сбер", "Sberbank"]},
                  {"symbol": "GAZP", "exchange": "MOEX", "names": ["Газпром", "Gazprom"]},
                  {"symbol": "BTCUSDT", "exchange": "Bybit", "names": ["Bitcoin", "биткоин", "BTC"]}],
}
_ID = re.compile(r"^[a-z0-9_-]{2,40}$")
_SYM = re.compile(r"^[A-Z0-9_.-]{1,24}$")


class NewsConfigError(ValueError):
    pass


def _num(v, lo, hi, name, integer=False):
    try:
        x = float(v)
    except (TypeError, ValueError):
        raise NewsConfigError(f"{name}: нужно число")
    if x != x or not lo <= x <= hi:
        raise NewsConfigError(f"{name}: допустимо от {lo:g} до {hi:g}")
    return int(x) if integer else x


def normalize_settings(raw: Optional[dict]) -> dict:
    s = {**DEFAULT_SETTINGS, **{k: v for k, v in (raw or {}).items() if k in DEFAULT_SETTINGS}}
    out = {
        "enabled": bool(s["enabled"]),
        "interval_sec": _num(s["interval_sec"], 15, 3600, "interval_sec", True),
        "batch_size": _num(s["batch_size"], 1, 50, "batch_size", True),
        "max_small_calls": _num(s["max_small_calls"], 1, 20, "max_small_calls", True),
        "max_large_calls": _num(s["max_large_calls"], 0, 50, "max_large_calls", True),
        "relevance_threshold": _num(s["relevance_threshold"], 0, 1, "relevance_threshold"),
        "max_age_hours": _num(s["max_age_hours"], 1, 168, "max_age_hours", True),
        "small_model": str(s["small_model"] or "").strip()[:80],
        "large_model": str(s["large_model"] or "").strip()[:80],
    }
    wl, seen = [], set()
    for w in s["watchlist"] if isinstance(s["watchlist"], list) else []:
        sym = str((w or {}).get("symbol", "")).strip().upper()
        if not _SYM.match(sym):
            raise NewsConfigError(f"watchlist: неверный тикер {sym!r}")
        if sym in seen:
            continue
        seen.add(sym)
        names = [str(n).strip()[:40] for n in (w.get("names") or []) if str(n).strip()][:8]
        wl.append({"symbol": sym, "exchange": str(w.get("exchange", "")).strip()[:20], "names": names})
    if len(wl) > 40:
        raise NewsConfigError("watchlist: не больше 40 тикеров")
    out["watchlist"] = wl
    return out


class NewsStore:
    def __init__(self, db: Database) -> None:
        self.db = db
        self._settings_doc = Doc(db, "news_settings")
        self.seed_sources()

    # ---- настройки
    def settings(self) -> dict:
        try:
            return normalize_settings(self._settings_doc.read())
        except NewsConfigError:
            return normalize_settings(None)

    def save_settings(self, patch: dict) -> dict:
        new = normalize_settings({**self.settings(), **(patch or {})})
        self._settings_doc.write(new)
        return new

    # ---- источники
    def seed_sources(self) -> None:
        for sid, title, url, on in BUILTIN_SOURCES:
            self.db.execute("INSERT OR IGNORE INTO news_sources(id,title,url,kind,enabled,poll_sec,builtin) VALUES(?,?,?,?,?,300,1)", (sid, title, url, "rss", on))

    def sources(self) -> list:
        return self.db.query("SELECT * FROM news_sources ORDER BY builtin DESC, id")

    def source(self, sid: str) -> Optional[dict]:
        return self.db.one("SELECT * FROM news_sources WHERE id=?", (sid,))

    def update_source(self, sid: str, patch: dict) -> dict:
        cur = self.source(sid)
        if cur is None:
            raise NewsConfigError("источник не найден")
        title = str(patch.get("title", cur["title"])).strip()[:80] or cur["title"]
        url = str(patch.get("url", cur["url"])).strip()
        if url != cur["url"]:
            try:
                url = check_llm_url(url, resolve=False)
            except UnsafeUrl as exc:
                raise NewsConfigError(f"адрес: {exc}")
        poll = _num(patch.get("poll_sec", cur["poll_sec"]), 30, 86400, "poll_sec", True)
        enabled = 1 if patch.get("enabled", bool(cur["enabled"])) else 0
        self.db.execute("UPDATE news_sources SET title=?, url=?, poll_sec=?, enabled=? WHERE id=?", (title, url, poll, enabled, sid))
        return self.source(sid)

    def add_source(self, title: str, url: str, poll_sec: int = 300) -> dict:
        title = str(title or "").strip()[:80]
        if not title:
            raise NewsConfigError("название источника обязательно")
        try:
            url = check_llm_url(str(url or "").strip(), resolve=False)
        except UnsafeUrl as exc:
            raise NewsConfigError(f"адрес: {exc}")
        base = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:30] or "source"
        sid, n = (base if _ID.match(base) else "src-" + base), 1
        while self.source(sid):
            n += 1
            sid = f"{base}-{n}"[:40]
        if len(self.sources()) >= 30:
            raise NewsConfigError("не больше 30 источников")
        self.db.execute("INSERT INTO news_sources(id,title,url,kind,enabled,poll_sec,builtin) VALUES(?,?,?,?,1,?,0)",
                        (sid, title, url, "rss", _num(poll_sec, 30, 86400, "poll_sec", True)))
        return self.source(sid)

    def delete_source(self, sid: str) -> None:
        cur = self.source(sid)
        if cur is None:
            raise NewsConfigError("источник не найден")
        if cur["builtin"]:
            raise NewsConfigError("встроенный источник нельзя удалить, его можно выключить")
        self.db.execute("DELETE FROM news_sources WHERE id=?", (sid,))

    def ensure_push_source(self) -> str:
        self.db.execute("INSERT OR IGNORE INTO news_sources(id,title,url,kind,enabled,poll_sec,builtin) VALUES('ingest','Внешний ввод (API, n8n)','-','push',1,86400,1)")
        return "ingest"

    def mark_fetch(self, sid: str, ok: bool, count: int, error: str = "") -> None:
        self.db.execute("UPDATE news_sources SET last_fetch_at=?, last_status=?, last_error=?, last_count=?, total_items=total_items+? WHERE id=?",
                        (now_iso(), "ok" if ok else "error", error[:200] or None, count, count, sid))

    # ---- заголовки
    def recent_hashes(self, since_iso: str) -> "list[dict]":
        return self.db.query("SELECT id, text_hash, simhash FROM news_items WHERE fetched_at>=? ORDER BY id DESC LIMIT 3000", (since_iso,))

    def insert_item(self, **f: Any) -> Optional[int]:
        try:
            cur = self.db.execute(
                "INSERT INTO news_items(source_id,guid,url,title,body,published_at,fetched_at,text_hash,simhash,stage,dup_of) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (f["source_id"], f["guid"], f.get("url"), f["title"], f.get("body"), f.get("published_at"), f["fetched_at"], f["text_hash"], f["simhash"], f["stage"], f.get("dup_of")))
            return cur.lastrowid
        except DuplicateError:
            return None            # этот заголовок из этого источника уже был

    def items_by_stage(self, stage: str, limit: int) -> "list[dict]":
        return self.db.query("SELECT * FROM news_items WHERE stage=? ORDER BY id LIMIT ?", (stage, limit))

    def update_item(self, iid: int, **f: Any) -> None:
        cols = ", ".join(f"{k}=?" for k in f)
        self.db.execute(f"UPDATE news_items SET {cols} WHERE id=?", (*[json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v for v in f.values()], iid))

    def recent_facts(self, symbol: str, limit: int = 3) -> list:
        out = []
        for r in self.db.query("SELECT facts, title FROM news_items WHERE ticker=? AND stage IN ('gated','analyzed') ORDER BY id DESC LIMIT ?", (symbol, limit)):
            try:
                f = json.loads(r["facts"] or "[]")
            except ValueError:
                f = []
            out.append((f[0] if f else r["title"])[:160])
        return out

    def board(self, view: str = "large", symbol: str = "", limit: int = 100) -> list:
        where = {"large": "stage='analyzed' OR (stage='gated' AND relevance>?)", "gated": "stage IN ('gated','analyzed')", "all": "stage!='dup'", "dup": "stage='dup'"}.get(view, "stage!='dup'")
        params: list = [self.settings()["relevance_threshold"]] if "?" in where else []
        q = ("SELECT id,source_id,title,url,published_at,fetched_at,stage,ticker,relevance,event_type,sentiment,facts,analyst,gate_model,analyst_model,pushed,error "
             f"FROM news_items WHERE ({where})")
        if symbol:
            q += " AND ticker=?"
            params.append(symbol.upper())
        q += " ORDER BY id DESC LIMIT ?"
        params.append(max(1, min(int(limit), 300)))
        rows = self.db.query(q, params)
        for r in rows:
            for k in ("facts", "analyst"):
                try:
                    r[k] = json.loads(r[k]) if r[k] else None
                except ValueError:
                    r[k] = None
        return rows

    def stage_counts(self) -> dict:
        return {r["stage"]: r["n"] for r in self.db.query("SELECT stage, COUNT(*) AS n FROM news_items GROUP BY stage")}

    def prune(self, keep_days: int = 30) -> int:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=int(keep_days))).isoformat(timespec="seconds")
        return self.db.execute("DELETE FROM news_items WHERE fetched_at < ?", (cutoff,)).rowcount
