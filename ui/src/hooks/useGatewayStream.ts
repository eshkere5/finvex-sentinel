import { chartOnly, forecastInterval, publicMarket } from '../lib/marketVenues';
import { intervals, watchMarket } from '../lib/marketStream';
import { useEffect } from 'react';
import { api } from '../lib/api';
import { useRealtimeEvent } from '../core/realtime';
import { useTerminalStore } from '../store/useTerminalStore';
import type {
  AssetResp,
  ForecastZoneResp,
  MarketContextResp,
  StreamEnvelope,
  StreamGenericData,
  StreamTickPayload,
  StreamVerdictData,
  TerminalSnapResp,
} from '../types/terminal';

const REQUEST_TIMEOUT_MS = 20_000;

/** Загружает снимок Терминала и держит SSE-поток с автопереподключением и защитой от утечек. */
export function useGatewayStream(): void {
  const symbol = useTerminalStore(s => s.symbol);
  const exchange = useTerminalStore(s => s.exchange);
  const range = useTerminalStore(s => s.range);

  const reloadNonce = useTerminalStore(s => s.reloadNonce);
  const ready = useTerminalStore(s => s.candles.length > 0);
  useEffect(() => {
    if (!publicMarket || !ready) return;
    const tf = forecastInterval(exchange, range);
    const matches = () => {
      const current = useTerminalStore.getState();
      return current.symbol === symbol && current.exchange === exchange && current.range === range;
    };
    return watchMarket(exchange, symbol, tf,
      bar => matches() && useTerminalStore.getState().mergeLive(bar, intervals[tf] * 60),
      feed => { if (matches() && feed !== useTerminalStore.getState().feed) useTerminalStore.setState({ feed }); });
  }, [ready, exchange, range, symbol]);

  // 1. Свечи, снимок и контекст грузятся независимо: медленный контекст не блокирует график.
  //    У каждого запроса есть таймаут; всё отменяется при смене тикера/периода/биржи.
  useEffect(() => {
    const ac = new AbortController();
    const st = useTerminalStore.getState();
    const exParam = exchange ? `&exchange=${encodeURIComponent(exchange)}` : '';
    const sym = encodeURIComponent(symbol);

    const call = <T,>(path: string, timeout = REQUEST_TIMEOUT_MS): Promise<T> => {
      const local = new AbortController();
      const abort = () => local.abort();
      const timer = window.setTimeout(abort, timeout);
      ac.signal.addEventListener('abort', abort, { once: true });
      return api<T>(path, { signal: local.signal }).finally(() => {
        window.clearTimeout(timer);
        ac.signal.removeEventListener('abort', abort);
      });
    };
    const msg = (e: unknown): string =>
      e instanceof DOMException && e.name === 'AbortError' ? 'сервер не ответил вовремя' : e instanceof Error ? e.message : 'ошибка загрузки';

    const loadAsset = async () => {
      try {
        const v = await call<AssetResp>(`/api/asset?symbol=${sym}&range=${range}${exParam}`);
        if (!ac.signal.aborted) {
          st.setAsset(v, null);
          if (publicMarket) void loadForecast();
        }
      } catch (e) {
        if (ac.signal.aborted) return;
        // при фоновом обновлении ошибка не стирает уже показанные свечи
        st.setAsset(null, msg(e));
        if (publicMarket && !useTerminalStore.getState().candles.length) st.setForecastLoading(false);
      }
    };
    const loadSnap = async () => {
      try {
        const v = await call<TerminalSnapResp>(`/api/terminal?symbol=${sym}`);
        if (!ac.signal.aborted) st.applySnapshot(v);
      } catch {
        /* снимок необязателен: поток тиков продолжит работу */
      }
    };
    const loadCtx = async () => {
      try {
        const v = await call<MarketContextResp>(`/api/market-context?symbol=${sym}`);
        if (!ac.signal.aborted) st.setContext(v);
      } catch {
        if (!ac.signal.aborted) st.setContext(null);
      }
    };
    const forecastTf = forecastInterval(exchange, range);
    let calculating = false;
    let expiry = 0;
    const loadForecast = async () => {
      if (calculating) return;
      if (!forecastTf) {
        st.setForecastZone({ status: 'unsupported', error: 'Для 10-минутных свечей MOEX нет модели. Выберите неделю.' }, null);
        return;
      }
      if (publicMarket && expiry > Date.now()) return;
      calculating = true;
      st.setForecastLoading(true);
      try {
        const v = await call<ForecastZoneResp>(`/api/forecast/zone?symbol=${sym}&tf=${forecastTf}${exParam}`, 600_000);
        if (ac.signal.aborted) return;
        if (publicMarket && v.status === 'ok') {
          const current = useTerminalStore.getState();
          const anchor = current.candles.find(c => c.t === Date.parse(v.as_of ?? '') / 1000);
          if (v.source !== current.asset?.source || v.symbol !== symbol || v.timeframe !== forecastTf ||
             !anchor || !v.last || Math.abs(anchor.c - v.last) > Math.abs(v.last) * 1e-8) {
            st.setForecastZone({ status: 'mismatch' }, null);
            return;
          }
          expiry = Date.parse(v.valid_until ?? '');
          if (!Number.isFinite(expiry) || expiry <= Date.now()) v.stale = true;
        }
        st.setForecastZone(v, null);
      } catch (e) {
        if (!ac.signal.aborted) st.setForecastZone(null, msg(e));
      } finally {
        calculating = false;
      }
    };
    const loadAll = () => {
      void loadAsset();
      void loadSnap();
      if (!publicMarket) void loadForecast();
      if (!chartOnly(exchange)) void loadCtx();
    };
    loadAll();
    const refreshId = window.setInterval(() => {
      if (document.visibilityState === 'visible') loadAll();
    }, 60_000);
    const checkExpiry = () => {
      if (publicMarket && expiry && Date.now() >= expiry) {
        expiry = 0;
        st.setForecastZone(null, null);
        if (!document.hidden) void loadAsset();
      }
    };
    const clock = publicMarket ? window.setInterval(checkExpiry, 1000) : 0;
    const resume = () => { if (publicMarket && !document.hidden) void loadAsset(); };
    document.addEventListener('visibilitychange', resume);
    return () => {
      ac.abort();
      document.removeEventListener('visibilitychange', resume);
      window.clearInterval(clock);
      window.clearInterval(refreshId);
    };
  }, [symbol, exchange, range, reloadNonce]);

  // 2. События приходят из общего RealtimeProvider: здесь только обновляем Terminal-store.
  useRealtimeEvent('tick', event => {
    try {
      const payload = JSON.parse(event.data) as StreamTickPayload;
      useTerminalStore.getState().applyTick(payload);
    } catch {
      /* игнорируем битый JSON */
    }
  });

  useRealtimeEvent('verdict', event => {
    try {
      const env = JSON.parse(event.data) as StreamEnvelope<StreamVerdictData>;
      useTerminalStore.getState().pushVerdict(env.id, env.ts, env.data);
    } catch {
      /* игнорируем битый JSON */
    }
  });

  useRealtimeEvent('verify', event => {
    try {
      const env = JSON.parse(event.data) as StreamEnvelope<StreamGenericData>;
      useTerminalStore.getState().pushGenericEvent('verify', env.id, env.ts, env.data);
    } catch {
      /* игнорируем битый JSON */
    }
  });

  useRealtimeEvent('module', event => {
    try {
      const env = JSON.parse(event.data) as StreamEnvelope<StreamGenericData>;
      useTerminalStore.getState().pushGenericEvent('module', env.id, env.ts, env.data);
    } catch {
      /* игнорируем битый JSON */
    }
  });
}
