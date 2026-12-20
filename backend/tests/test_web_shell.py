"""Оболочка сервера: gzip, Vary, ETag/304, HEAD, Cache-Control, порог 860 Б."""
import gzip
import http.client
import re
import threading
from pathlib import Path

import pytest

from finvex.web.server import STATIC, make_server
from tests.test_gateway import mk


def _request(port: int, method: str, path: str, headers: dict | None = None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    conn.request(method, path, headers=headers or {})
    resp = conn.getresponse()
    body = resp.read()
    hdrs = {k.lower(): v for k, v in resp.getheaders()}
    status = resp.status
    conn.close()
    return status, hdrs, body


def _asset() -> str:
    files = sorted((STATIC / "assets").glob("index-*.js")) if (STATIC / "assets").is_dir() else []
    if not files:
        pytest.skip("нет собранных assets — сначала npm run build")
    return f"/assets/{files[0].name}"


@pytest.fixture
def srv(tmp_path):
    gw, _ = mk(tmp_path / "gw")
    root = tmp_path / "p"
    (root / "configs").mkdir(parents=True)
    (root / "configs/providers.yaml").write_text("market_data: {}\nexecution: {type: disabled, enabled: false}\n", encoding="utf-8")
    s = make_server(gw, "127.0.0.1", 0, tmp_path / "out", root)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    port = s.server_address[1]
    _, _, page = _request(port, "GET", "/")
    token = re.search(rb'name="finvex-token" content="([^"]+)"', page).group(1).decode()
    yield gw, port, {"X-Token": token}, page.decode("utf-8")
    s.shutdown()
    s.server_close()


def test_gzip_only_when_accepted(srv):
    _, port, _, page = srv
    status, h, body = _request(port, "GET", "/", {"Accept-Encoding": "gzip"})
    assert status == 200
    assert h["content-encoding"] == "gzip"
    assert "accept-encoding" in h["vary"].lower()
    assert h["content-length"] == str(len(body))
    assert gzip.decompress(body).decode("utf-8") == page

    _, plain_headers, plain = _request(port, "GET", "/")
    assert "content-encoding" not in plain_headers
    assert "accept-encoding" in plain_headers["vary"].lower()
    assert plain.decode("utf-8") == page


def test_gzip_q_zero_is_refusal(srv):
    _, port, _, page = srv
    for value in ("gzip;q=0", "gzip; q=0.0", "br, gzip;q=0", "*;q=0"):
        status, h, body = _request(port, "GET", "/", {"Accept-Encoding": value})
        assert status == 200
        assert "content-encoding" not in h, value
        assert body.decode("utf-8") == page, value


def test_gzip_q_half_is_accepted(srv):
    _, port, _, _ = srv
    status, h, _ = _request(port, "GET", "/", {"Accept-Encoding": "br;q=1, gzip;q=0.5"})
    assert status == 200
    assert h["content-encoding"] == "gzip"


def test_vary_on_uncompressed_compressible(srv):
    _, port, tok, _ = srv
    for path in ("/", "/robots.txt", "/favicon.svg"):
        status, h, _ = _request(port, "GET", path, {"Accept-Encoding": "gzip"} if path != "/" else None)
        assert status == 200
        assert "accept-encoding" in h.get("vary", "").lower(), path
        if path != "/":
            assert "content-encoding" not in h, path

    status, h, _ = _request(port, "GET", "/api/state", {**tok, "Accept-Encoding": "gzip"})
    assert status == 200
    assert "accept-encoding" in h.get("vary", "").lower()

    asset = _asset()
    _, h, _ = _request(port, "GET", asset)
    status, h304, body = _request(port, "GET", asset, {"If-None-Match": h["etag"]})
    assert status == 304 and body == b""
    assert "accept-encoding" in h304.get("vary", "").lower()


def test_etag_and_304(srv):
    _, port, _, _ = srv
    asset = _asset()
    status, h, body = _request(port, "GET", asset)
    assert status == 200 and body
    tag = h["etag"]
    assert tag.startswith('"') and tag.endswith('"')

    status, h2, body2 = _request(port, "GET", asset, {"If-None-Match": tag})
    assert status == 304
    assert body2 == b""
    assert h2["etag"] == tag
    assert "immutable" in h2["cache-control"]


def test_head_has_same_headers_without_body(srv):
    _, port, _, _ = srv
    _, get_h, get_body = _request(port, "GET", "/", {"Accept-Encoding": "gzip"})
    status, head_h, head_body = _request(port, "HEAD", "/", {"Accept-Encoding": "gzip"})
    assert status == 200
    assert head_body == b""
    assert head_h["content-length"] == get_h["content-length"] == str(len(get_body))
    assert head_h["content-encoding"] == "gzip"
    assert head_h["cache-control"] == "no-cache"
    assert head_h["x-robots-tag"] == "noindex"

    asset = _asset()
    status, head_h, head_body = _request(port, "HEAD", asset)
    assert status == 200 and head_body == b""
    assert int(head_h["content-length"]) == (STATIC / asset.lstrip("/")).stat().st_size


def test_head_api(srv):
    _, port, tok, _ = srv
    _, get_h, get_body = _request(port, "GET", "/api/state", tok)
    status, head_h, head_body = _request(port, "HEAD", "/api/state", tok)
    assert status == 200
    assert head_body == b""
    assert head_h["content-length"] == get_h["content-length"] == str(len(get_body))
    assert head_h["content-type"].startswith("application/json")


def test_cache_control_by_kind(srv):
    _, port, tok, _ = srv
    asset = _asset()
    assert _request(port, "GET", asset)[1]["cache-control"] == "public, max-age=31536000, immutable"
    assert _request(port, "GET", "/")[1]["cache-control"] == "no-cache"
    for path in ("/favicon.svg", "/robots.txt"):
        status, h, body = _request(port, "GET", path)
        assert status == 200 and body
        assert h["cache-control"] == "public, max-age=86400"
    status, h, _ = _request(port, "GET", "/api/state", tok)
    assert status == 200
    assert h["cache-control"] == "no-store"
    status, h, _ = _request(port, "GET", "/api/state")
    assert status == 401 and h["cache-control"] == "no-store"


def test_860_threshold(srv):
    """Мелкие файлы и ответы не сжимаются, крупные — сжимаются."""
    _, port, tok, _ = srv
    for path in ("/robots.txt", "/favicon.svg"):
        raw = (STATIC / path.lstrip("/")).read_bytes()
        assert len(raw) < 860
        status, h, body = _request(port, "GET", path, {"Accept-Encoding": "gzip"})
        assert status == 200
        assert "content-encoding" not in h, path
        assert body == raw

    status, h, body = _request(port, "GET", "/api/state", {**tok, "Accept-Encoding": "gzip"})
    assert status == 200
    raw_body = gzip.decompress(body) if h.get("content-encoding") == "gzip" else body
    if len(raw_body) < 860:
        assert "content-encoding" not in h

    status, h, body = _request(port, "GET", "/", {"Accept-Encoding": "gzip"})
    assert h.get("content-encoding") == "gzip"


def test_robots_meta_and_no_og(srv):
    _, port, _, page = srv
    assert '<meta name="robots" content="noindex">' in page
    assert 'property="og:' not in page
    assert 'name="twitter:' not in page
    assert "application/ld+json" not in page

    for path in ("/", "/favicon.svg", "/api/state"):
        status, h, _ = _request(port, "GET", path)
        assert status in (200, 401)
        assert h["x-robots-tag"] == "noindex", path


def test_static_paths_cannot_escape_static_and_legacy_is_404(srv):
    _, port, _, _ = srv
    for path in ("/../pyproject.toml", "/..%2fpyproject.toml", "/%2e%2e/pyproject.toml",
                 "/C:/Windows/win.ini", "/app.js", "/assets/missing.js", "/fonts/missing.woff2"):
        status, _, body = _request(port, "GET", path)
        assert status == 404, path
        assert b"[project]" not in body and b"[build-system]" not in body


def test_spa_fallback_only_for_simple_page_paths(srv):
    _, port, tok, page = srv
    for path in ("/journal", "/journal/"):
        status, _, body = _request(port, "GET", path)
        assert status == 200, path
        assert body.decode("utf-8") == page
    status, _, body = _request(port, "GET", "/api/unknown", tok)
    assert status == 404
    assert b'<div id="root">' not in body
