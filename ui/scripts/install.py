#!/usr/bin/env python3
# Установка собранного React-интерфейса в Finvex.
#
#     npm run build
#     python scripts/install.py --finvex ../backend
#
# Копирует dist/assets в finvex/web/static/assets и ставит dist/index.html
# на место finvex/web/static/index.html. Повторный запуск безопасен.
import argparse
import re
import shutil
import sys
from pathlib import Path

MARK = "# FINVEX-REACT-ASSETS"
IND = " " * 16
BLOCK = "\n".join([
    IND + MARK,
    IND + 'if method == "GET" and path.startswith("/assets/") and "/" not in path[8:] and ".." not in path:',
    IND + '    f = STATIC / "assets" / path[8:]',
    IND + "    if f.is_file():",
    IND + '        ctype = {".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".map": "application/json", ".woff2": "font/woff2"}.get(f.suffix, "application/octet-stream")',
    IND + "        return self._send(200, f.read_bytes(), ctype)",
    "",
])
ANCHOR = IND + 'if method == "GET" and path.startswith("/fonts/")'


def patch_server(p: Path) -> str:
    s = p.read_text(encoding="utf-8")
    if MARK in s:
        return "уже установлено"
    if ANCHOR not in s:
        sys.exit("не нашёл место вставки в server.py: добавьте раздачу /assets/ вручную (см. README)")
    p.write_text(s.replace(ANCHOR, BLOCK + ANCHOR, 1), encoding="utf-8")
    return "добавлена раздача /assets/"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--finvex", required=True, help="корень проекта Finvex (где лежит папка finvex/)")
    ap.add_argument("--dist", default=str(Path(__file__).resolve().parent.parent / "dist"))
    a = ap.parse_args()
    dist, static = Path(a.dist), Path(a.finvex) / "finvex" / "web" / "static"
    if not (dist / "index.html").is_file():
        sys.exit("нет dist/index.html: сначала выполните npm run build")
    if not static.is_dir():
        sys.exit(f"нет папки {static}")
    print("server.py:", patch_server(static.parent / "server.py"))
    if (static / "assets").exists():
        shutil.rmtree(static / "assets")
    shutil.copytree(dist / "assets", static / "assets")
    # Нормализуем EOL и пустые строки перед </body>, чтобы Windows-сборка не
    # давала ложный diff в CI из-за удалённого <script> и разного поведения Vite.
    index = (dist / "index.html").read_text(encoding="utf-8").replace("\r\n", "\n").replace("\r", "\n")
    index = re.sub(r"\n+</body>", "\n</body>", index)
    with (static / "index.html").open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(index)
    print("готово: перезапустите Finvex и откройте интерфейс.")


if __name__ == "__main__":
    main()
