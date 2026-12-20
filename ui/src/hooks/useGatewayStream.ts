import { useEffect } from 'react';
import { api } from '../lib/api';
import { useRealtimeEvent } from '../core/realtime';
import { useTerminalStore } from '../store/useTerminalStore';
import type {
  AssetResp,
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

  // 1. Свечи, снимок и контекст грузятся независимо: медленный контекст не блокирует график.
  //    У каждого запроса есть таймаут; всё отменяется при смене тикера/периода/биржи.
  useEffect(() => {
    const ac = new AbortController();
    const st = useTerminalStore.getState();
    const exParam = exchange ? `&exchange=${encodeURIComponent(exchange)}` : '';
    const sym = encodeURIComponent(symbol);

    const call = <T,>(path: string): Promise<T> => {
      const local = new AbortController();
      const timer = window.setTimeout(() => local.abort(), REQUEST_TIMEOUT_MS);
      ac.signal.addEventListener('abort', () => local.abort(), { once: true });
      return api<T>(path, { signal: local.signal }).finally(() => window.clearTimeout(timer));
    };
    const msg = (e: unknown): string =>
      e instanceof DOMException && e.name === 'AbortError' ? 'сервер не ответил вовремя' : e instanceof Error ? e.message : 'ошибка загрузки';

    const loadAsset = async () => {
      try {
        const v = await call<AssetResp>(`/api/asset?symbol=${sym}&range=${range}${exParam}`);
        if (!ac.signal.aborted) st.setAsset(v, null);
      } catch (e) {
        if (ac.signal.aborted) return;
        // при фоновом обновлении ошибка не стирает уже показанные свечи
        if (useTerminalStore.getState().candles.length === 0) st.setAsset(null, msg(e));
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
    const loadAll = () => {
      void loadAsset();
      void loadSnap();
      void loadCtx();
    };
    loadAll();
    const refreshId = window.setInterval(() => {
      if (document.visibilityState === 'visible') loadAll();
    }, 60_000);
    return () => {
      ac.abort();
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
