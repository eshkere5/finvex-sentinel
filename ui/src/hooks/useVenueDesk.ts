import { useState } from 'react';
import { api, apiMessage, useApi, type ApiState } from '../lib/api';
import { isRuntime } from '../lib/operator';
import type { RuntimeStatus } from '../types/runtime';

export interface VenueDesk {
  runtime: ApiState<RuntimeStatus>;
  busy: string;
  error: string;
  notice: string;
  run: <T = unknown>(name: string, path: string, body?: unknown, method?: 'POST' | 'PUT') => Promise<T | null>;
}

/** Счета, заявки и состояние торговли. Одно действие за раз, после ответа состояние перечитывается. */
export function useVenueDesk(): VenueDesk {
  const runtime = useApi<RuntimeStatus>('/api/runtime', 5000, isRuntime);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const run = async <T,>(name: string, path: string, body?: unknown, method: 'POST' | 'PUT' = 'POST'): Promise<T | null> => {
    if (busy) return null;
    setBusy(name); setError(''); setNotice('');
    try {
      const result = await api<T>(path, { method, body: body ?? {} });
      setNotice(`${name}: готово`);
      return result;
    } catch (e) {
      setError(`${name}: ${apiMessage(e, true)}`);
      return null;
    } finally {
      setBusy('');
      runtime.reload();
    }
  };
  return { runtime, busy, error, notice, run };
}

/** Торговля закрыта и для агентов, и для ручных заявок: по кнопке или по автостопу. */
export function tradingHalted(status: RuntimeStatus | null): boolean {
  const control = status?.external?.control;
  return !!(status?.gate.kill_switch || control?.stopped || control?.kill_switch || control?.autostop.some(a => a.latched));
}
