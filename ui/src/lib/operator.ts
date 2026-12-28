import { useEffect, useState } from 'react';
import type { ApiState } from './api';
import type { Approval, ApprovalsResp, StateResp, AgentLite } from '../types/gateway';
import type { RuntimeStatus } from '../types/runtime';

export function record(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

const statuses = ['awaiting_approval', 'approved', 'denied', 'expired', 'executing', 'executed', 'failed', 'unknown', 'cancelled'];
const date = (x: unknown) => typeof x === 'string' && Number.isFinite(Date.parse(x));

export function isOperatorState(x: unknown): x is StateResp {
  return record(x) && typeof x.demo === 'boolean' && record(x.execution) && typeof x.execution.enabled === 'boolean';
}

export function isAgents(x: unknown): x is { items: AgentLite[] } {
  return record(x) && Array.isArray(x.items) && x.items.every(a =>
    record(a) && typeof a.id === 'string' && typeof a.name === 'string' && (a.mode === 'shadow' || a.mode === 'enforce'));
}

export function isApproval(x: unknown): x is Approval {
  return record(x) && typeof x.approval_id === 'string' && typeof x.agent_id === 'string'
    && typeof x.status === 'string' && statuses.includes(x.status) && date(x.expires_at) && date(x.created_at)
    && record(x.intent) && typeof x.intent.symbol === 'string' && typeof x.intent.quantity === 'number'
    && (x.intent.side === 'buy' || x.intent.side === 'sell') && record(x.steps)
    && typeof x.steps.execution === 'string' && typeof x.steps.approval === 'string'
    && (x.price_shift_pct == null || typeof x.price_shift_pct === 'number')
    && Array.isArray(x.log) && x.log.every(e => record(e) && typeof e.actor === 'string' && date(e.ts));
}

export function isQueue(x: unknown): x is ApprovalsResp {
  return record(x) && date(x.now) && Array.isArray(x.items) && x.items.every(isApproval)
    && record(x.stats) && typeof x.stats.total === 'number' && record(x.journal) && typeof x.journal.ok === 'boolean';
}

export function isRuntime(x: unknown): x is RuntimeStatus {
  const latch = (l: unknown) => record(l) && typeof l.latched === 'boolean';
  const rows = (v: unknown, ...fields: string[]) => Array.isArray(v) &&
    v.every(row => record(row) && fields.every(k => typeof row[k] === 'string'));
  return record(x) && typeof x.enabled === 'boolean' && record(x.gate)
    && typeof x.gate.kill_switch === 'boolean' && typeof x.gate.paused === 'boolean'
    && typeof x.gate.agents_stopped === 'boolean' && Array.isArray(x.latch) && x.latch.every(latch)
    && Array.isArray(x.assets) && (!x.enabled || x.assets.length > 0)
    && x.assets.every(a => record(a) && typeof a.symbol === 'string' && typeof a.account_id === 'string'
      && typeof a.adapter === 'string' && typeof a.currency === 'string' && latch(a.latch)
      && rows(a.orders, 'order_id', 'status', 'quantity', 'filled_qty') && rows(a.hanging, 'reservation_id')
      && rows(a.reservations, 'reservation_id', 'status', 'notional') && rows(a.findings, 'kind', 'severity')
      && (a.last_reconcile === null || (record(a.last_reconcile) && typeof a.last_reconcile.findings === 'number'
        && typeof a.last_reconcile.resolved_unknown === 'number')));
}

export function isStale(s: Pick<ApiState<unknown>, 'error' | 'updatedAt'>, now = Date.now()) {
  return !!s.error || !s.updatedAt || now - s.updatedAt >= 15_000;
}

export function useOperatorClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, []);
  return now;
}

export function updateTime(ms: number | null) {
  return ms ? new Date(ms).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow' }) + ' МСК' : 'ещё не получены';
}
