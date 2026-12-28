import { useEffect, useState } from 'react';
import { useModuleRegistry } from '../core/moduleRegistry';
import { useRealtimeEvent } from '../core/realtime';
import { useApi, type ApiState } from '../lib/api';
import type { FlowView } from '../types/flow';

/** Лента крупных сделок. Опрос раз в три секунды, а о новой крупной сделке сервер сообщает сразу. */
export function useFlow(exchange: string, symbol: string): ApiState<FlowView> & { absent: boolean } {
  const on = useModuleRegistry(s => s.enabled.flow ?? false);
  const [absent, setAbsent] = useState(false);
  const state = useApi<FlowView>(on && symbol && !absent ? `/api/flow?symbol=${encodeURIComponent(symbol)}&exchange=${exchange}` : null, 3000);
  // В демо лента не подключена вовсе: спрашивать её каждые три секунды незачем.
  useEffect(() => { if (state.errorCode === 'flow_off') setAbsent(true); }, [state.errorCode]);
  useRealtimeEvent('flow', event => {
    try {
      const { data } = JSON.parse(event.data) as { data: { venue: string; symbol: string } };
      if (data.symbol === state.data?.symbol && data.venue === state.data.venue) state.reload();
    } catch { /* следующий опрос принесёт то же */ }
  });
  return { ...state, absent };
}
