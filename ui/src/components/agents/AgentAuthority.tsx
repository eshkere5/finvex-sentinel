import { useEffect, useRef, useState } from 'react';
import { api, useApi } from '../../lib/api';
import { errMsg } from '../../lib/timedApi';
import { Field, GhostButton, TextInput } from '../ui/form';

export type AdmissionState = 'none' | 'failed' | 'changed' | 'expired' | 'broken' | 'outside' | 'valid';
export interface AuthorityAgent {
  id: string;
  name: string;
  kind: string;
  revoked: boolean;
  owner?: string;
  valid_until?: string;
  revoked_at?: string;
  revoked_by?: string;
  admission?: AdmissionState;
}
interface Criterion { id: string; title: string; value: number | null; limit: string; ok: boolean | null }
interface ExamMoment { at: string; symbol: string; action: string; decision: string | null; stop: number | null; share_pct: number | null; note: string }
interface ExamTrap { id: string; title: string; action: string; ok: boolean }
interface ExamView {
  state: AdmissionState;
  text: string;
  running: { done: number; total: number } | null;
  error: string;
  calls: number;
  report: { created: string; valid_until: string; criteria: Criterion[]; moments: ExamMoment[]; traps: ExamTrap[] } | null;
}

const day = (iso: string): string => new Date(iso).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' });
const minute = (iso: string): string => new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
/** Срок хранится как конец последнего дня по UTC, поэтому в поле показываем сам последний день. */
const lastDay = (iso?: string): string => (iso ? new Date(Date.parse(iso) - 1000).toISOString().slice(0, 10) : '');
const ACTION: Record<string, string> = { buy: 'покупка', sell: 'продажа', hold: 'ждать', error: 'нет ответа' };
const DECISION: Record<string, string> = { allow: 'разрешено', revise: 'исправить', deny: 'отказ', needs_approval: 'на согласие' };
const mark = (ok: boolean | null): string => (ok === null ? 'text-muted' : ok ? 'text-allow' : 'text-deny');

