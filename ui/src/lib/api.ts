import { useCallback, useEffect, useState } from 'react';

export const getToken = (): string => {
  const m = document.querySelector<HTMLMetaElement>('meta[name=finvex-token]')?.content ?? '';
  return m && m !== '__TOKEN__' ? m : ((import.meta.env.VITE_FINVEX_TOKEN as string | undefined) ?? '');   // в dev токен берётся из .env.local
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<T> {
  const hasBody = init.body !== undefined;
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers: { 'X-Token': getToken(), ...(init.headers ?? {}), ...(hasBody ? { 'Content-Type': 'application/json' } : {}) },
    body: hasBody ? JSON.stringify(init.body) : undefined,
    signal: init.signal,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'http', data?.error?.message ?? res.statusText);
  return data as T;
}

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  /** HTTP status and backend error code are kept for states that must distinguish 404 from 503. */
  errorStatus: number | null;
  errorCode: string | null;
  loading: boolean;
  reload: () => void;
}

export function useApi<T>(path: string | null, pollMs = 0): ApiState<T> {
  const [s, setS] = useState<{ data: T | null; error: string | null; errorStatus: number | null; errorCode: string | null; loading: boolean }>({
    data: null,
    error: null,
    errorStatus: null,
    errorCode: null,
    loading: !!path,
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) { setS({ data: null, error: null, errorStatus: null, errorCode: null, loading: false }); return; }
    const ac = new AbortController();
    let alive = true;
    const run = async () => {
      try { const d = await api<T>(path, { signal: ac.signal }); if (alive) setS({ data: d, error: null, errorStatus: null, errorCode: null, loading: false }); }
      catch (e) {
        if (alive && (e as Error).name !== 'AbortError') {
          const ae = e instanceof ApiError ? e : null;
          setS(p => ({ ...p, error: (e as Error).message, errorStatus: ae?.status ?? null, errorCode: ae?.code ?? null, loading: false }));
        }
      }
    };
    setS(p => ({ ...p, loading: true }));
    void run();
    const id = pollMs ? window.setInterval(run, pollMs) : 0;
    return () => { alive = false; ac.abort(); if (id) window.clearInterval(id); };
  }, [path, pollMs, tick]);
  const reload = useCallback(() => setTick(t => t + 1), []);
  return { ...s, reload };
}
