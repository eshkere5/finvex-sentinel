"""Ступень 0: сбор RSS/Atom. Стандартная библиотека и httpx; ленты читаются как недоверенные данные."""
from __future__ import annotations

import hashlib
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Optional
from urllib.parse import urljoin

from finvex.analysis.news.textutil import clean_html
from finvex.core.urlguard import UnsafeUrl, check_llm_url

MAX_BYTES = 2_000_000
MAX_ITEMS = 100
UA = "Mozilla/5.0 (compatible; FinvexNews/1.0; +local)"


class FetchError(Exception):
    pass


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _text(el: Optional[ET.Element]) -> str:
    return "".join(el.itertext()).strip() if el is not None else ""


def _find(el: ET.Element, *names: str) -> Optional[ET.Element]:
    for ch in el:
        if _local(ch.tag) in names:
            return ch
    return None


def _date(s: str) -> Optional[str]:
    s = (s or "").strip()
    if not s:
        return None
    try:
        d = parsedate_to_datetime(s)
    except (TypeError, ValueError):
        try:
            d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc).isoformat(timespec="seconds")


def parse_feed(data: bytes) -> list:
    """RSS 2.0 и Atom. Документы с DOCTYPE/ENTITY отклоняются (защита от разворачивания сущностей)."""
    if b"<!doctype" in data[:4096].lower() or b"<!entity" in data[:65536].lower():
        raise FetchError("лента содержит DOCTYPE/ENTITY: отклонено")
    try:
        root = ET.fromstring(data)
    except ET.ParseError as exc:
        raise FetchError(f"не XML: {exc}")
    out = []
    for e in [e for e in root.iter() if _local(e.tag) in ("item", "entry")][:MAX_ITEMS]:
        title = clean_html(_text(_find(e, "title")), 300)
        if not title:
            continue
        link_el = _find(e, "link")
        link = (link_el.get("href") if link_el is not None and link_el.get("href") else _text(link_el))[:500]
        body = clean_html(_text(_find(e, "encoded", "content", "description", "summary")), 3000)
        guid = _text(_find(e, "guid", "id")) or hashlib.sha1(f"{link}|{title}".encode()).hexdigest()
        out.append({"guid": guid[:300], "title": title, "body": body, "url": link,
                    "published_at": _date(_text(_find(e, "pubDate", "published", "updated", "date")))})
    return out


def fetch_feed(url: str, timeout: float = 12.0) -> list:
    try:
        url = check_llm_url(url, resolve=True)
    except UnsafeUrl as exc:
        raise FetchError(f"адрес не разрешён: {exc}")
    import httpx
    headers = {"User-Agent": UA, "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*"}
    try:
        for _hop in range(4):          # редиректы идут вручную: каждый адрес проверяется так же, как исходный
            with httpx.stream("GET", url, timeout=timeout, follow_redirects=False, headers=headers) as r:
                if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("location"):
                    try:
                        url = check_llm_url(urljoin(url, r.headers["location"]), resolve=True)
                    except UnsafeUrl as exc:
                        raise FetchError(f"редирект не разрешён: {exc}")
                    continue
                if r.status_code != 200:
                    raise FetchError(f"HTTP {r.status_code}")
                buf = bytearray()
                for chunk in r.iter_bytes():
                    buf += chunk
                    if len(buf) > MAX_BYTES:
                        raise FetchError("лента больше 2 МБ")
                return parse_feed(bytes(buf))
        raise FetchError("слишком много редиректов")
    except httpx.HTTPError as exc:
        raise FetchError(f"{type(exc).__name__}: {str(exc)[:120]}")
