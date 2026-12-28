import { useEffect, useRef, type ReactNode } from 'react';
import { getToken } from '../lib/api';
import { rememberTiming } from '../lib/timingCache';
import { useTerminalStore } from '../store/useTerminalStore';
import type { StreamEnvelope, StreamVerdictData } from '../types/terminal';

export type RealtimeEventName = 'tick' | 'verdict' | 'verify' | 'module' | 'flow';
type RealtimeHandler = (event: MessageEvent<string>) => void;

const listeners = new Map<RealtimeEventName, Set<RealtimeHandler>>();

export function subscribeRealtime(name: RealtimeEventName, handler: RealtimeHandler): () => void {
  const set = listeners.get(name) ?? new Set<RealtimeHandler>();
  set.add(handler);
  listeners.set(name, set);
  return () => {
    set.delete(handler);
    if (!set.size) listeners.delete(name);
  };
}

/** Subscribe a component to the single app-level SSE connection. */
export function useRealtimeEvent(name: RealtimeEventName, handler: RealtimeHandler): void {
  const current = useRef(handler);
  current.current = handler;
  useEffect(() => subscribeRealtime(name, event => current.current(event)), [name]);
}

/**
 * One EventSource for the whole app. It owns reconnects and the connection status;
 * pages only subscribe to the events they need.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const symbol = useTerminalStore(s => s.symbol);

  useEffect(() => {
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let retryCount = 0;
    let closed = false;

    const emit = (name: RealtimeEventName, event: MessageEvent<string>) => {
      for (const handler of listeners.get(name) ?? []) handler(event);
    };

    const connect = () => {
      if (closed) return;
      const store = useTerminalStore.getState();
      store.setStatus(retryCount > 0 ? 'reconnecting' : 'connecting');
      const url = `/api/stream?symbol=${encodeURIComponent(symbol)}&last=${store.lastId}&t=${encodeURIComponent(getToken())}`;
      es = new EventSource(url);

      es.onopen = () => {
        retryCount = 0;
        useTerminalStore.getState().setStatus('live');
      };

      es.onerror = () => {
        if (closed) return;
        retryCount += 1;
        useTerminalStore.getState().setStatus(retryCount >= 3 ? 'offline' : 'reconnecting');
        if (es && es.readyState === EventSource.CLOSED) {
          es.close();
          es = null;
          const delay = Math.min(10_000, 500 * Math.pow(2, Math.min(retryCount, 5)));
          retryTimer = window.setTimeout(connect, delay);
        }
      };

      es.addEventListener('tick', event => emit('tick', event));
      es.addEventListener('verdict', event => {
        try {
          const env = JSON.parse(event.data) as StreamEnvelope<StreamVerdictData>;
          if (env.data.timing_ms) rememberTiming(env.data.id, env.data.timing_ms);
        } catch {
          /* malformed event; the terminal subscriber will ignore it too */
        }
        emit('verdict', event);
      });
      es.addEventListener('verify', event => emit('verify', event));
      es.addEventListener('module', event => emit('module', event));
      es.addEventListener('flow', event => emit('flow', event));
    };

    const closeStream = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (es) {
        es.close();
        es = null;
      }
    };
    // При уходе со страницы (включая bfcache) закрываем поток: иначе браузер
    // держит шесть SSE-соединений, и следующий документ ждёт TTFB десятки секунд.
    const onPageHide = () => {
      closed = true;
      closeStream();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || !closed) return;
      closed = false;
      retryCount = 0;
      connect();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);

    connect();

    return () => {
      closed = true;
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      closeStream();
    };
  }, [symbol]);

  return <>{children}</>;
}
