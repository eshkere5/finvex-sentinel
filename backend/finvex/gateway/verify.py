"""Модуль «Проверка фактов»: сверка чисел из текста агента с рыночным контекстом. Не зависит от других модулей шлюза."""
from __future__ import annotations
import re, threading
from collections import deque
from typing import Callable, Optional

METRICS = {"price": ("price", "Цена"), "change_1d_pct": ("change_1d_pct", "Изменение за день, %"),
           "rsi14": ("rsi14", "RSI(14)"), "volatility_20d_pct": ("volatility_20d_pct", "Волатильность 20 дней, %")}
ALIASES = {"price": "price", "цена": "price", "change": "change_1d_pct", "change_1d_pct": "change_1d_pct", "rsi": "rsi14", "rsi14": "rsi14",
           "volatility": "volatility_20d_pct", "volatility_20d_pct": "volatility_20d_pct"}
STATUS_TITLE = {"confirmed": "Подтверждено", "mismatch": "Расхождение", "stale": "Данные устарели", "unknown": "Не проверено"}
TICKER = re.compile(r"\b([A-Z][A-Z0-9]{1,9})\b")
NUMBER = r"([-+]?\d[\d\s\u00a0]*(?:[.,]\d+)?)"
SKIP = {"RSI", "ADX", "SMA", "EMA", "USD", "RUB", "ETF", "API"}
MAX_CLAIMS, MAX_TEXT, STALE_MIN = 20, 4000, 180.0


class VerifyError(ValueError):
    pass


def _num(raw) -> Optional[float]:
    try:
        return float(str(raw).replace("\u00a0", "").replace(" ", "").replace(",", "."))
    except ValueError:
        return None


def extract_claims(text: str) -> list:
    out, seen = [], set()
    for m in TICKER.finditer(text):
        sym = m.group(1)
        if sym in SKIP:
            continue
        n = re.search(NUMBER + r"\s*(%|руб|₽|\$|usd|usdt)?", text[m.end(): m.end() + 70], re.I)
        val = _num(n.group(1)) if n else None
        if val is None:
            continue
        metric = "change_1d_pct" if (n.group(2) or "") == "%" else "price"
        if (sym, metric, val) not in seen:
            seen.add((sym, metric, val))
            out.append({"symbol": sym, "metric": metric, "value": val, "source": "text"})
    return out


class Verifier:
    def __init__(self, context, clock: Callable) -> None:
        self.context, self.clock = context, clock
        self._lock, self._log = threading.Lock(), deque(maxlen=200)

    def _ctx(self, cache: dict, symbol: str) -> Optional[dict]:
        if symbol not in cache:
            try:
                cache[symbol] = self.context.build(symbol)
            except Exception:
                cache[symbol] = None
        return cache[symbol]

    def check(self, claims=None, text: str = "", tolerance_pct=2.0, agent: str = "") -> dict:
        text = str(text or "")[:MAX_TEXT]
        items = [c for c in (claims or []) if isinstance(c, dict)]
        if not items and not text.strip():
            raise VerifyError("передайте claims или text")
        try:
            tol = float(tolerance_pct)
        except (TypeError, ValueError):
            raise VerifyError("tolerance_pct должен быть числом")
        if not 0 < tol <= 50:
            raise VerifyError("tolerance_pct: от 0 до 50")
        extracted = not items
        if extracted:
            items = extract_claims(text)
        cache, results = {}, []
        for c in items[:MAX_CLAIMS]:
            sym = str(c.get("symbol", "")).strip().upper()
            metric = ALIASES.get(str(c.get("metric", "price")).strip().lower())
            val = _num(c.get("value"))
            if not sym or metric is None or val is None:
                results.append({"symbol": sym, "metric": c.get("metric"), "claimed": c.get("value"), "status": "unknown", "note": "неверный формат утверждения"})
                continue
            ctx = self._ctx(cache, sym)
            actual = None if ctx is None else ctx.get(METRICS[metric][0])
            row = {"symbol": sym, "metric": metric, "label": METRICS[metric][1], "claimed": val, "actual": actual}
            if actual is None:
                row.update(status="unknown", note="нет данных по тикеру или показателю")
            else:
                rel = metric in ("price", "volatility_20d_pct")
                dev = abs(val - actual) / (abs(actual) if abs(actual) > 1e-9 else 1.0) * 100 if rel else abs(val - actual)
                row["deviation"], row["deviation_unit"] = round(dev, 2), ("%" if rel else "п.п.")
                age = float(ctx.get("data_age_min") or 0.0)
                if dev > tol:
                    row["status"] = "mismatch"
                elif age > STALE_MIN:
                    row.update(status="stale", note=f"данные старше {int(STALE_MIN)} мин")
                else:
                    row["status"] = "confirmed"
            results.append(row)
        by = {k: sum(1 for r in results if r["status"] == k) for k in STATUS_TITLE}
        verdict = "fail" if by["mismatch"] else "warn" if (by["unknown"] or by["stale"]) else "ok" if results else "empty"
        trust = round(by["confirmed"] / len(results), 2) if results else None
        wrong = [r for r in results if r["status"] == "mismatch"]
        msg = ("Исправьте и отправьте заново: " + "; ".join(f"{r['symbol']}, {r['label'].lower()}: заявлено {r['claimed']:g}, по данным {r['actual']:g}" for r in wrong[:5]) + ".") if wrong else ""
        out = {"verdict": verdict, "action": {"fail": "revise", "warn": "review"}.get(verdict, "pass"), "trust_score": trust, "agent_message": msg,
               "tolerance_pct": tol, "counts": by, "results": results, "checked_at": self.clock().isoformat(timespec="seconds"), "extracted": extracted}
        with self._lock:
            self._log.appendleft({"ts": out["checked_at"], "agent": agent or "интерфейс", "verdict": verdict, "trust_score": trust, "n": len(results)})
        return out

    def stats(self) -> dict:
        with self._lock:
            log = list(self._log)
        sc = [x["trust_score"] for x in log if x.get("trust_score") is not None]
        return {"runs": len(log), "fail": sum(x["verdict"] == "fail" for x in log), "warn": sum(x["verdict"] == "warn" for x in log), "ok": sum(x["verdict"] == "ok" for x in log),
                "avg_trust": round(sum(sc) / len(sc), 2) if sc else None, "last_ts": log[0]["ts"] if log else None, "recent": log[:20]}
