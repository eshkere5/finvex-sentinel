import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api, useApi } from '../lib/api';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useInspectorDrawer } from '../store/useInspectorStore';
import { MONO, type AgentRow, type RulesResp, type Verdict } from '../components/inspector';
import { ActivitySparkline, VerdictPie, type SparkBucket } from '../components/charts/MicroCharts';
import type { Approval, StateResp } from '../types/gateway';

import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../components/ui/Table';
import { DecisionBadge, DecisionIcon } from '../components/ui/DecisionMark';

interface AgentListItem extends AgentRow {
  context_profile?: string;
  daily_quota?: number;
  call_quota?: number;
  calls_today?: number;
  call_quota_left?: number;
  last_seen?: string;
  breaker?: { state: 'closed' | 'open' | 'half_open'; failures: number; retry_in_s: number };
}

interface MonitorAgent {
  agent_id: string;
  allow: number;
  revise: number;
  deny: number;
  total: number;
  held_pct: number;
  last_ts?: string | null;
}

interface MonitorResp {
  agents: MonitorAgent[];
  total?: number;
}

interface Pending {
  title: string;
  body: string;
  change: string;
  confirmLabel: string;
  danger: boolean;
  payload: Record<string, unknown>;
}

const MODE = { shadow: 'Проверка', enforce: 'Передача брокеру' } as const;
const SPARK_N = 8;
const VERDICT_LIMIT = 200;

const clock = (ms: number): string => new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const shortDate = (iso?: string | null): string =>
  iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
const verdictDate = (iso: string): string =>
  new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Режим агента словом и глифом. Это режим работы, а не состояние соединения. */
function StateLabel({ a }: { a: AgentRow }) {
  if (a.revoked) return <span style={{ color: 'var(--verdict-deny-text)' }}>■ Остановлен</span>;
  if (a.mode === 'enforce') return <span style={{ color: 'var(--verdict-revise-text)' }}>▶ {MODE.enforce}</span>;
  return <span className="text-muted">○ {MODE.shadow}</span>;
}

const BALANCE_COLORS = ['#6889C4', '#5FB491', '#D9A441', '#D5655F', '#A9BDDC', '#95A4BE'];

const AgentBalanceChart = lazy(() => import('../components/charts/echarts/AgentBalanceEChart'));

function AgentBalanceSection({ items, loading, error, demo, onRetry }: {
  items: Verdict[];
  loading: boolean;
  error: string | null;
  demo: boolean;
  onRetry: () => void;
}) {
  const series = useMemo(() => {
    const by = new Map<string, { name: string; points: { t: number; v: number }[] }>();
    for (const v of [...items].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))) {
      const t = Date.parse(v.ts);
      if (!Number.isFinite(t)) continue;
      const cur = by.get(v.agent_id) ?? { name: v.agent_name, points: [] };
      const prev = cur.points.length ? cur.points[cur.points.length - 1].v : 0;
      cur.points.push({ t, v: prev + (v.decision === 'allow' ? 1 : -1) });
      by.set(v.agent_id, cur);
    }
    return [...by.entries()]
      .map(([id, s], i) => ({ id, ...s, color: BALANCE_COLORS[i % BALANCE_COLORS.length] }))
      .sort((a, b) => (b.points[b.points.length - 1]?.v ?? 0) - (a.points[a.points.length - 1]?.v ?? 0));
  }, [items]);

  const windowLabel = useMemo(() => {
    const times = series.flatMap(s => s.points.map(p => p.t));
    if (!times.length) return '—';
    const fmt = (ms: number) => new Date(ms).toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    return `${fmt(Math.min(...times))}–${fmt(Math.max(...times))}`;
  }, [series]);

  return (
    <section aria-labelledby="bal-agents-h">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="bal-agents-h" className="text-[15px] font-semibold text-ink">Баланс агентов во времени</h2>
        <span className="text-xs text-faint">допуск − правки/отказы</span>
      </div>
      <Suspense fallback={(
        <div aria-busy="true">
          <div className="mb-2 h-4 w-72 rounded-sm bg-raised motion-safe:animate-pulse" />
          <div style={{ height: 260 }} className="rounded-md border border-dashed border-line bg-card motion-safe:animate-pulse" />
        </div>
      )}>
        <AgentBalanceChart series={series} windowLabel={windowLabel} demo={demo} loading={loading}
          error={error} onRetry={onRetry} height={260} />
      </Suspense>
    </section>
  );
}

