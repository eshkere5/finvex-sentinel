"""Ступень 0: очистка текста и дедупликация. Без сети и без моделей."""
from __future__ import annotations

import hashlib
import html
import re
from html.parser import HTMLParser

_WS = re.compile(r"\s+")
_TOKEN = re.compile(r"[0-9a-zа-яё]+", re.I)


class _Strip(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list = []
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript"):
            self._skip += 1
        elif tag in ("p", "br", "div", "li"):
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript") and self._skip:
            self._skip -= 1

    def handle_data(self, data):
        if not self._skip:
            self.parts.append(data)


def clean_html(raw: str, limit: int = 5000) -> str:
    """Убирает теги, скрипты и стили, раскрывает сущности, схлопывает пробелы. Результат - обычный текст."""
    raw = str(raw or "")
    if "<" in raw:
        p = _Strip()
        try:
            p.feed(raw)
            p.close()
            raw = "".join(p.parts)
        except Exception:
            raw = re.sub(r"<[^>]*>", " ", raw)
    return _WS.sub(" ", html.unescape(raw)).strip()[:limit]


def tokens(text: str) -> list:
    return _TOKEN.findall(str(text or "").lower().replace("ё", "е"))


def text_hash(title: str, body: str = "") -> str:
    """Точный отпечаток: одинаковые заголовок и начало текста дают одинаковый хэш независимо от регистра и знаков."""
    norm = " ".join(tokens(title)) + "|" + " ".join(tokens(body)[:60])
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


def simhash(text: str, bits: int = 64) -> int:
    """SimHash по словам и парам соседних слов: похожие тексты дают близкие значения (малое расстояние Хэмминга)."""
    toks = tokens(text)
    feats = toks + [a + " " + b for a, b in zip(toks, toks[1:])]
    if not feats:
        return 0
    acc = [0] * bits
    for f in feats:
        h = int.from_bytes(hashlib.blake2b(f.encode("utf-8"), digest_size=8).digest(), "big")
        for i in range(bits):
            acc[i] += 1 if (h >> i) & 1 else -1
    return sum(1 << i for i in range(bits) if acc[i] > 0)


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")
