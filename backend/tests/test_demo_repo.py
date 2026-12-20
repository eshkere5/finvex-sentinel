"""Safety and demo-only routes for the standalone finvex-sentinel export."""
from __future__ import annotations

import http.client
import json
import re
import threading
from pathlib import Path

from finvex.gateway import Gateway
from finvex.gateway.context import PaperPortfolio
from finvex.gateway.factory import build
from finvex.gateway.prices import StaticPriceSource
from finvex.web.server import make_server

BACKEND = Path(__file__).resolve().parents[1]


def _request(port: int, method: str, path: str, token: str = "", body: dict | None = None,
             extra_headers: dict | None = None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    headers = {"X-Token": token} if token else {}
    headers.update(extra_headers or {})
    if body is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(body)
    conn.request(method, path, body=body, headers=headers)
    response = conn.getresponse()
    data = response.read()
    conn.close()
    return response.status, data


def test_factory_never_wires_real_execution(tmp_path):
    root = tmp_path / "root"
    (root / "configs").mkdir(parents=True)
    (root / "configs" / "providers.yaml").write_text(
        (BACKEND / "configs" / "providers.yaml").read_text(encoding="utf-8"), encoding="utf-8")
    (root / "configs" / "gateway.yaml").write_text(
        "data_dir: data/gateway\nportfolio: {cash: 1000000, positions: {}}\n"
        "execution: {enabled: true}\nstage5: {enabled: false}\n", encoding="utf-8")
    gw = build(root)
    try:
        assert gw.execution_enabled is False
        assert gw.executor is None
        assert gw.demo is False
    finally:
        if gw.db is not None:
            gw.db.close()


def test_demo_server_is_read_only_and_exposes_cached_tsfm(tmp_path, monkeypatch):
    monkeypatch.setenv("FINVEX_OPERATOR_TOKEN", "test-operator-secret")
    gw = Gateway(tmp_path / "data", StaticPriceSource(), PaperPortfolio(1_000_000, {}))
    gw.demo = True
    gw.demo_read_only = True
    server = make_server(gw, "127.0.0.1", 0, tmp_path / "out", BACKEND)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        _, page = _request(port, "GET", "/")
        token = re.search(rb'name="finvex-token" content="([^"]+)"', page).group(1).decode()
        code, body = _request(port, "GET", "/api/tsfm/forecasts", token)
        assert code == 200
        cache = json.loads(body)
        assert cache["advisory_only"] is True and len(cache["items"]) == 3
        assert all(item["q10"] and item["q90"] and item["generated_at"] and item["model_version"]
                   for item in cache["items"])
        code, body = _request(port, "GET", "/api/tsfm", token)
        status = json.loads(body)
        assert code == 200 and status["available"] is False
        assert status["state"] == "unavailable" and status["active"] is False
        code, body = _request(port, "GET", "/api/scenario", token)
        assert code == 200 and json.loads(body)["read_only"] is True
        code, _ = _request(port, "PUT", "/api/rules", token, {"rules": {}})
        assert code == 403
        code, _ = _request(port, "POST", "/api/demo/reset", token)
        assert code == 403
        code, _ = _request(port, "POST", "/api/demo/reset", token,
                           extra_headers={"X-Operator-Token": "wrong-token"})
        assert code == 403
        code, _ = _request(port, "POST", "/api/demo/reset", token,
                           extra_headers={"X-Operator-Token": "test-operator-secret"})
        assert code == 409
    finally:
        server.shutdown()
        server.server_close()
        if gw.db is not None:
            gw.db.close()
