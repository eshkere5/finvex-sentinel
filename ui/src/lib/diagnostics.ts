import { useDiagStore, type DiagId } from '../store/useDiagStore';
import type { AdaptersResp, CheckResp, LedgerResp } from '../types/gateway';
import { probe } from './timedApi';

const st = () => useDiagStore.getState();
const fmtMs = (ms: number): string => `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;

function done(id: DiagId, ok: boolean, ms: number, message: string): void {
  st().setResult(id, { status: ok ? 'ok' : 'fail', ms, message });
  st().push(ok ? 'OK' : 'FAIL', `${id}: ${message} (${fmtMs(ms)})`);
}

export async function checkLlm(): Promise<void> {
  st().setResult('llm', { status: 'running', ms: null, message: 'проверяю…' });
  st().push('INFO', 'LLM: POST /api/settings/check');
  const r = await probe<CheckResp>('/api/settings/check', { method: 'POST', body: {} });
  if (!r.ok) done('llm', false, r.ms, r.error);
  else done('llm', r.data.ok, r.ms, r.data.message);
}

export async function checkData(): Promise<void> {
  st().setResult('data', { status: 'running', ms: null, message: 'проверяю…' });
  st().push('INFO', 'Источники данных: GET /api/adapters');
  const list = await probe<AdaptersResp>('/api/adapters');
  if (!list.ok) { done('data', false, list.ms, list.error); return; }
  const names = list.data.market_data.map(a => a.name).slice(0, 8);
  st().push('INFO', `Исполнение (брокер): ${list.data.execution.type}, ${list.data.execution.enabled ? 'включено' : 'выключено'}. Проверка заявок брокеру здесь не выполняется.`);
  if (!names.length) { done('data', false, list.ms, 'источники данных не настроены'); return; }
  let total = list.ms;
  let bad = 0;
  for (const name of names) {
    const r = await probe<CheckResp>('/api/adapters/check', { method: 'POST', body: { name } });
    total += r.ms;
    const ok = r.ok && r.data.ok;
    if (!ok) bad += 1;
    st().push(ok ? 'OK' : 'FAIL', `${name}: ${r.ok ? r.data.message : r.error} (${fmtMs(r.ms)})`);
  }
  done('data', bad === 0, total, bad === 0 ? `доступно источников: ${names.length}` : `недоступно источников: ${bad} из ${names.length}`);
}

export async function checkLedger(): Promise<void> {
  st().setResult('ledger', { status: 'running', ms: null, message: 'проверяю…' });
  st().push('INFO', 'Журнал: GET /api/ledger');
  const r = await probe<LedgerResp>('/api/ledger');
  if (!r.ok) { done('ledger', false, r.ms, r.error); return; }
  const c = r.data.chain;
  done('ledger', c.ok, r.ms, c.ok ? `цепочка цела, записей: ${r.data.count}` : `цепочка нарушена на записи № ${c.broken_at ?? '?'}`);
}

export async function checkAll(): Promise<void> {
  if (st().busy) return;
  st().setBusy(true);
  try {
    await checkLlm();
    await checkData();
    await checkLedger();
  } finally {
    st().setBusy(false);
  }
}

export async function checkOne(id: DiagId): Promise<void> {
  if (st().busy) return;
  st().setBusy(true);
  try {
    if (id === 'llm') await checkLlm();
    else if (id === 'data') await checkData();
    else await checkLedger();
  } finally {
    st().setBusy(false);
  }
}