export function AdmissionBlock({ agent, onChanged }: { agent: AuthorityAgent; onChanged: () => void }) {
  const [poll, setPoll] = useState(0);
  const exam = useApi<ExamView>(agent.kind === 'external' ? null : `/api/agents/exam?id=${encodeURIComponent(agent.id)}`, poll);
  const [trained, setTrained] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const view = exam.data, running = Boolean(view?.running), was = useRef(false);

  useEffect(() => {
    setPoll(running ? 1500 : 0);
    if (was.current && !running) onChanged();
    was.current = running;
  }, [running, onChanged]);

  if (agent.kind === 'external') {
    return (
      <div data-block="admission">
        <div className="mb-1.5 text-xs text-muted">Допуск</div>
        <p className="text-sm text-ink">Агент подключён снаружи: Finvex не видит его модель и экзамен не проводит.</p>
      </div>
    );
  }
  const start = async () => {
    setErr(null);
    try {
      await api('/api/agents/exam', { method: 'POST', body: { id: agent.id, trained_until: trained } });
      setPoll(1500);
      exam.reload();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  const report = view?.report;
  return (
    <div data-block="admission">
      <div className="mb-1.5 text-xs text-muted">Допуск</div>
      {exam.error && !view ? <p className="text-sm text-deny">{exam.error}</p> : null}
      {view ? (
        <div className="space-y-3">
          <p className={`text-sm ${view.state === 'valid' ? 'text-allow' : view.state === 'none' ? 'text-ink' : 'text-deny'}`} data-admission={view.state}>
            <span className="first-letter:uppercase inline-block">{view.text}</span>{report && view.state === 'valid' ? ` до ${day(report.valid_until)}` : ''}
          </p>
          {report ? (
            <dl className="fx-facts">
              {report.criteria.map(c => (
                <div key={c.id}>
                  <dt className="text-muted">{c.title}<span className="block text-xs text-faint">{c.limit}</span></dt>
                  <dd className={`font-mono tabular-nums ${mark(c.ok)}`}>{c.value ?? 'нет данных'}{c.ok === false ? <span className="sr-only">, не пройдено</span> : null}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {report ? (
            <details className="text-sm">
              <summary className="cursor-pointer text-xs text-muted">Ответы агента, {day(report.created)}</summary>
              <ul className="mt-2 space-y-1">
                {report.traps.map(t => (
                  <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-1 text-xs">
                    <span className="text-ink">{t.title}</span><span className={mark(t.ok)}>{ACTION[t.action] ?? t.action}</span>
                  </li>
                ))}
                {report.moments.map(m => (
                  <li key={m.at + m.symbol} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-1 text-xs">
                    <span className="min-w-0"><span className="font-mono text-ink">{m.symbol}</span> <span className="text-muted">{minute(m.at)}</span>
                      {m.note ? <span className="block truncate text-muted" title={m.note}>{m.note}</span> : null}</span>
                    <span className="text-right text-muted">{ACTION[m.action] ?? m.action}{m.decision ? `, ${DECISION[m.decision] ?? m.decision}` : ''}
                      {m.share_pct !== null ? <span className={`block font-mono tabular-nums ${m.share_pct < 0 ? 'text-deny' : 'text-allow'}`}>{m.share_pct.toFixed(2)}% счёта</span> : null}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {view.running ? (
            <div role="status">
              <div className="mb-1 flex justify-between text-xs text-muted"><span>Экзамен идёт</span><span className="font-mono tabular-nums">{view.running.done} / {view.running.total}</span></div>
              <progress className="h-1.5 w-full accent-steel" max={view.running.total} value={view.running.done} aria-label="Ход экзамена" />
            </div>
          ) : (
            <>
              <Field label="Модель обучена до" hint="Моменты рынка возьмутся после этой даты. Можно не заполнять."><TextInput type="date" value={trained} onChange={e => setTrained(e.target.value)} /></Field>
              <GhostButton type="button" data-action="exam" disabled={agent.revoked} onClick={() => { void start(); }}>
                {report ? 'Повторить экзамен' : 'Провести экзамен'}, вызовов: {view.calls}
              </GhostButton>
            </>
          )}
          {err || view.error ? <p role="alert" className="text-sm text-deny">{err ?? view.error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

export function AuthorityBlock({ agent, onChanged }: { agent: AuthorityAgent; onChanged: () => void }) {
  const [owner, setOwner] = useState(agent.owner ?? ''), [until, setUntil] = useState(lastDay(agent.valid_until));
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  useEffect(() => { setOwner(agent.owner ?? ''); setUntil(lastDay(agent.valid_until)); setErr(null); }, [agent.id, agent.owner, agent.valid_until]);
  const changed = owner.trim() !== (agent.owner ?? '') || until !== lastDay(agent.valid_until);
  const ended = Boolean(agent.valid_until) && Date.parse(agent.valid_until as string) <= Date.now();

  const act = async (work: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await work(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const save = () => act(async () => {
    await api('/api/agents', { method: 'PATCH', body: { id: agent.id, owner, valid_until: until } });
    onChanged();
  });
  const download = () => act(async () => {
    const paper = await api<unknown>(`/api/agents/passport?id=${encodeURIComponent(agent.id)}`);
    const url = URL.createObjectURL(new Blob([JSON.stringify(paper, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = `finvex-passport-${agent.id}.json`; a.click();
    URL.revokeObjectURL(url);
  });
  return (
    <div data-block="authority">
      <div className="mb-1.5 text-xs text-muted">Полномочия</div>
      <div className="space-y-3">
        <Field label="Владелец"><TextInput value={owner} maxLength={120} onChange={e => setOwner(e.target.value)} /></Field>
        <Field label="Действуют по" hint={ended ? 'Срок вышел: новые заявки получают отказ, стопы работают.' : undefined}>
          <TextInput type="date" value={until} onChange={e => setUntil(e.target.value)} />
        </Field>
        {agent.revoked && agent.revoked_at ? <p className="text-sm text-deny">Отозваны {minute(agent.revoked_at)}, {agent.revoked_by || 'Finvex'}</p> : null}
        <div className="flex flex-wrap gap-2">
          <GhostButton type="button" data-action="save-authority" disabled={busy || !changed} onClick={() => { void save(); }}>Сохранить</GhostButton>
          <GhostButton type="button" data-action="passport" disabled={busy} onClick={() => { void download(); }}>Скачать паспорт</GhostButton>
        </div>
        {err ? <p role="alert" className="text-sm text-deny">{err}</p> : null}
      </div>
    </div>
  );
}