function QuotaBlocks({ used, quota }: { used: number; quota: number }) {
  const total = 12;
  const filled = quota > 0 ? Math.min(total, Math.round((used / quota) * total)) : 0;
  return (
    <div role="img" aria-label={`Использовано ${used} из ${quota} вызовов`} className="flex gap-1" title={`${used} / ${quota}`}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={`h-1.5 flex-1 ${i < filled ? 'bg-steel' : 'bg-raised'}`} />
      ))}
    </div>
  );
}

function VerdictPulse({ items }: { items: Verdict[] }) {
  const last = [...items].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)).slice(-12);
  if (!last.length) return <p className="text-xs text-faint">Вердиктов пока нет.</p>;
  return (
    <div className="flex items-center gap-1.5" role="img" aria-label={`Последние вердикты: ${last.map(v => v.decision).join(', ')}`}>
      {last.map(v => (
        <span key={v.id} className="inline-flex h-4 w-3 items-center justify-center" style={{ color: v.decision === 'allow' ? 'var(--verdict-allow)' : v.decision === 'revise' ? 'var(--verdict-revise)' : 'var(--verdict-deny)' }} title={`${new Date(v.ts).toLocaleString('ru-RU')} · ${v.decision}`}>
          <DecisionIcon d={v.decision} size={10} />
        </span>
      ))}
    </div>
  );
}

