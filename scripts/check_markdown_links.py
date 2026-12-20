#!/usr/bin/env python3
"""Проверить относительные ссылки и изображения в отслеживаемых Markdown-файлах.

Без внешних зависимостей и без сетевых запросов. Пропускает внешние URL,
якоря, mailto и шаблоны; проверяет только локальные файлы/каталоги.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
FENCE = re.compile(r"^\s*(```|~~~)")
INLINE_CODE = re.compile(r"`+[^`]*`+")
INLINE_LINK = re.compile(r"!?\[[^\]]*\]\((?:<([^>]+)>|([^)\s]+))(?:\s+[\"'][^\"']*[\"'])?\)")
REFERENCE_LINK = re.compile(r"^\s*\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))")
SKIP_SCHEMES = ("http://", "https://", "mailto:", "tel:", "ftp:", "data:", "javascript:")


def _tracked_markdown() -> list[Path]:
    output = subprocess.check_output(["git", "-C", str(ROOT), "ls-files", "*.md"], text=True)
    return [ROOT / line for line in output.splitlines() if line]


def _targets(text: str):
    fenced = False
    for line_number, line in enumerate(text.splitlines(), start=1):
        if FENCE.match(line):
            fenced = not fenced
            continue
        if fenced:
            continue
        clean = INLINE_CODE.sub("", line)
        for match in INLINE_LINK.finditer(clean):
            yield line_number, match.group(1) or match.group(2)
        reference = REFERENCE_LINK.match(clean)
        if reference:
            yield line_number, reference.group(1) or reference.group(2)


def _skip(target: str) -> bool:
    value = target.strip().strip("<>")
    if not value or value.startswith("#") or value.startswith(SKIP_SCHEMES):
        return True
    if value.startswith("/") or any(char in value for char in ("*", "?", "{{", "}}")):
        return True
    return False


def main() -> int:
    errors: list[str] = []
    checked = 0
    for markdown in _tracked_markdown():
        if not markdown.is_file():
            continue
        text = markdown.read_text(encoding="utf-8", errors="replace")
        for line_number, target in _targets(text):
            if _skip(target):
                continue
            path_part = unquote(target.split("#", 1)[0].split("?", 1)[0].strip("<>"))
            if not path_part or "://" in path_part:
                continue
            checked += 1
            candidate = (markdown.parent / path_part).resolve()
            if not candidate.exists():
                errors.append(f"{markdown.relative_to(ROOT)}:{line_number}: {target}")
    if errors:
        print(f"Битые относительные ссылки ({len(errors)}):")
        print("\n".join(errors))
        return 1
    print(f"Markdown links OK: проверено {checked} локальных ссылок")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
