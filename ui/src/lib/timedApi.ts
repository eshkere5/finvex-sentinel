import { api } from './api';

type ApiInit = Parameters<typeof api>[1];

export interface Timed<T> { data: T; ms: number }
export type Probe<T> = { ok: true; data: T; ms: number } | { ok: false; error: string; ms: number };

export const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Запрос с замером времени «клиент → сервер → клиент», мс. Ошибка пробрасывается как есть. */
export async function timedApi<T>(path: string, init?: ApiInit): Promise<Timed<T>> {
  const t0 = performance.now();
  const data = await api<T>(path, init);
  return { data, ms: performance.now() - t0 };
}

/** То же, но без исключений: для диагностики, где важно время и при ошибке. */
export async function probe<T>(path: string, init?: ApiInit): Promise<Probe<T>> {
  const t0 = performance.now();
  try {
    const data = await api<T>(path, init);
    return { ok: true, data, ms: performance.now() - t0 };
  } catch (e) {
    return { ok: false, error: errMsg(e), ms: performance.now() - t0 };
  }
}
