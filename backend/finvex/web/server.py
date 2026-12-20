"""Локальный HTTP-сервер: интерфейс, API интерфейса и API шлюза для агентов. Только 127.0.0.1."""
from __future__ import annotations

from .public_market import fetch_public_candles, list_public_assets

import hmac
import gzip
import hashlib
import json
import logging
import os
import re
import time
import secrets
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from finvex.gateway.gateway import Gateway, GatewayError
from finvex.gateway.analytics import AnalyticsError
from finvex.gateway.ledger import Ledger
from finvex.gateway.contracts import SCHEMA_VERSION, VERDICTS, SUPPORTED_ACTIONS
from finvex.gateway.mandates import MandateError
from finvex.modules import ModuleDisabled, ModuleError

from .chat import Chat
from .analyst_system import AnalystSystem
from .adapters_admin import AdaptersAdmin, AdminError
from .sandbox import Sandbox, SandboxError
from .llm_providers import PRESETS
from .settings import LlmSettings, SettingsError
from .news_llm import chat_json

STATIC = Path(__file__).parent / "static"
FILES = {"/": ("index.html", "text/html; charset=utf-8")}
SPA_PATH = re.compile(r"^/[A-Za-z0-9_-]+/?$")
CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; "
       "object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
ASSET_CACHE = "public, max-age=31536000, immutable"
ETAG_MIN_BYTES = 860


def _etag(body: bytes) -> str:
    return '"' + hashlib.sha1(body).hexdigest()[:20] + '"'


def _gzip_ok(ctype: str) -> bool:
    return ctype.startswith(("text/", "application/json", "application/javascript", "image/svg+xml"))


def _accepts_gzip(header: str) -> bool:
    """gzip или * с q>0; gzip;q=0 — явный отказ."""
    for part in (header or "").split(","):
        token, _, params = part.strip().partition(";")
        if token.strip().lower() not in ("gzip", "*"):
            continue
        q = 1.0
        for param in params.split(";"):
            key, _, value = param.strip().partition("=")
            if key.strip().lower() == "q":
                try:
                    q = float(value)
                except ValueError:
                    q = 0.0
        if q > 0:
            return True
    return False
RANGES = {"1d": ("1h", 12, "1 ч"), "1w": ("1h", 63, "1 ч"), "1m": ("1d", 22, "1 д"), "3m": ("1d", 66, "1 д"), "1y": ("1d", 250, "1 д")}
MAX_BODY = 64 * 1024
logger = logging.getLogger("finvex.web")
STREAM_SLOTS = threading.BoundedSemaphore(8)
NEWS_ROUTES = ("news/status", "news/settings", "news/sources", "news/sources/test", "news/board", "news/run", "news/ingest")
COMPUTE_GET = ("monitor", "ledger", "comply", "comply/export.csv", "comply/export.json")
# Серверная проверка модуля - настоящая защита; скрытие элементов в интерфейсе только удобство.
API_GATES = {"chat": "hub", "sandbox/presets": "hub", "sandbox/run": "hub", "analytics": "analytics", "tsfm": "analytics", "adapters": "data",
             "adapters/check": "data", "verdicts": "guard", "rules": "guard", "agents": "guard", "intent": "guard", "context": "guard",
             "report": "guard", "export.csv": "guard", "agents/run": "guard", "sandbox/rules": "hub",
             "verify": "verify", "verify/stats": "verify", "monitor": "monitor", "ledger": "ledger", "comply": "comply",
             "comply/export.csv": "comply", "comply/export.json": "comply", "market-context": "data",
             "mandates": "mandate", "replay": "guard", "contracts": "guard", "approvals": "mandate",
             "runtime": "mandate", "scenario": "mandate",
             **{r: "analytics" for r in NEWS_ROUTES}}
# Agent API has its own authentication; these gates keep module switches authoritative there too.
GATEWAY_GATES = {"market": "data", "propose": "guard", "verify": "verify", "context": "guard", "limits": "guard"}


