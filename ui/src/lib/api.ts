import { useCallback, useEffect, useState } from 'react';
import { publicMarket } from './marketVenues';

export const getToken = (): string => {
  const m = document.querySelector<HTMLMetaElement>('meta[name=finvex-token]')?.content ?? '';
  return m && m !== '__TOKEN__' ? m : ((import.meta.env.VITE_FINVEX_TOKEN as string | undefined) ?? '');   // в dev токен берётся из .env.local
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  if (publicMarket && init.method && init.method !== 'GET') {
    throw new ApiError(403, 'read_only', 'Только просмотр рынка. Изменения в этой сессии отключены.');
  }
  const hasBody = init.body !== undefined;
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers: { 'X-Token': getToken(), ...(hasBody ? { 'Content-Type': 'application/json' } : {}) },
    body: hasBody ? JSON.stringify(init.body) : undefined,
    signal: init.signal,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'http', data?.error?.message ?? res.statusText);
  if (data === null) throw new ApiError(res.status, 'response', 'Сервер вернул пустой или неверный ответ.');
  return data as T;
}

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  /** HTTP status and backend error code are kept for states that must distinguish 404 from 503. */
  errorStatus: number | null;
  errorCode: string | null;
  loading: boolean;
  updatedAt: number | null;
  reload: () => void;
}

export function apiMessage(error: unknown, command = false) {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return error.message;
  if (command) return 'Исход действия не подтверждён. Обновите данные и проверьте журнал перед повтором.';
  if (error instanceof ApiError) return error.message;
  return 'Нет ответа от сервера. Проверьте подключение и повторите запрос.';
}

type Snapshot<T> = Omit<ApiState<T>, 'reload'> & { path: string | null };

function empty<T>(path: string | null): Snapshot<T> {
  return { path, data: null, error: null, errorStatus: null, errorCode: null, loading: !!path, updatedAt: null };
}

export function useApi<T>(path: string | null, pollMs = 0, validate?: (raw: unknown) => raw is T): ApiState<T> {
  const [s, setS] = useState<Snapshot<T>>(() => empty(path));
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) { setS(empty(null)); return; }
    let active = true;
    let timer = 0;
    let controller: AbortController | undefined;
    const run = async () => {
      const ac = new AbortController();
      controller = ac;
      const deadline = validate ? window.setTimeout(() => ac.abort(), 12_000) : 0;
      try {
        const data = await api<T>(path, { signal: ac.signal });
        if (validate && !validate(data)) throw new ApiError(200, 'response', 'Неполный ответ сервера. Обновите данные.');
        if (active) setS({ ...empty<T>(path), data, updatedAt: Date.now(), loading: false });
      } catch (e) {
        if (!active) return;
        const ae = e instanceof ApiError ? e : null;
        setS(p => ({ ...p, error: apiMessage(e), errorStatus: ae?.status ?? null, errorCode: ae?.code ?? null, loading: false }));
      } finally {
        window.clearTimeout(deadline);
        // Следующий опрос начинается только после завершения предыдущего.
        if (active && pollMs) timer = window.setTimeout(run, pollMs);
      }
    };
    setS(p => p.path === path ? { ...p, loading: true } : empty<T>(path));
    void run();
    return () => { active = false; controller?.abort(); window.clearTimeout(timer); };
  }, [path, pollMs, tick, validate]);
  const reload = useCallback(() => setTick(t => t + 1), []);
  return { ...(s.path === path ? s : empty<T>(path)), reload };
}
