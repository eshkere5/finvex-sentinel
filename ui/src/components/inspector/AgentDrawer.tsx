import { useState } from 'react';
import { api, useApi } from '../../lib/api';
import { fmt, MONO } from './tokens';
import { Section, Status } from './shared';
import type { AgentRow, MonitorResp } from './types';
import type { Mandate } from '../../types/gateway';

export function AgentDrawer({ id }: { id: string }) {
  const agents = useApi<{ items: AgentRow[] }>('/api/agents', 5000), mon = useApi<MonitorResp>('/api/monitor', 5000);
  const mandates = useApi<{ items: Mandate[] }>('/api/mandates', 5000);
  const a = agents.data?.items.find(x => x.id === id), st = mon.data?.agents.find(x => x.agent_id === id);
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  if (!a) return <Status loading={agents.loading} error={agents.error ?? (agents.data ? 'Агент не найден.' : null)} />;
  const patch = async (body: Record<string, unknown>, ask?: string) => {
    if (ask && !window.confirm(ask)) return;
    setBusy(true); setErr(null);
    try { await api('/api/agents', { method: 'PATCH', body: { id, ...body } }); agents.reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const state = a.revoked ? 'paused' : a.mode;
  const activeMandates = (mandates.data?.items ?? []).filter(m => m.status === 'active' && (!m.agents.length || m.agents.includes(a.id)));
  const Seg = ({ v, label, onClick }: { v: string; label: string; onClick: () => void }) => <button disabled={busy} onClick={onClick} aria-pressed={state === v} className={`flex-1 px-3 py-2 text-sm ${state === v ? 'bg-steel-soft text-steel-300' : 'text-muted hover:bg-raised'}`}>{label}</button>;
  return (
    <>
      <Section title={a.name}>
        <p className="text-xs text-muted">Тип: {a.kind}. Вердиктов за всё время: <span className={MONO}>{a.verdicts}</span></p>
        <div className="grid grid-cols-4 gap-2">{([['Всего', st?.total], ['Разрешено', st?.allow], ['Доработка', st?.revise], ['Отказ', st?.deny]] as const).map(([k, n]) => <div key={k} className="rounded-lg border border-line bg-card p-2"><div className="text-xs text-muted">{k}</div><div className={`text-lg ${MONO}`}>{n ?? '—'}</div></div>)}</div>
        <p className={`text-xs text-muted ${MONO}`}>Доля остановленных: {st ? `${fmt(st.held_pct, 1)}%` : '—'}</p>
      </Section>
      <Section title="Вызовы и предохранитель">
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg border border-line bg-card p-2"><div className="text-xs text-muted">Сегодня</div><div className={`text-lg ${MONO}`}>{a.calls_today ?? '—'}</div></div>
          <div className="rounded-lg border border-line bg-card p-2"><div className="text-xs text-muted">Квота</div><div className={`text-lg ${MONO}`}>{a.call_quota ?? '—'}</div></div>
          <div className="rounded-lg border border-line bg-card p-2"><div className="text-xs text-muted">Предохранитель</div><div className={`text-sm ${a.breaker?.state === 'open' ? 'text-deny' : 'text-ink'}`}>{a.breaker?.state ?? 'closed'}</div></div>
        </div>
        {a.breaker && a.breaker.state !== 'closed' ? <p className="text-xs text-deny">Повтор через {a.breaker.retry_in_s} с; сбоев подряд: {a.breaker.failures}.</p> : null}
      </Section>
      <Section title="Режим работы">
        <div className="flex overflow-hidden rounded-lg border border-control" role="group" aria-label="Режим агента">
          <Seg v="shadow" label="Проверка" onClick={() => patch({ mode: 'shadow', revoked: false })} />
          <Seg v="enforce" label="Передача брокеру" onClick={() => patch({ mode: 'enforce', revoked: false }, 'Включить передачу заявок брокеру? Одобренные шлюзом заявки уйдут на исполнение.')} />
          <Seg v="paused" label="Пауза" onClick={() => patch({ revoked: true })} />
        </div>
        <p className="text-xs text-muted">«Пауза» отзывает ключ: заявки агента перестают приниматься, вернуть можно кнопкой режима.</p>
      </Section>
      <Section title="Аварийно">
        <button disabled={busy || a.revoked} onClick={() => patch({ revoked: true }, `Остановить агента «${a.name}»? Его заявки перестанут приниматься.`)}
          className="w-full rounded-lg border border-deny/40 bg-deny/10 px-4 py-2 text-sm font-semibold text-deny hover:bg-deny/20 disabled:opacity-40">{a.revoked ? 'Агент остановлен' : 'Экстренная остановка агента'}</button>
        {err && <p role="alert" className="text-sm text-deny">{err}</p>}
      </Section>
      <Section title="Мандаты">
        {mandates.loading ? <p className="text-xs text-muted">Загрузка мандатов…</p> : activeMandates.length ? (
          <ul className="space-y-2">
            {activeMandates.map(m => (
              <li key={m.id} className="rounded-lg border border-line bg-card p-2 text-xs">
                <p className="text-ink">{m.text || 'Без описания'}</p>
                <p className="mt-1 text-muted">
                  {m.symbols.join(', ') || 'все тикеры'} · {m.sides.map(s => s === 'buy' ? 'покупка' : 'продажа').join(', ')}
                </p>
                <p className={`mt-0.5 text-faint ${MONO}`}>
                  ≤ {fmt(m.max_quantity, 0)} · {m.max_orders_per_day ?? '—'} действий/день · до {m.valid_until ? m.valid_until.slice(0, 10) : '—'}
                </p>
                {m.directive ? <p className="mt-1 whitespace-pre-wrap text-[11px] text-muted">Директива: {m.directive}</p> : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-xs text-muted">Нет активных мандатов для этого агента.</p>}
        <a href="#mandates" className="inline-block text-xs text-steel-300 underline decoration-steel/30 underline-offset-2 hover:decoration-steel">Открыть мандаты</a>
      </Section>
    </>);
}