def make_server(gw: Gateway, host: str, port: int, out_dir: Path, root: "Path | None" = None, llm_call=None, agent_llm=None) -> ThreadingHTTPServer:
    token = secrets.token_urlsafe(24)
    demo_mode = bool(getattr(gw, "demo", False))
    read_only = bool(getattr(gw, "demo_read_only", False))
    operator_token = os.environ.get("FINVEX_OPERATOR_TOKEN", "")
    rate_limit = int(os.environ.get("FINVEX_RATE_LIMIT", "120" if read_only else "0") or 0)
    rate_window: dict[str, list[float]] = {}
    rate_lock = threading.Lock()

    def rate_ok(client: str) -> bool:
        if rate_limit <= 0:
            return True
        now = time.monotonic()
        with rate_lock:
            hits = [t for t in rate_window.get(client, []) if now - t < 60.0]
            if len(hits) >= rate_limit:
                rate_window[client] = hits
                return False
            hits.append(now)
            rate_window[client] = hits
        return True

    def cached_tsfm() -> dict:
        path = (Path(root) if root else Path(".")) / "configs" / "tsfm_demo.json"
        if not path.is_file():
            return {"status": "unavailable", "advisory_only": True, "items": []}
        return json.loads(path.read_text(encoding="utf-8"))

    from finvex.analysis.kronos import service as tsfm_service
    from finvex.feeds.analytics_feeder import AnalyticsFeeder

    def tsfm():
        return tsfm_service.get_service(root)

    def tsfm_enabled():
        return (not getattr(gw, "demo", False) and gw.modules.is_enabled("analytics") and tsfm().enabled())

    def tsfm_status() -> dict:
        st = {**tsfm().status(), "active": tsfm_enabled()}
        if demo_mode or read_only:
            st.update({"enabled": True, "state": "unavailable", "available": False,
                       "active": False,
                       "error": "Демо: модель и веса не запускаются; доступны только кэшированные прогнозы"})
        return st

    def tsfm_call(df, symbol, tf="1d", samples=3):
        if not tsfm_enabled():
            return {"status": "disabled", "error": "TSFM or analytics module disabled (or demo mode)"}
        result = tsfm().forecast(df, symbol, tf, samples)
        if result.get("status") == "ok" and tsfm_enabled():
            AnalyticsFeeder(gw.analytics, tf=tf).push_kronos(symbol, result)
        return result

    chat = Chat(out_dir, kronos_enabled=tsfm_enabled, kronos_call=tsfm_call)
    llm = LlmSettings()
    admin = AdaptersAdmin(root or Path("."))
    from finvex.gateway.runner import AgentRunner
    from finvex.gateway.agents import parse_symbols
    runner = AgentRunner(gw, agent_llm, lambda: {"base_url": llm.public()["base_url"], "model": llm.public()["model"], "api_key": llm.api_key()})
    sandbox = Sandbox(gw, llm, llm_call, runner)
    chat.bind_system(AnalystSystem(gw, sandbox))
    news, pipeline = None, None
    if gw.db is not None:
        from finvex.analysis.news.feed_store import NewsStore
        from finvex.analysis.news.pipeline import NewsPipeline
        from finvex.feeds.analytics_feeder import AnalyticsFeeder
        news = NewsStore(gw.db)

        def news_llm(role: str):
            def call(system: str, user: str) -> str:
                return chat_json(llm, news.settings()["small_model" if role == "small" else "large_model"], system, user)
            return call

        def news_sink(symbol: str, row: dict):
            if getattr(gw, "demo", False) or not gw.modules.is_enabled("analytics"):
                return None
            return AnalyticsFeeder(gw.analytics).push_news(symbol, row)

        def news_kronos(symbol: str):
            snap = gw.analytics.snapshot(symbol)
            return {k: v for k, v in snap.items() if k.startswith("kronos")} or None

        def news_context() -> dict:
            marks = {w["symbol"]: k for w in news.settings()["watchlist"] if (k := news_kronos(w["symbol"]))}
            return {"regime": {s: {"kronos_score": k.get("kronos_score")} for s, k in marks.items()}}

        pipeline = NewsPipeline(news, small_llm=news_llm("small"), large_llm=news_llm("large"), context=news_context, sink=news_sink, kronos=news_kronos)
    elif getattr(gw, "demo", False):
        from .demo_news import DemoNews, DemoPipeline
        news = DemoNews(gw)
        pipeline = DemoPipeline(news)
    ui_agent_lock = threading.Lock()
    bound = [port]

    def ui_agent():
        with ui_agent_lock:
            for a in gw.agents.list():
                if a.name == "Ручная проверка" and not a.revoked:
                    return a
            return gw.agents.create("Ручная проверка", "shadow", "full", daily_quota=100000)[0]

    class H(BaseHTTPRequestHandler):
        server_version = "Finvex"
        protocol_version = "HTTP/1.1"

        def version_string(self):
            return self.server_version

        def log_message(self, *a):
            pass

        def _send(self, code: int, body: bytes, ctype: str, extra: dict | None = None, cache: str = "no-store") -> None:
            extra = dict(extra or {})
            payload = body
            compressible = _gzip_ok(ctype)
            if (code != 304 and body and len(body) >= ETAG_MIN_BYTES and compressible
                    and _accepts_gzip(self.headers.get("Accept-Encoding", ""))):
                payload = gzip.compress(body, 5)
                extra["Content-Encoding"] = "gzip"
                extra["Vary"] = "Accept-Encoding"
            elif compressible:
                # Несжатый вариант тоже обязан сообщать Vary: кэш не должен переиспользовать его для gzip-клиента.
                extra.setdefault("Vary", "Accept-Encoding")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", cache)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", CSP)
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
            self.send_header("X-Robots-Tag", "noindex")
            for k, v in extra.items():
                self.send_header(k, v)
            self.end_headers()
            if code != 304 and self.command != "HEAD":
                self.wfile.write(payload)

        def _json(self, code: int, obj) -> None:
            self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def _err(self, e: GatewayError) -> None:
            self._json(e.http, {"error": {"code": e.code, "message": str(e)}})

        def _stream(self, q: dict) -> None:
            """Поток Server-Sent Events: реальные события шлюза, раз в 5 с срез цены и активности, раз в 15 с пульс."""
            if not self._ui_ok(q):
                return self._json(401, {"error": {"code": "unauthorized", "message": "нужен токен интерфейса"}})
            if not STREAM_SLOTS.acquire(blocking=False):
                return self._json(429, {"error": {"code": "too_many_streams", "message": "открыто слишком много потоков"}})
            try:
                sym = ((q.get("symbol") or ["SBER"])[0]).strip().upper()[:20]
                try:
                    last = int(self.headers.get("Last-Event-ID") or (q.get("last") or ["0"])[0] or 0)
                except ValueError:
                    last = 0
                if last > gw.bus.last_id:                  # сервер перезапускался: номера начались заново
                    last = 0
                self.send_response(200)
                for k, v in (("Content-Type", "text/event-stream; charset=utf-8"), ("Cache-Control", "no-store"), ("X-Accel-Buffering", "no"),
                             ("X-Content-Type-Options", "nosniff"), ("Content-Security-Policy", CSP), ("X-Robots-Tag", "noindex")):
                    self.send_header(k, v)
                self.end_headers()
                w = self.wfile
                w.write(b"retry: 3000\n\n")
                w.flush()
                next_tick, next_beat = 0.0, time.monotonic() + 15
                while True:
                    for e in gw.bus.wait(last, 1.0):
                        last = e["id"]
                        w.write(f"id: {e['id']}\nevent: {e['kind']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n".encode())
                        next_beat = time.monotonic() + 15
                    now = time.monotonic()
                    if now >= next_tick:
                        next_tick = now + 5
                        mods = gw.modules.list()
                        payload = {"ts": round(time.time(), 2), "tick": gw.terminal_tick(sym), "activity": gw.module_stats(), "enabled": {m["id"]: m["enabled"] for m in mods}}
                        w.write(f"event: tick\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n".encode())
                        next_beat = now + 15
                    elif now >= next_beat:
                        w.write(b": keepalive\n\n")
                        next_beat = now + 15
                    w.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            finally:
                self.close_connection = True                # поток закрыт: соединение не переиспользуется
                STREAM_SLOTS.release()

        def _body(self) -> dict:
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_BODY:
                raise GatewayError("too_large", "слишком большой запрос", 413)
            self._unread = 0
            try:
                return json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                raise GatewayError("bad_json", "некорректный JSON", 400)

        def _ui_ok(self, q: dict) -> bool:
            t = self.headers.get("X-Token") or (q.get("t") or [""])[0]
            return hmac.compare_digest(t, token)

        def _bearer(self) -> str:
            h = self.headers.get("Authorization", "")
            return h[7:].strip() if h.lower().startswith("bearer ") else ""

        def _operator(self) -> str:
            """Утверждает один оператор с сессией интерфейса; имя — для журнала."""
            return (self.headers.get("X-Operator") or "оператор").strip()[:120] or "оператор"

        def _operator_fingerprint(self) -> str:
            """Отпечаток токена/сессии; сам токен в журнал не пишется."""
            token = self.headers.get("X-Token") or ""
            session = self.headers.get("X-Session") or self.headers.get("X-Session-Id") or ""
            if not token:
                return ""
            return hashlib.sha256((token + "|" + session).encode("utf-8")).hexdigest()[:16]

        def _dispatch(self, method: str) -> None:
            """Обёртка: непрочитанное тело запроса (ответ отправлен раньше разбора) вычитывается, иначе оно портит следующий запрос на этом соединении."""
            try:
                self._unread = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                self._unread = 0
            try:
                self._dispatch_inner(method)
            finally:
                n, self._unread = self._unread, 0
                if 0 < n <= MAX_BODY:
                    try:
                        self.rfile.read(n)
                    except OSError:
                        self.close_connection = True
                elif n > MAX_BODY:
                    self.close_connection = True

        def _dispatch_inner(self, method: str) -> None:
            if self.headers.get("Host", "") not in (f"127.0.0.1:{bound[0]}", f"localhost:{bound[0]}"):
                return self._send(403, b"forbidden", "text/plain")
            u = urlparse(self.path)
            path, q = u.path, parse_qs(u.query)
            if path.startswith(("/api/", "/gateway/")) and not rate_ok(self.client_address[0]):
                return self._json(429, {"error": {"code": "rate_limited", "message": "Слишком много запросов; попробуйте позже"}})
            if read_only and method not in ("GET", "HEAD", "OPTIONS") and path != "/api/demo/reset":
                return self._json(403, {"error": {"code": "read_only", "message": "Демо-стенд только для чтения; запись отключена"}})
            try:
                if method == "GET" and path == "/favicon.ico":
                    return self._send(204, b"", "image/x-icon")
                if method == "GET" and path in ("/favicon.svg", "/robots.txt"):
                    f = STATIC / path[1:]
                    if f.is_file():
                        ctype = "image/svg+xml" if path.endswith(".svg") else "text/plain; charset=utf-8"
                        body = f.read_bytes()
                        tag = _etag(body)
                        if self.headers.get("If-None-Match") == tag:
                            return self._send(304, b"", ctype, {"ETag": tag}, cache="public, max-age=86400")
                        return self._send(200, body, ctype, {"ETag": tag}, cache="public, max-age=86400")
                if method == "GET" and path in FILES:
                    name, ctype = FILES[path]
                    body = (STATIC / name).read_bytes()
                    if name == "index.html":
                        body = body.replace(b"__TOKEN__", token.encode())
                        body = body.replace(b"__DEMO__", b"1" if demo_mode else b"0")
                    return self._send(200, body, ctype, cache="no-cache")
                # FINVEX-REACT-ASSETS
                if method == "GET" and path.startswith("/assets/") and "/" not in path[8:] and ".." not in path:
                    f = STATIC / "assets" / path[8:]
                    if f.is_file():
                        ctype = {".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".map": "application/json", ".woff2": "font/woff2"}.get(f.suffix, "application/octet-stream")
                        body = f.read_bytes()
                        tag = _etag(body)
                        if self.headers.get("If-None-Match") == tag:
                            return self._send(304, b"", ctype, {"ETag": tag}, cache=ASSET_CACHE)
                        return self._send(200, body, ctype, {"ETag": tag}, cache=ASSET_CACHE)
                if method == "GET" and path.startswith("/fonts/") and path.endswith(".woff2") and "/" not in path[7:]:
                    f = STATIC / "fonts" / path[7:]
                    if f.is_file():
                        body = f.read_bytes()
                        tag = _etag(body)
                        if self.headers.get("If-None-Match") == tag:
                            return self._send(304, b"", "font/woff2", {"ETag": tag}, cache=ASSET_CACHE)
                        return self._send(200, body, "font/woff2", {"ETag": tag}, cache=ASSET_CACHE)
                if path.startswith("/gateway/v1/"):
                    return self._gateway(method, path[len("/gateway/v1/"):], q)
                if path.startswith("/api/"):
                    origin = self.headers.get("Origin")
                    if method != "GET" and origin is not None:
                        o = urlparse(origin)
                        # Vite dev/preview живут на другом порту того же loopback-хоста.
                        # Токен интерфейса всё равно обязателен; внешние Origin отклоняются.
                        if not (o.scheme in ("http", "https") and o.hostname in ("127.0.0.1", "localhost") and o.port):
                            raise GatewayError("forbidden", "чужой источник запроса", 403)
                    if not self._ui_ok(q):
                        raise GatewayError("unauthorized", "нет токена интерфейса: обновите страницу", 401)
                    return self._api(method, path[5:], q)
                # SPA fallback: только простые page-пути; /api, /gateway, /assets, /fonts и
                # любые пути с точками/.. не переписываются на index.html.
                if (method == "GET" and path not in ("/api", "/gateway")
                        and SPA_PATH.fullmatch(path)):
                    name, ctype = FILES["/"]
                    body = (STATIC / name).read_bytes()
                    body = body.replace(b"__TOKEN__", token.encode())
                    body = body.replace(b"__DEMO__", b"1" if demo_mode else b"0")
                    return self._send(200, body, ctype, cache="no-cache")
                self._send(404, b"not found", "text/plain")
            except GatewayError as e:
                self._err(e)
            except Exception as e:
                logger.exception("api failure: %s %s", method, path)
                self._json(500, {"error": {"code": "internal", "message": str(e)[:200]}})

        def _gateway(self, method: str, route: str, q: dict) -> None:
            ag = gw.authenticate(self._bearer())
            gate = GATEWAY_GATES.get(route)
            if route.startswith("approvals/"):
                gate = "mandate"
            if gate:
                try:
                    gw.modules.require(gate)
                except ModuleDisabled as exc:
                    raise GatewayError("module_off", str(exc), 503)
            if method == "GET" and route == "modules":
                return self._json(200, gw.modules.capabilities())
            if method == "GET" and route == "limits":
                return self._json(200, gw.limits(ag))
            if method == "GET" and route == "context":
                return self._json(200, gw.get_context(ag, (q.get("symbol") or [""])[0]))
            if method == "GET" and route == "market":
                return self._json(200, gw.market_context((q.get("symbol") or [""])[0]))
            if method == "POST" and route == "verify":
                return self._json(200, gw.verify(self._body(), ag.name))
            if method == "POST" and route == "propose":
                return self._json(200, gw.propose(ag, self._body()))
            if method == "GET" and route.startswith("verdicts/"):
                return self._json(200, gw.get_verdict(ag, unquote(route.split("/", 1)[1])))
            if method == "GET" and route.startswith("approvals/"):
                card = gw.agent_approval_card(ag.id, unquote(route.split("/", 1)[1]))
                return self._json(200, card)
            raise GatewayError("not_found", "неизвестный маршрут", 404)

        def _news(self, method: str, route: str, q: dict) -> None:
            from finvex.analysis.news.feed_store import NewsConfigError
            from finvex.analysis.news.fetcher import FetchError, fetch_feed
            g = lambda k, d="": (q.get(k) or [d])[0]
            if news is None or pipeline is None:
                raise GatewayError("news_unavailable", "новостной конвейер требует папку данных (хранилище SQLite)", 503)
            try:
                if route == "news/status" and method == "GET":
                    s = news.settings()
                    db = gw.db.integrity() if gw.db is not None else {"ok": True, "schema": 0, "in_memory": True}
                    return self._json(200, {"settings": s, "counts": news.stage_counts(), "last_run": pipeline.last_report, "llm": {"has_key": llm.has_key(), "model": llm.public()["model"]},
                                            "demo": bool(getattr(gw, "demo", False)), "db": db})
                if route == "news/settings":
                    if method == "GET":
                        return self._json(200, news.settings())
                    if method in ("PUT", "PATCH"):
                        return self._json(200, news.save_settings(self._body()))
                if route == "news/sources":
                    if method == "GET":
                        return self._json(200, {"items": news.sources()})
                    b = self._body() if method != "DELETE" else {}
                    if method == "POST":
                        return self._json(200, news.add_source(b.get("title", ""), b.get("url", ""), b.get("poll_sec", 300)))
                    if method == "PATCH":
                        return self._json(200, news.update_source(str(b.get("id", "")), {k: b[k] for k in ("title", "url", "poll_sec", "enabled") if k in b}))
                    if method == "DELETE":
                        news.delete_source(g("id"))
                        return self._json(200, {"deleted": g("id")})
                if route == "news/sources/test" and method == "POST":
                    src = news.source(str(self._body().get("id", "")))
                    if src is None or src["kind"] != "rss":
                        raise NewsConfigError("источник не найден")
                    if getattr(gw, "demo", False):
                        board = news.board("all")
                        return self._json(200, {"ok": True, "count": len(board), "sample": [i["title"] for i in board[:3]], "note": "демо: сеть не используется"})
                    try:
                        items = fetch_feed(src["url"])
                    except FetchError as exc:
                        return self._json(200, {"ok": False, "error": str(exc)})
                    return self._json(200, {"ok": True, "count": len(items), "sample": [i["title"] for i in items[:3]]})
                if route == "news/board" and method == "GET":
                    return self._json(200, {"items": news.board(g("view", "large"), g("symbol"), int(g("limit", "100") or 100)), "counts": news.stage_counts()})
                if route == "news/run" and method == "POST":
                    return self._json(200, pipeline.run_once(force_collect=True))
                if route == "news/ingest" and method == "POST":
                    return self._json(200, pipeline.ingest_external(self._body().get("items")))
            except NewsConfigError as exc:
                raise GatewayError("bad_news_config", str(exc), 422)
            except ValueError as exc:
                raise GatewayError("bad_news_request", str(exc), 422)
            raise GatewayError("not_found", "неизвестный маршрут", 404)

        def _api(self, method: str, route: str, q: dict) -> None:
            """Обёртка: время вызова модуля идёт в его статистику (задержка, вызовы за час)."""
            t0 = time.perf_counter()
            gate = API_GATES.get(route) or API_GATES.get(route.split("/")[0])
            correlation_id = uuid.uuid4().hex[:12]
            ok = False
            try:
                self._api_inner(method, route, q)
                ok = True
            except Exception as exc:
                # В демо нет SQLite новостного конвейера: его 503 — ожидаемое состояние, не сбой модуля.
                expected_demo = bool(getattr(gw, "demo", False)) and getattr(exc, "code", None) == "news_unavailable"
                if gate and not expected_demo:
                    gw.bus.fail(gate, str(exc))
                raise
            finally:
                if ok and gate and (method != "GET" or route in COMPUTE_GET):
                    gw.bus.publish("module", {"action": route, "method": method}, module=gate,
                                   ms=(time.perf_counter() - t0) * 1000, action=route, correlation_id=correlation_id)

        def _api_inner(self, method: str, route: str, q: dict) -> None:
            g = lambda k, d="": (q.get(k) or [d])[0]
            gate = API_GATES.get(route) or API_GATES.get(route.split("/")[0])
            if gate:
                try:
                    gw.modules.require(gate)
                except ModuleDisabled as exc:
                    raise GatewayError("module_off", str(exc), 409)
            if method == "GET" and route == "stream":
                return self._stream(q)
            if method == "GET" and route == "terminal":
                return self._json(200, gw.terminal_state(g("symbol", "SBER")))
            if route == "modules/history" and method == "GET":
                return self._json(200, gw.module_history(g("id"), int(g("limit", "100") or 100)))
            if route == "modules":
                if method == "GET":
                    st = gw.module_stats()
                    health = gw.module_health()
                    return self._json(200, {"items": [{**m, "stats": st.get(m["id"]), "health": health.get(m["id"])} for m in gw.modules.list()]})
                if method == "PATCH":
                    b = self._body()
                    try:
                        items = gw.modules.set_enabled(str(b.get("id", "")), bool(b.get("enabled")))
                        on = bool(b.get("enabled"))
                        gw.bus.publish("module", {"id": str(b.get("id", "")), "enabled": on, "lines": [{"level": "DEFAULT" if on else "WARNING", "module": str(b.get("id", "")), "tag": "MODULE",
                                                                                                          "text": f"Модуль {b.get('id')} {'включён' if on else 'выключен'} вручную."}]})
                        st, health = gw.module_stats(), gw.module_health()
                        return self._json(200, {"items": [{**m, "stats": st.get(m["id"]), "health": health.get(m["id"])} for m in items]})
                    except ModuleError as exc:
                        raise GatewayError("bad_module", str(exc), 409)
            if method == "GET" and route == "state":
                return self._json(200, {"demo": getattr(gw, "demo", False), "stats": gw.stats(), "chat": chat.available, "llm": llm.public(),
                                        "chat_note": chat.note, "tsfm": tsfm_status(),
                                        "evidence": gw.evidence.stats(),
                                        "execution": {"enabled": gw.execution_enabled and gw.executor is not None}})
            if method == "GET" and route == "runtime":
                runtime = getattr(gw, "runtime", None)
                return self._json(200, runtime.status() if runtime is not None else {
                    "enabled": False, "assets": [], "gate": {"kill_switch": False, "paused": False,
                    "agents_stopped": False}, "latch": [], "reason": "stage5 runtime disabled"})
            if route == "runtime/reconcile" and method == "POST":
                runtime = getattr(gw, "runtime", None)
                if runtime is None:
                    raise GatewayError("runtime_off", "runtime этапа 5 не подключён", 409)
                return self._json(200, {"results": runtime.reconcile()})
            if route == "runtime/autostop/run" and method == "POST":
                runtime = getattr(gw, "runtime", None)
                if runtime is None:
                    raise GatewayError("runtime_off", "runtime этапа 5 не подключён", 409)
                return self._json(200, {"results": runtime.evaluate_autostop()})
            if route == "runtime/autostop/latch/reset" and method == "POST":
                runtime = getattr(gw, "runtime", None)
                if runtime is None:
                    raise GatewayError("runtime_off", "runtime этапа 5 не подключён", 409)
                body = self._body()
                try:
                    return self._json(200, {"results": runtime.reset_latch(
                        actor=str(body.get("actor") or "оператор"),
                        reason=str(body.get("reason") or ""),
                        confirm=body.get("confirm") is True,
                        account_id=body.get("account_id") or None)})
                except ValueError as exc:
                    raise GatewayError("bad_request", str(exc), 422)
            if route == "runtime/sweep" and method == "POST":
                runtime = getattr(gw, "runtime", None)
                if runtime is None:
                    raise GatewayError("runtime_off", "runtime этапа 5 не подключён", 409)
                return self._json(200, {"results": runtime.sweep()})
            if route == "runtime/stop-all" and method == "POST":
                runtime = getattr(gw, "runtime", None)
                if runtime is None:
                    raise GatewayError("runtime_off", "runtime этапа 5 не подключён", 409)
                body = self._body()
                return self._json(200, runtime.stop_all(
                    str(body.get("reason") or "остановка всех агентов"),
                    policy=str(body.get("policy") or "open_only"),
                    actor=str(body.get("actor") or "оператор"),
                    set_kill_switch=body.get("set_kill_switch", True) is not False,
                    revoke_agents=body.get("revoke_agents", True) is not False,
                    cancel_pending_approvals=body.get("cancel_pending_approvals", True) is not False))
            if route == "runtime/resume" and method == "POST":
                runtime = getattr(gw, "runtime", None)
                if runtime is None:
                    raise GatewayError("runtime_off", "runtime этапа 5 не подключён", 409)
                body = self._body()
                return self._json(200, runtime.resume_agents(
                    str(body.get("reason") or "возобновление выполнения"),
                    actor=str(body.get("actor") or "оператор")))
            if method == "GET" and route == "verdicts":
                items = gw.list_verdicts(int(g("limit", "100") or 100), g("decision"), g("agent"))
                return self._json(200, {"items": items})
            if method == "GET" and route == "pulse":
                return self._json(200, gw.pulse())
            if method == "GET" and route == "market-context":
                return self._json(200, gw.market_context(g("symbol")))
            if method == "POST" and route == "verify":
                return self._json(200, gw.verify(self._body()))
            if method == "GET" and route == "verify/stats":
                return self._json(200, gw.verifier.stats())
            if method == "GET" and route == "contracts":
                return self._json(200, {"schema": SCHEMA_VERSION, "verdicts": list(VERDICTS),
                                        "actions": sorted(SUPPORTED_ACTIONS), "evidence": gw.evidence.stats(),
                                        "idempotency_ttl_s": gw.idempotency_ttl_s})
            if route == "mandates":
                if method == "GET":
                    return self._json(200, {"items": gw.mandates.list(g("status"))})
                b = self._body()
                try:
                    if method == "POST":
                        item = gw.mandates.create(str(b.get("owner") or "оператор"), str(b.get("text") or ""),
                                                   b.get("structure") or {}, str(b.get("directive") or ""))
                        return self._json(200, {"item": item})
                    if method == "PATCH":
                        mid = str(b.get("id") or "")
                        action = str(b.get("action") or "update")
                        actor = str(b.get("actor") or "оператор")
                        if action == "activate":
                            return self._json(200, {"item": gw.mandates.activate(mid, actor)})
                        if action == "revoke":
                            return self._json(200, {"item": gw.mandates.revoke(mid, actor)})
                        if action == "update":
                            return self._json(200, {"item": gw.mandates.update(mid, b, actor)})
                        raise MandateError("action: update, activate или revoke")
                except MandateError as exc:
                    raise GatewayError("bad_mandate", str(exc), 422)
            if route == "approvals" and method == "GET":
                return self._json(200, gw.list_approvals(g("status"), int(g("limit", "200") or 200)))
            if route == "approvals/deferred" and method == "POST":
                b = self._body()
                return self._json(200, gw.resolve_kill_switch_deferred(bool(b.get("execute")), self._operator()))
            if route.startswith("approvals/"):
                parts = [unquote(p) for p in route.split("/")[1:]]
                aid = parts[0] if parts else ""
                action = parts[1] if len(parts) > 1 else ""
                if method == "GET" and not action:
                    return self._json(200, gw.approval_card(aid))
                if method == "POST" and action == "approve":
                    return self._json(200, gw.approve_approval(aid, self._operator(), str(self._body().get("reason") or "")))
                if method == "POST" and action == "deny":
                    return self._json(200, gw.deny_approval(aid, self._operator(), str(self._body().get("reason") or "")))
                if method == "POST" and action == "cancel":
                    return self._json(200, gw.cancel_approval(aid, self._operator(), str(self._body().get("reason") or "")))
                if method == "POST" and action == "reconcile":
                    b = self._body()
                    return self._json(200, gw.reconcile_approval(
                        aid, str(b.get("to") or ""), self._operator(), str(b.get("reason") or ""),
                        str(b.get("broker_ref") or ""), bool(b.get("without_broker_confirmation"))))
                if method == "POST" and action == "execute":
                    # Исполнение запускает только runtime сразу после согласования: иначе согласование можно обойти.
                    raise GatewayError("approval_forbidden", "исполнение запускает только runtime после согласования", 403)
                raise GatewayError("not_found", "неизвестный маршрут", 404)
            if method == "GET" and route == "replay":
                return self._json(200, gw.replay_verdict(g("id")))
            if method == "GET" and route == "monitor":
                return self._json(200, gw.monitor())
            if method == "GET" and route == "ledger":
                return self._json(200, gw.ledger_audit())
            if method == "GET" and route == "comply":
                return self._json(200, gw.comply(g("days"), g("agent")))
            if method == "GET" and route == "comply/export.csv":
                return self._send(200, ("\ufeff" + gw.comply_csv(g("days"), g("agent"))).encode("utf-8"), "text/csv; charset=utf-8",
                                  {"Content-Disposition": 'attachment; filename="finvex_comply.csv"'})
            if method == "GET" and route == "comply/export.json":
                return self._send(200, json.dumps(gw.comply(g("days"), g("agent")), ensure_ascii=False, indent=1).encode("utf-8"), "application/json; charset=utf-8",
                                  {"Content-Disposition": 'attachment; filename="finvex_audit_pack.json"'})
            if method == "GET" and route == "report":
                return self._json(200, gw.report())
            if route == "settings":
                if method == "GET":
                    return self._json(200, {**llm.public(), "providers": PRESETS})
                if method == "PUT":
                    b = self._body()
                    try:
                        res = llm.save(b.get("base_url", ""), b.get("model", ""), b.get("api_key", ""), bool(b.get("clear")), str(b.get("provider") or ""))
                    except SettingsError as e:
                        raise GatewayError("bad_settings", str(e), 422)
                    chat.reset()
                    return self._json(200, res)
            if method == "POST" and route == "settings/check":
                return self._json(200, llm.check())
            if route == "adapters":
                if method == "GET":
                    return self._json(200, admin.describe())
                b = self._body()
                try:
                    if method == "PUT":
                        return self._json(200, admin.remove(str(b["remove"])) if b.get("remove") else admin.add(b.get("name", ""), b.get("type", ""), b.get("params") or {}))
                except AdminError as e:
                    raise GatewayError("bad_adapter", str(e), 422)
            if method == "POST" and route == "adapters/check":
                try:
                    return self._json(200, admin.check(str(self._body().get("name", ""))))
                except AdminError as e:
                    raise GatewayError("bad_adapter", str(e), 422)
            if method == "GET" and route == "sandbox/presets":
                return self._json(200, sandbox.info())
            if method == "POST" and route == "sandbox/run":
                b = self._body()
                try:
                    return self._json(200, sandbox.run(str(b.get("preset", "")), str(b.get("symbol", "")), str(b.get("note", "")), str(b.get("prompt", "")),
                                                       str(b.get("source") or "model"), {k: b.get(k) for k in ("base_url", "model", "api_key", "agent", "url")}))
                except SandboxError as e:
                    raise GatewayError("sandbox", str(e), 409 if "ключ" in str(e) else 422)
            if method == "GET" and route == "tsfm":
                return self._json(200, tsfm_status())
            if method == "GET" and route == "tsfm/forecasts":
                return self._json(200, cached_tsfm())
            if method == "GET" and route == "scenario":
                state_path = getattr(gw, "demo_scenario_path", None) or os.environ.get("FINVEX_SCENARIO_FILE")
                if state_path and Path(state_path).is_file():
                    data = json.loads(Path(state_path).read_text(encoding="utf-8"))
                else:
                    data = {"status": "not_run", "steps": [], "read_only": read_only}
                data["read_only"] = read_only
                return self._json(200, data)
            if method == "POST" and route == "demo/reset":
                if read_only:
                    supplied = self.headers.get("X-Operator-Token", "")
                    if not operator_token or not hmac.compare_digest(supplied, operator_token):
                        raise GatewayError("operator_required",
                                           "Сброс read-only демо доступен только по токену оператора", 403)
                reset = getattr(gw, "demo_reset", None)
                if not callable(reset):
                    raise GatewayError("reset_unavailable", "Сброс доступен только в demo-live процессе", 409)
                return self._json(200, reset())
            if method == "POST" and route == "sandbox/rules":
                try:
                    return self._json(200, sandbox.rules_check(str(self._body().get("symbol", ""))))
                except SandboxError as e:
                    raise GatewayError("sandbox", str(e), 422)
            if route.startswith("news/"):
                return self._news(method, route, q)
            if route == "analytics":
                if method == "GET":
                    return self._json(200, {"items": gw.analytics.all()})
                if method == "PUT":
                    b = self._body()
                    try:
                        if isinstance(b.get("news"), dict):
                            gw.analytics.add_news(b.get("symbol", ""), b["news"])
                        if isinstance(b.get("kronos"), dict):
                            k = b["kronos"]
                            gw.analytics.set_kronos(
                                b.get("symbol", ""), k.get("score"), k.get("valid_until"), k.get("tightness"),
                                generated_at=k.get("generated_at"), model_version=k.get("model_version"),
                                stale=k.get("stale"))
                        if not isinstance(b.get("news"), dict) and not isinstance(b.get("kronos"), dict):
                            raise AnalyticsError("нужен объект news или kronos")
                    except AnalyticsError as e:
                        raise GatewayError("bad_analytics", str(e), 422)
                    return self._json(200, {"ok": True})
            if method == "GET" and route == "export.csv":
                body = ("\ufeff" + Ledger.to_csv(reversed(gw.list_verdicts(1000)))).encode("utf-8")
                return self._send(200, body, "text/csv; charset=utf-8", {"Content-Disposition": 'attachment; filename="finvex_verdicts.csv"'})
            if method == "GET" and route == "assets":
                ex = g("exchange").lower()
                qtxt = g("q").strip().lower()
                if demo_mode:
                    from finvex.core.universe import load_universe
                    raw = [{"symbol": a.symbol, "name": a.name, "exchange": "demo",
                            "currency": a.currency, "kind": a.market}
                           for a in load_universe(Path(root or ".")).assets]
                else:
                    raw = list_public_assets(ex)
                items = [dict(r) for r in raw if not qtxt or qtxt in r["symbol"].lower() or qtxt in r["name"].lower()]
                return self._json(200, {"items": items})
            if method == "GET" and route == "asset":
                return self._asset(g("symbol").upper(), g("range", "1w"), g("exchange", ""))
            if method == "GET" and route == "context":
                return self._json(200, gw.get_context(ui_agent(), g("symbol").upper()))
            if method == "POST" and route == "intent":
                return self._json(200, gw.propose(ui_agent(), self._body()))
            if route == "rules":
                if method == "GET":
                    from finvex.core.rule_meta import RULES_META
                    return self._json(200, {"meta": RULES_META, "rules": gw.rules, "audit": gw.rule_audit_log(),
                                            "audit_verify": gw.rule_audit_verify()})
                if method == "PUT":
                    try:
                        return self._json(200, {"rules": gw.set_rules(self._body().get("rules") or {}, self._operator(),
                                                                    self._operator_fingerprint()),
                                                "audit": gw.rule_audit_log(), "audit_verify": gw.rule_audit_verify()})
                    except ValueError as e:
                        raise GatewayError("bad_rules", str(e), 422)
            if method == "POST" and route == "agents/run":
                b = self._body()
                try:
                    syms = parse_symbols(b["symbols"]) if b.get("symbols") else None
                except ValueError as e:
                    raise GatewayError("bad_symbols", str(e), 422)
                return self._json(200, runner.run(str(b.get("id", "")), syms))
            if route == "agents":
                if method == "GET":
                    cnt = gw.agent_counts()
                    return self._json(200, {"items": [{**a.public(), "verdicts": cnt.get(a.id, 0), "has_key": bool(gw.agents.secret(a.id, "api_key")),
                                                       **runner.info(a.id)}
                                                      for a in gw.agents.list() if a.name != "Ручная проверка" or cnt.get(a.id)]})
                if method == "DELETE":
                    return self._json(200, gw.delete_agent(g("id")))
                b = self._body()
                try:
                    if method == "POST":
                        kind = str(b.get("kind") or "external")
                        ag, key = gw.agents.create(b.get("name", ""), b.get("mode", "shadow"), b.get("context_profile", "standard"),
                                                   created=gw.clock().isoformat(timespec="seconds"), kind=kind,
                                                   call_quota=int(b.get("call_quota") or 500),
                                                   config=b.get("config") or {}, api_key=str(b.get("api_key") or ""))
                        return self._json(200, {"agent": ag.public(), "key": key if kind == "external" else None})
                    if method == "PATCH":
                        kw = {k: b[k] for k in ("mode", "context_profile", "call_quota", "config", "api_key", "clear_api_key") if k in b}
                        if "revoked" in b:
                            ag, cancelled, resumed = gw.set_agent_revoked(
                                str(b.get("id", "")), bool(b.get("revoked")),
                                cancel_waiting=bool(b.get("emergency")))
                            return self._json(200, {"agent": ag.public(), "cancelled_approvals": cancelled,
                                                    "resumed_approvals": resumed})
                        return self._json(200, {"agent": gw.agents.update(b.get("id", ""), **kw).public()})
                except (ValueError, KeyError) as e:
                    raise GatewayError("bad_agent", str(e), 422)
            if method == "POST" and route == "chat":
                b = self._body()
                text, sid = str(b.get("text", ""))[:2000], str(b.get("sid", ""))
                ag = next((a for a in gw.agents.list() if a.id == b.get("agent")), None)
                if ag is not None and ag.kind == "llm":
                    # диалог с самим агентом: вопрос уходит его модели с его ролью, а не аналитику Finvex
                    return self._json(200, {"answer": runner.chat(ag.id, text), "images": [], "via": "agent"})
                if not chat.available:
                    raise GatewayError("chat_off", chat.note, 503)
                if not llm.has_key():
                    raise GatewayError("no_key", "Нужен ключ LLM: добавьте его во вкладке «Настройки»", 409)
                if ag is not None:
                    sid = "agent-" + ag.id
                    last = "; ".join(f"{v['intent']['side']} {v['intent']['symbol']} {v['intent']['quantity']:g} -> {v['decision']}"
                                     for v in gw.list_verdicts(5, "", ag.id))
                    text = (f"[Контекст: чат агента «{ag.name}», режим {ag.mode}. Последние решения шлюза: {last or 'нет'}. "
                            f"Отвечай про этого агента и его бумаги.]\n{text}")
                res = chat.ask(sid, text)
                if ag is not None:
                    res = {**res, "via": "analyst", "note": f"Агент «{ag.name}» работает снаружи или по адресу, и Finvex не может вести с ним диалог. Отвечает аналитик Finvex по решениям этого агента в шлюзе."}
                return self._json(200, res)
            if method == "GET" and route == "chart":
                p = chat.image_path(g("sid"), g("name"))
                if not p:
                    raise GatewayError("not_found", "файл не найден", 404)
                return self._send(200, p.read_bytes(), "image/png")
            raise GatewayError("not_found", "неизвестный маршрут", 404)

        def _asset(self, symbol: str, rng: str, exchange: str = "") -> None:
            if rng not in RANGES:
                raise GatewayError("bad_range", "диапазон: 1d, 1w, 1m, 3m, 1y", 422)
            tf, bars, label = RANGES[rng]
            source = "demo"
            df = None
            if not getattr(gw, "demo", False):
                try:
                    df, source = fetch_public_candles(symbol, rng, exchange)
                except Exception:
                    df = None
            if df is None:
                try:
                    df = gw.candles(symbol, tf, bars)
                    source = "demo" if getattr(gw, "demo", False) else "gateway"
                except Exception as e:
                    msg = str(e)
                    raise GatewayError("no_data", msg if msg.startswith("нет данных") else f"нет данных по {symbol or '?'}: {msg[:100]}", 404)
            pts = [[ts.isoformat(timespec="minutes"), round(float(c), 4)] for ts, c in zip(df.index, df["close"])]
            candles = [[ts.isoformat(timespec="minutes"), round(float(o), 4), round(float(h), 4), round(float(l), 4), round(float(c), 4)]
                       for ts, o, h, l, c in zip(df.index, df["open"], df["high"], df["low"], df["close"])]
            self._json(200, {"symbol": symbol, "timeframe": label, "source": source, "points": pts, "candles": candles,
                             "first": pts[0][1], "last": pts[-1][1],
                             "high": round(float(df["high"].max()), 4), "low": round(float(df["low"].min()), 4),
                             "volume": round(float(df["volume"].sum()), 0), "synthetic": source == "demo"})

        def do_GET(self): self._dispatch("GET")
        def do_HEAD(self): self._dispatch("GET")
        def do_POST(self): self._dispatch("POST")
        def do_PUT(self): self._dispatch("PUT")
        def do_PATCH(self): self._dispatch("PATCH")
        def do_DELETE(self): self._dispatch("DELETE")

    srv = ThreadingHTTPServer((host, port), H)
    srv.news_pipeline = pipeline
    srv.daemon_threads = True
    bound[0] = srv.server_address[1]
    return srv
