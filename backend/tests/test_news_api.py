import http.client
import json
import threading
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from test_gateway import mk

from finvex.web.server import make_server


def _web(tmp_path):
    gw, _ = mk(tmp_path / "gw")
    srv = make_server(gw, "127.0.0.1", 0, tmp_path / "out", tmp_path)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]

    def req(path, method="GET", data=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            c.request(method, path, json.dumps(data).encode() if data is not None else None, headers or {})
            r = c.getresponse()
            body = r.read().decode()
            return r.status, (json.loads(body) if body[:1] in "{[" else body)
        finally:
            c.close()
    page = req("/")[1]
    tok = {"X-Token": page.split('name="finvex-token" content="')[1].split('"')[0]}
    return SimpleNamespace(gw=gw, srv=srv, req=lambda p, m="GET", d=None: req(p, m, d, tok), raw=req)


@pytest.fixture
def web(tmp_path):
    w = _web(tmp_path)
    yield w
    w.srv.shutdown()
    w.srv.server_close()


def test_news_requires_token_and_module(web):
    assert web.raw("/api/news/status")[0] == 401
    assert web.req("/api/news/status")[0] == 200
    web.gw.modules.set_enabled("analytics", False)
    st, body = web.req("/api/news/board")
    assert st == 409 and body["error"]["code"] == "module_off"


def test_sources_settings_roundtrip_and_validation(web):
    st, src = web.req("/api/news/sources")
    assert st == 200 and sorted(s["id"] for s in src["items"] if s["enabled"]) == ["finam", "interfax", "rbc"]
    assert web.req("/api/news/sources", "PATCH", {"id": "rbc", "enabled": False, "poll_sec": 600})[1]["enabled"] == 0
    assert web.req("/api/news/sources", "POST", {"title": "Мой", "url": "http://example.com/x"})[0] == 422
    st, added = web.req("/api/news/sources", "POST", {"title": "Мой", "url": "https://example.com/rss.xml"})
    assert st == 200 and web.req("/api/news/sources?id=" + added["id"], "DELETE")[0] == 200
    assert web.req("/api/news/sources?id=rbc", "DELETE")[0] == 422
    assert web.req("/api/news/settings", "PUT", {"relevance_threshold": 3})[0] == 422
    assert web.req("/api/news/settings", "PUT", {"relevance_threshold": 0.8, "enabled": True})[1]["relevance_threshold"] == 0.8


def test_run_board_and_ingest_end_to_end_into_analytics(web):
    p = web.srv.news_pipeline
    now = datetime.now(timezone.utc).isoformat()
    p.fetch = lambda url: [{"guid": url, "title": "Сбербанк рекомендовал дивиденды", "body": "", "url": "https://x", "published_at": now}]
    p.small = lambda s, u: json.dumps({"events": [{"id": 1, "ticker": "SBER", "relevance": 0.9, "event_type": "DIVIDENDS", "sentiment": 0.6, "facts": ["дивиденды"]}]})
    p.large = lambda s, u: json.dumps({"sentiment": 0.6, "materiality": 0.7, "category": "company", "ttl_hours": 6, "summary": "ок", "suggested_action": "watch"})
    st, rep = web.req("/api/news/run", "POST", {})
    assert st == 200 and rep["analyzed"] == 1 and rep["pushed"] == 1
    board = web.req("/api/news/board?view=large")[1]["items"]
    assert board[0]["ticker"] == "SBER" and board[0]["analyst"]["category"] == "company"
    snap = web.gw.analytics.snapshot("SBER")
    assert snap.get("news_ids") and snap["news_score"] > 0                # новость дошла до правил шлюза
    st, r = web.req("/api/news/ingest", "POST", {"items": [{"title": "Из n8n: новость про Газпром"}]})
    assert st == 200 and r["new"] == 1
    assert web.req("/api/news/ingest", "POST", {"items": "нет"})[0] == 422
    status = web.req("/api/news/status")[1]
    assert status["db"]["ok"] and status["counts"]["analyzed"] == 1