function nextAgentIndex(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return Math.min(index + 1, count - 1);
  if (key === 'ArrowUp') return Math.max(index - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export default function AgentsPage() {
  const agents = useApi<{ items: AgentListItem[] }>('/api/agents', 5000);
  const monitor = useApi<MonitorResp>('/api/monitor', 8000);
  const verdicts = useApi<{ items: Verdict[] }>(`/api/verdicts?limit=${VERDICT_LIMIT}`, 10_000);
  const rules = useApi<RulesResp>('/api/rules', 30_000);
  const state = useApi<StateResp>('/api/state');
  const approvals = useApi<{ items: Approval[] }>('/api/approvals?status=approved', 10_000);
  const { openAgent, openVerdict } = useInspectorDrawer();

  const [sel, setSel] = useState<string | null>(null);
  const [monitorAt, setMonitorAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const agentRefs = useRef(new Map<string, HTMLElement>());

  const items = useMemo(() => agents.data?.items ?? [], [agents.data]);
  const stats = useMemo(() => monitor.data?.agents ?? [], [monitor.data]);
  const selId = sel && items.some(a => a.id === sel) ? sel : (items[0]?.id ?? null);
  const selected = items.find(a => a.id === selId) ?? null;
  const narrow = useMediaQuery('(max-width: 480px)');
  const monitorReady = Boolean(monitor.data);
  const monitorFailed = Boolean(monitor.error && !monitor.data);
  const st = stats.find(x => x.agent_id === selId) ?? null;
  const missingStats = useMemo(
    () => (monitorReady ? items.filter(a => !stats.some(x => x.agent_id === a.id)) : []),
    [items, stats, monitorReady],
  );
  const ruleTitles = useMemo(() => new Map((rules.data?.meta ?? []).map(r => [r.id, r.title])), [rules.data]);
  const reasonOf = useCallback((v: Verdict): string => {
    const code = (v.codes ?? []).find(c => ruleTitles.has(c)) ?? v.codes?.[0];
    if (code) return ruleTitles.get(code) ?? code;
    return v.reasons[0] ?? '';
  }, [ruleTitles]);

  useEffect(() => {
    if (monitor.data) setMonitorAt(Date.now());
  }, [monitor.data]);

  const cancelPending = useCallback(() => {
    setPending(null);
    setErr(null);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  useEffect(() => {
    setPending(null);
    setErr(null);
  }, [selId]);

  useEffect(() => {
    if (pending) cancelRef.current?.focus();
  }, [pending]);

  useEffect(() => {
    if (err) errorRef.current?.focus();
  }, [err]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelPending();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, cancelPending]);

  const ask = (trigger: HTMLElement, p: Pending) => {
    triggerRef.current = trigger;
    setErr(null);
    setPending(p);
  };

  const agentVerdicts = useMemo(
    () => (verdicts.data?.items ?? []).filter(v => v.agent_id === selId),
    [verdicts.data, selId],
  );

  const spark = useMemo(() => {
    if (!selId || !verdicts.data) return null;
    const mine = agentVerdicts
      .map(v => ({ id: v.agent_id, t: Date.parse(v.ts), d: v.decision }))
      .filter(x => Number.isFinite(x.t));
    if (mine.length < 2) return { kind: 'few' as const, n: mine.length };
    const t0 = Math.min(...mine.map(x => x.t));
    const t1 = Math.max(t0 + 60_000, ...mine.map(x => x.t));
    const buckets: SparkBucket[] = Array.from({ length: SPARK_N }, (_, i) => ({
      label: clock(t0 + (i / SPARK_N) * (t1 - t0)).slice(0, 5),
      allow: 0,
      revise: 0,
      deny: 0,
    }));
    for (const x of mine) {
      const i = Math.min(SPARK_N - 1, Math.floor(((x.t - t0) / (t1 - t0)) * SPARK_N));
      buckets[i][x.d === 'needs_approval' ? 'revise' : x.d] += 1;
    }
    return { kind: 'ok' as const, buckets, n: mine.length };
  }, [verdicts.data, selId, agentVerdicts]);

  const recent = useMemo(
    () => [...agentVerdicts].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).slice(0, 4),
    [agentVerdicts],
  );

  const focusAgent = (idx: number) => {
    const target = items[idx];
    if (!target) return;
    setSel(target.id);
    agentRefs.current.get(target.id)?.focus();
  };

  const handleAgentKey = (e: KeyboardEvent<HTMLElement>, idx: number, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSel(id);
      return;
    }
    const next = nextAgentIndex(e.key, idx, items.length);
    if (next !== null) {
      e.preventDefault();
      focusAgent(next);
    }
  };

  const run = async (body: Record<string, unknown>) => {
    if (!selId) return;
    setBusy(true);
    setErr(null);
    try {
      await api('/api/agents', { method: 'PATCH', body: { id: selId, ...body } });
      agents.reload();
      setPending(null);
      requestAnimationFrame(() => triggerRef.current?.focus());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const askMode = (trigger: HTMLElement, mode: 'shadow' | 'enforce') => {
    if (!selected || selected.revoked || selected.mode === mode) return;
    const current = MODE[selected.mode];
    const next = MODE[mode];
    ask(trigger, {
      title: mode === 'enforce' ? 'Включить передачу брокеру?' : 'Вернуть режим проверки?',
      body: mode === 'enforce'
        ? `Одобренные заявки агента «${selected.name}» будут уходить на исполнение брокеру.`
        : `Агент «${selected.name}» перестанет передавать заявки брокеру; решения продолжат фиксироваться в журнале.`,
      change: `Режим: ${current} → ${next}`,
      confirmLabel: mode === 'enforce' ? 'Включить передачу' : 'Вернуть проверку',
      danger: mode === 'enforce',
      payload: { mode, revoked: false },
    });
  };

  const askRevoke = (trigger: HTMLElement, emergency: boolean) => {
    if (!selected) return;
    ask(trigger, {
      title: emergency ? 'Экстренная остановка' : 'Поставить агента на паузу?',
      body: emergency
        ? `Агент «${selected.name}» будет остановлен немедленно: ключ отзывается, новые заявки не принимаются, ожидающие согласования отменяются.`
        : `Новые заявки агента «${selected.name}» перестанут приниматься до возобновления. Ожидающие согласования останутся в очереди.`,
      change: `Доступ: активен → отозван${emergency ? ' (остановка)' : ' (пауза)'}`,
      confirmLabel: emergency ? 'Остановить агента' : 'Поставить на паузу',
      danger: emergency,
      payload: { revoked: true, emergency },
    });
  };

  return (
    <>
      <AgentBalanceSection items={verdicts.data?.items ?? []} loading={verdicts.loading && !verdicts.data}
        error={verdicts.error} demo={state.data?.demo ?? false} onRetry={() => verdicts.reload()} />
      <div className="mt-8 grid grid-cols-1 gap-8 min-[1360px]:grid-cols-[minmax(0,1fr)_370px]">
      <div className="min-w-0 space-y-8">
        <section aria-labelledby="ag-h">
          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="ag-h" className="text-[15px] font-semibold text-ink">Агенты: состав и сравнение</h2>
            <span className={`text-xs text-muted ${MONO}`}>{items.length}</span>
          </div>
          <p className="mb-2 text-xs text-faint">
            Монитор: {monitor.data ? `${monitor.data.total ?? '—'} вердиктов` : '—'}{monitorAt ? ` · ${clock(monitorAt)}` : ''}
          </p>

          {agents.error && !agents.data ? (
            <ErrorState compact title="Не удалось загрузить агентов" description={agents.error} />
          ) : agents.loading && !agents.data ? (
            <LoadingState compact title="Загрузка агентов…" />
          ) : !items.length ? (
            <EmptyState compact icon="agents" title="Подключённых агентов нет" description="Реестр пуст: это не ноль вердиктов, а отсутствие агентов." />
          ) : narrow ? (
            <ul className="space-y-2" aria-label="Агенты: состав и сравнение. Стрелки вверх и вниз перемещают фокус, Enter или пробел выбирают агента.">
              {items.map((a, idx) => {
                const rowStats = stats.find(x => x.agent_id === a.id);
                const selectedRow = a.id === selId;
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      ref={el => {
                        if (el) agentRefs.current.set(a.id, el);
                        else agentRefs.current.delete(a.id);
                      }}
                      tabIndex={selectedRow ? 0 : -1}
                      aria-current={selectedRow ? 'true' : undefined}
                      data-agent-id={a.id}
                      data-agent-mode={a.mode}
                      onClick={() => setSel(a.id)}
                      onFocus={() => setSel(a.id)}
                      onKeyDown={e => handleAgentKey(e, idx, a.id)}
                      className={`w-full rounded-md border p-3 text-left transition-colors duration-hover ease-out ${selectedRow ? 'border-steel bg-steel-soft' : 'border-line bg-card hover:border-line-strong'}`}
                    >
                      <span className="flex items-start justify-between gap-3">
                        <span className="min-w-0 truncate text-sm font-medium text-ink">{a.name}</span>
                        <span className="shrink-0 text-xs"><StateLabel a={a} /></span>
                      </span>
                      <span className="mt-2 flex items-baseline justify-between gap-3 text-xs">
                        <span className="text-muted">В журнале <span className={`text-ink ${MONO}`}>{a.verdicts}</span></span>
                        <span className={`text-right ${rowStats ? 'text-muted' : 'text-faint'}`}>
                          {monitorReady && rowStats ? (rowStats.total ? <>Не прошли <span className={MONO}>{rowStats.held_pct.toFixed(1)}%</span></> : '0 вердиктов') : 'Нет статистики'}
                        </span>
                      </span>
                      <span className="mt-1 block text-xs text-faint">{rowStats?.last_ts ? <>Последнее <span className={MONO}>{shortDate(rowStats.last_ts)}</span></> : 'Последнее —'}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Table
              maxHeight={520}
              minWidth={700}
              className="table-fixed"
              ariaLabel="Агенты: состав и сравнение. Стрелки вверх и вниз перемещают фокус, Enter или пробел выбирают агента."
            >
              <colgroup>
                <col className="w-[24%]" />
                <col className="w-[21%]" />
                <col className="w-[82px]" />
                <col />
                <col className="w-[82px]" />
                <col className="w-[116px]" />
              </colgroup>
              <TableHead>
                <tr>
                  <TableHeaderCell className="pl-2">Агент</TableHeaderCell>
                  <TableHeaderCell>Режим</TableHeaderCell>
                  <TableHeaderCell className="text-right">В журнале</TableHeaderCell>
                  <TableHeaderCell>Распределение</TableHeaderCell>
                  <TableHeaderCell className="text-right" title="Доля вердиктов, не равных «разрешено»">Не прошли</TableHeaderCell>
                  <TableHeaderCell className="pr-2">Последнее</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {items.map((a, idx) => {
                  const rowStats = stats.find(x => x.agent_id === a.id);
                  const selectedRow = a.id === selId;
                  const statsMissing = monitorReady && !rowStats;
                  return (
                    <TableRow
                      key={a.id}
                      ref={el => {
                        if (el) agentRefs.current.set(a.id, el);
                        else agentRefs.current.delete(a.id);
                      }}
                      selected={selectedRow}
                      tabIndex={selectedRow ? 0 : -1}
                      aria-current={selectedRow ? 'true' : undefined}
                      data-agent-id={a.id}
                      data-agent-mode={a.mode}
                      onClick={() => setSel(a.id)}
                      onFocus={() => setSel(a.id)}
                      onKeyDown={e => handleAgentKey(e, idx, a.id)}
                      className="cursor-pointer"
                    >
                      <TableCell className="py-2 pl-2 font-medium text-ink">{a.name}</TableCell>
                      <TableCell className="py-2"><StateLabel a={a} /></TableCell>
                      <TableCell className={`py-2 text-right text-muted ${MONO}`}>{a.verdicts}</TableCell>
                      <TableCell className="py-2">
                        {!monitorReady ? (
                          <span className="text-faint">{monitorFailed ? 'монитор недоступен' : '—'}</span>
                        ) : !rowStats ? (
                          <span className="text-faint" title="Монитор не прислал строку по агенту; это не 0 вердиктов">нет статистики</span>
                        ) : rowStats.total === 0 ? (
                          <span className="text-muted">0 вердиктов</span>
                        ) : (
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="flex h-2.5 min-w-[60px] max-w-[180px] flex-1 overflow-hidden bg-raised" aria-hidden>
                              <i style={{ width: `${(rowStats.allow / rowStats.total) * 100}%`, background: 'var(--verdict-allow)' }} />
                              <i style={{ width: `${(rowStats.revise / rowStats.total) * 100}%`, background: 'var(--verdict-revise)' }} />
                              <i style={{ width: `${(rowStats.deny / rowStats.total) * 100}%`, background: 'var(--verdict-deny)' }} />
                            </span>
                            <span className={`text-xs text-muted ${MONO}`}>{rowStats.total}</span>
                          </span>
                        )}
                      </TableCell>
                      <TableCell className={`py-2 text-right ${MONO} ${rowStats ? 'text-muted' : 'text-faint'}`}>
                        {monitorReady && rowStats ? (rowStats.total ? `${rowStats.held_pct.toFixed(1)}%` : '0%') : '—'}
                      </TableCell>
                      <TableCell className={`py-2 pr-2 text-xs text-muted ${MONO}`}>{rowStats?.last_ts ? shortDate(rowStats.last_ts) : '—'}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}

          {monitorFailed ? <p role="alert" className="mt-2 text-xs text-deny">▲ Монитор недоступен: {monitor.error}</p> : null}
          {missingStats.length ? (
            <p className="mt-2 text-xs text-revise">
              Без статистики монитора: {missingStats.map(a => a.name).join(', ')}. Это не 0 вердиктов.
            </p>
          ) : null}
        </section>

        <section aria-labelledby="tel-h" >
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 id="tel-h" className="truncate text-[15px] font-semibold text-ink">{selected ? selected.name : 'Агент не выбран'}</h2>
            {selected ? (
              <button type="button" onClick={() => openAgent(selected.id)} className="shrink-0 text-xs text-ink underline decoration-line-strong underline-offset-2">
                Подробная карточка
              </button>
            ) : null}
          </div>

          {!selected ? (
            <p className="text-sm text-muted">Выберите агента в таблице слева.</p>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <StateLabel a={selected} />
                <span className="text-xs text-faint">{selected.context_profile ?? selected.kind}</span>
                {monitorReady && st?.last_ts ? <span className={`text-xs text-muted ${MONO}`}>последнее решение {shortDate(st.last_ts)}</span> : null}
                {selected.call_quota != null ? (
                  <span className={`text-xs text-muted ${MONO}`} title="Фактические вызовы агента за сутки и лимит">вызовы {selected.calls_today ?? 0}/{selected.call_quota}</span>
                ) : null}
                {selected.breaker && selected.breaker.state !== 'closed' ? (
                  <span className="text-xs text-deny" title={`Предохранитель: ${selected.breaker.state}; failures ${selected.breaker.failures}`}>
                    ▲ предохранитель {selected.breaker.state === 'open' ? `ещё ${selected.breaker.retry_in_s} с` : 'полуоткрыт'}
                  </span>
                ) : null}
              </div>

              <div className="space-y-5">
                <div>
                  <h3 className="mb-2 text-xs text-muted">Распределение вердиктов</h3>
                  {monitorFailed && !st ? (
                    <ErrorState compact title="Монитор недоступен" description={monitor.error ?? undefined} />
                  ) : !monitorReady ? (
                    <LoadingState compact title="Загрузка статистики…" />
                  ) : !st ? (
                    <EmptyState
                      compact
                      icon="info"
                      title="Нет статистики монитора"
                      description="Монитор не прислал строку по этому агенту. Это не 0 вердиктов: распределение неизвестно."
                    />
                  ) : (
                    <div className="rounded-lg border border-line bg-card p-3">
                      <div className="grid gap-4 md:grid-cols-[minmax(0,320px)_minmax(0,1fr)] md:items-center">
                        <VerdictPie allow={st.allow} revise={st.revise} deny={st.deny} />
                        <div className="space-y-3">
                          <div>
                            <div className="mb-1 flex justify-between text-[11px] text-muted">
                              <span>Квота API</span>
                              <span className={MONO}>{selected.calls_today ?? 0} / {selected.call_quota ?? 500}</span>
                            </div>
                            <QuotaBlocks used={selected.calls_today ?? 0} quota={selected.call_quota ?? 500} />
                          </div>
                          <div>
                            <div className="mb-1 flex justify-between text-[11px] text-muted">
                              <span>Пульс вердиктов</span>
                              <span className="text-faint">последние</span>
                            </div>
                            <VerdictPulse items={agentVerdicts} />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

              </div>

              <div>
                <h3 className="mb-1 text-xs text-muted">Последние решения</h3>
                {verdicts.error && !verdicts.data ? (
                  <p className="text-xs text-deny">Не удалось загрузить решения.</p>
                ) : !verdicts.data ? (
                  <p className="text-xs text-muted">Загрузка решений…</p>
                ) : !recent.length ? (
                  <p className="text-xs text-muted">В выборке нет решений этого агента.</p>
                ) : (
                  <ul className="border-y border-line">
                    {recent.map(v => (
                      <li key={v.id}>
                        <button
                          type="button"
                          onClick={() => openVerdict(v.id)}
                          className="fx-row grid w-full grid-cols-[118px_minmax(0,1fr)_auto] items-center gap-2 px-1.5 py-1.5 text-left text-xs first:border-t-0"
                        >
                          <span className={`row-span-2 text-faint ${MONO}`}>{verdictDate(v.ts)}</span>
                          <span className="truncate text-muted">
                            <span className="text-muted">{v.intent.side === 'buy' ? 'покупка' : 'продажа'}</span> <span className={MONO}>{v.intent.symbol} × {v.intent.quantity}</span>
                          </span>
                          <DecisionBadge d={v.decision} />
                          {reasonOf(v) ? <span className="col-span-2 col-start-2 min-w-0 truncate text-xs text-muted" title={reasonOf(v)}>{reasonOf(v)}</span> : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </section>

      </div>

      <aside className="flex flex-col gap-8 min-[1360px]:block min-[1360px]:space-y-8 min-[1360px]:border-l min-[1360px]:border-line min-[1360px]:pl-8">
        <section aria-labelledby="ctl-h" className="border-t border-line pt-6 min-[1360px]:border-t-0 min-[1360px]:pt-0">
          <h2 id="ctl-h" className="mb-3 text-[15px] font-semibold text-ink">Управление{selected ? ` · ${selected.name}` : ''}</h2>
          {!selected ? (
            <p className="text-sm text-muted">Агент не выбран.</p>
          ) : (
            <div className="space-y-5">
              <div>
                <div className="mb-1.5 text-xs text-muted">Режим работы</div>
                <div className="fx-seg w-full" role="group" aria-label="Режим агента">
                  <button
                    type="button"
                    data-mode-target="shadow"
                    className="flex-1"
                    disabled={busy || selected.revoked}
                    aria-pressed={!selected.revoked && selected.mode === 'shadow'}
                    onClick={e => askMode(e.currentTarget, 'shadow')}
                  >
                    Проверка
                  </button>
                  <button
                    type="button"
                    data-mode-target="enforce"
                    data-danger="true"
                    className="flex-1"
                    disabled={busy || selected.revoked}
                    aria-pressed={!selected.revoked && selected.mode === 'enforce'}
                    onClick={e => askMode(e.currentTarget, 'enforce')}
                  >
                    <span aria-hidden className="mr-1">▲</span>Передача брокеру
                  </button>
                </div>
              </div>

              <div className="border-t border-line pt-4">
                <div className="mb-1.5 text-xs text-muted">Доступ агента</div>
                {selected.revoked ? (
                  <button
                    type="button"
                    data-action="resume"
                    disabled={busy}
                    className="min-h-[38px] w-full rounded-sm border border-steel bg-steel px-4 text-sm font-semibold text-canvas hover:bg-steel-300 disabled:opacity-50"
                    onClick={e => {
                      const deferred = (approvals.data?.items ?? []).filter(
                        a => a.agent_id === selected.id && (a.execution_note ?? '').includes('приостановлен'),
                      ).length;
                      ask(e.currentTarget, {
                        title: 'Возобновить агента?',
                        body: `Агент «${selected.name}» снова начнёт принимать заявки${selected.mode === 'enforce' ? '; одобренные заявки пойдут брокеру' : ''}.`
                          + (deferred ? ` Отложенных заявок к исполнению: ${deferred}.` : ' Отложенных заявок нет.'),
                        change: 'Доступ: отозван → активен',
                        confirmLabel: deferred ? `Возобновить и исполнить ${deferred}` : 'Возобновить',
                        danger: selected.mode === 'enforce',
                        payload: { mode: selected.mode, revoked: false, emergency: false },
                      });
                    }}
                  >
                    Возобновить работу агента
                  </button>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button type="button" data-action="pause" disabled={busy} className="fx-btn min-h-[38px]" onClick={e => askRevoke(e.currentTarget, false)}>
                      Пауза
                    </button>
                    <button
                      type="button"
                      data-action="stop"
                      disabled={busy}
                      className="min-h-[38px] rounded-sm border border-deny bg-deny/10 px-3 text-sm font-semibold text-deny hover:bg-deny/20 disabled:opacity-50"
                      onClick={e => askRevoke(e.currentTarget, true)}
                    >
                      Экстренная остановка
                    </button>
                  </div>
                )}
              </div>

              <div className="border-t border-line pt-4">
                <div className="mb-1.5 text-xs text-muted">Телеметрия запусков</div>
                <dl className="border-y border-line text-[13px]">
                  <div className="flex justify-between border-b border-line py-1.5"><dt className="text-muted">Вызовов сегодня</dt><dd className={`text-ink ${MONO}`}>{selected.calls_today ?? '—'} / {selected.call_quota ?? '—'}</dd></div>
                  <div className="flex justify-between border-b border-line py-1.5"><dt className="text-muted">Осталось</dt><dd className={`text-ink ${MONO}`}>{selected.call_quota_left ?? '—'}</dd></div>
                  <div className="flex justify-between py-1.5"><dt className="text-muted">Предохранитель</dt><dd className={selected.breaker?.state === 'open' ? 'text-deny' : 'text-ink'}>{selected.breaker?.state ?? 'closed'}{selected.breaker?.state === 'open' ? ` · ${selected.breaker.retry_in_s} с` : ''}</dd></div>
                </dl>
              </div>

              {pending ? (
                <div role="alertdialog" aria-labelledby="pend-t" aria-describedby="pend-b pend-c" data-confirm="pending" className={`border p-3 ${pending.danger ? 'border-deny' : 'border-control'} bg-card`}>
                  <div id="pend-t" className="text-sm font-semibold text-ink">{pending.title}</div>
                  <p id="pend-b" className="mt-1 text-[13px] text-ink">{pending.body}</p>
                  <p id="pend-c" className="mt-1 text-xs text-muted"><span className="text-faint">Изменение</span> {pending.change}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button ref={cancelRef} type="button" data-confirm-action="cancel" className="fx-btn" onClick={cancelPending} disabled={busy}>
                      Отмена
                    </button>
                    <button
                      type="button"
                      data-confirm-action="confirm"
                      disabled={busy}
                      onClick={() => void run(pending.payload)}
                      className={`min-h-[30px] rounded-sm border px-3 text-[13px] font-semibold disabled:opacity-50 ${pending.danger ? 'border-deny bg-deny text-canvas' : 'border-steel bg-steel text-canvas'}`}
                    >
                      {busy ? 'Выполняю…' : pending.confirmLabel}
                    </button>
                  </div>
                </div>
              ) : null}

              {err ? <p ref={errorRef} tabIndex={-1} role="alert" className="text-sm text-deny outline-none">✕ Не удалось применить: {err}</p> : null}
            </div>
          )}
        </section>

        {selected ? (
          <section aria-labelledby="hist-h" className="rounded-lg border border-line bg-card p-3">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2 id="hist-h" className="text-xs text-muted">История вердиктов</h2>
              {spark?.kind === 'ok' ? <span className="text-[11px] text-faint">{spark.n} решений</span> : null}
            </div>
            {verdicts.error && !verdicts.data ? (
              <ErrorState compact title="Вердикты не загружены" description={verdicts.error} />
            ) : !spark ? (
              <LoadingState compact title="Загрузка истории…" />
            ) : spark.kind === 'few' ? (
              <EmptyState
                compact
                icon="analytics"
                title="Данных для гистограммы мало"
                description={`В загруженной выборке ${spark.n === 0 ? 'нет вердиктов' : 'один вердикт'} этого агента.`}
              />
            ) : (
              <ActivitySparkline buckets={spark.buckets} />
            )}
          </section>
        ) : null}
      </aside>
      </div>
    </>
  );
}
