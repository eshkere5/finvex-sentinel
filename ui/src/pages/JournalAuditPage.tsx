import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { getToken, useApi } from '../lib/api';
import { copyText } from '../components/lab/ResultPanel';
import {
  cacheVerdicts,
  fmt,
  MONO,
  type AgentRow,
  type Verdict,
} from '../components/inspector';
import { type TimelineBucket } from '../components/charts/MicroCharts';
import type { StateResp } from '../types/gateway';

const VerdictTimelineChart = lazy(() => import('../components/charts/echarts/VerdictTimelineEChart'));
const VerdictBalanceChart = lazy(() => import('../components/charts/echarts/BalanceEChart'));
import { ErrorState, LoadingState } from '../components/ui/StateBlock';
import { CheckIcon, DecisionBadge } from '../components/ui/DecisionMark';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../components/ui/Table';
import { THEME } from '../lib/theme';
import { useInspectorDrawer, useInspectorStore } from '../store/useInspectorStore';
import {
  JOURNAL_SCALES,
  JOURNAL_TZ_LABEL,
  clockText,
  formatWindow,
  isRowActivationKey,
  latestDataMs,
  nextRowIndex,
  timelineWindow,
  verdictDateTime,
  type JournalScale,
} from './journalUtils';

interface LedgerBlock {
  seq: number;
  kind: string;
  decision?: 'allow' | 'revise' | 'deny' | null;
  bad: boolean;
}

interface LedgerEntry {
  seq: number;
  ts?: string;
  kind: string;
  agent?: string;
  decision?: string;
  symbol?: string;
  side?: string;
  hash: string;
}

interface LedgerAuditResp {
  chain: { ok: boolean; broken_at?: number; head?: string; checked?: number };
  count: number;
  head: string;
  purges: number;
  first_ts: string | null;
  last_ts: string | null;
  entries: LedgerEntry[];
  blocks: LedgerBlock[];
}

type DecisionFilter = 'all' | 'allow' | 'revise' | 'deny' | 'needs_approval';

const SCALES = JOURNAL_SCALES;
const VERDICT_LIMIT = 200;

const BLOCK_COLOR: Record<string, string> = {
  allow: THEME.allow,
  revise: THEME.revise,
  deny: THEME.deny,
  other: THEME.ink4,
};

const DAYS_OPTIONS = ['7', '30', '90', '365'] as const;

const shortHash = (value: string): string =>
  value.length > 22 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value;

export default function JournalAuditPage() {
  const verdicts = useApi<{ items: Verdict[] }>(`/api/verdicts?limit=${VERDICT_LIMIT}`, 5000);
  const ledger = useApi<LedgerAuditResp>('/api/ledger', 10_000);
  const agents = useApi<{ items: AgentRow[] }>('/api/agents', 15_000);
  const state = useApi<StateResp>('/api/state');

  const { openVerdict, openAgent } = useInspectorDrawer();
  const setNavIds = useInspectorStore(s => s.setNavIds);
  const selectedId = useInspectorStore(s => {
    const top = s.stack[0];
    return top?.type === 'verdict' ? top.id : null;
  });

  const [query, setQuery] = useState('');
  const [decision, setDecision] = useState<DecisionFilter>('all');
  const [agentId, setAgentId] = useState('');
  const [reasonFilter, setReasonFilter] = useState<string | null>(null);
  const [scale, setScale] = useState<JournalScale>('1h');
  const [bucketKey, setBucketKey] = useState<number | null>(null);
  const [complyDays, setComplyDays] = useState<string>('30');
  const [copiedHead, setCopiedHead] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());

  useEffect(() => {
    const mq = window.matchMedia('(max-height: 780px)');
    const sync = () => setCompact(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const items = useMemo(() => verdicts.data?.items ?? [], [verdicts.data]);
  const sc = SCALES[scale];

  // Время последнего ПОЛУЧЕННОГО ответа о цепочке.
  useEffect(() => {
    if (ledger.data) setCheckedAt(Date.now());
  }, [ledger.data]);

  // Если вернулось ровно «лимит» записей, более старые решения могли не попасть в выборку.
  const sampleFull = items.length >= VERDICT_LIMIT;
  const sampleFrom = useMemo(() => {
    const ts = items.map(v => Date.parse(v.ts)).filter(Number.isFinite);
    return ts.length ? Math.min(...ts) : null;
  }, [items]);

  const latestMs = useMemo(
    () => latestDataMs(items, ledger.data?.last_ts ?? null),
    [items, ledger.data?.last_ts],
  );
  const windowInfo = useMemo(() => timelineWindow(latestMs, scale), [latestMs, scale]);

  const topReasons = useMemo(() => {
    const counts = new Map<string, number>();
    for (const v of items) {
      if (v.decision === 'allow') continue;
      const badChecks = (v.checks ?? []).filter(c => c.status === 'fail' || c.status === 'warn');
      if (badChecks.length) {
        for (const c of badChecks) {
          const label = (c.name || c.rule_id || 'Правило').trim();
          counts.set(label, (counts.get(label) ?? 0) + 1);
        }
      } else if (v.reasons.length) {
        const label = v.reasons[0].slice(0, 48);
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [items]);

  const timelineBuckets: TimelineBucket[] = useMemo(() => {
    if (windowInfo.startKey === null || windowInfo.endKey === null) return [];
    const buckets = Array.from({ length: sc.n }, (_, i) => {
      const ms = (windowInfo.startKey! + i) * sc.size;
      const d = new Date(ms);
      const label = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      return { minKey: windowInfo.startKey! + i, label, allow: 0, revise: 0, deny: 0, needs: 0, ids: [] as string[] };
    });
    for (const v of items) {
      const t = Date.parse(v.ts);
      if (!Number.isFinite(t)) continue;
      const idx = Math.floor(t / sc.size) - windowInfo.startKey!;
      if (idx >= 0 && idx < sc.n) {
        const key = v.decision === 'needs_approval' ? 'needs' : v.decision;
        buckets[idx][key] += 1;
        buckets[idx].ids.push(v.id);
      }
    }
    return buckets.map(b => ({
      minKey: b.minKey,
      label: b.label,
      allow: b.allow,
      revise: b.revise,
      deny: b.deny,
      needs: b.needs,
      singleVerdictId: b.ids.length === 1 ? b.ids[0] : undefined,
    }));
  }, [items, sc, windowInfo]);

  const partial = sampleFull && sampleFrom !== null && windowInfo.start !== null && sampleFrom > windowInfo.start;

  const emptyText = !items.length
    ? 'В выборке нет вердиктов'
    : windowInfo.start === null || windowInfo.end === null
      ? 'Нет данных для окна'
      : `В окне ${formatWindow(windowInfo.start, windowInfo.end)} нет вердиктов`;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(v => {
      if (decision !== 'all' && v.decision !== decision) return false;
      if (agentId && v.agent_id !== agentId) return false;
      if (bucketKey !== null) {
        const t = Date.parse(v.ts);
        if (!Number.isFinite(t) || Math.floor(t / sc.size) !== bucketKey) return false;
      }
      if (reasonFilter) {
        const hasCheck = (v.checks ?? []).some(c => (c.status === 'fail' || c.status === 'warn') && (c.name || c.rule_id || 'Правило').trim() === reasonFilter);
        const hasReason = v.reasons.some(r => r.startsWith(reasonFilter));
        if (!hasCheck && !hasReason) return false;
      }
      if (q) {
        const hay = `${v.intent.symbol} ${v.ledger_hash ?? ''} ${v.agent_name} ${v.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, query, decision, agentId, reasonFilter, bucketKey, sc.size]);

  useEffect(() => {
    cacheVerdicts(items);
    setNavIds(filtered.map(v => v.id));
  }, [items, filtered, setNavIds]);

  useEffect(() => {
    if (selectedId && filtered.some(v => v.id === selectedId)) setActiveId(selectedId);
  }, [selectedId, filtered]);

  useEffect(() => {
    if (!filtered.length) {
      setActiveId(null);
      return;
    }
    if (!activeId || !filtered.some(v => v.id === activeId)) setActiveId(filtered[0].id);
  }, [filtered, activeId]);

  const handleCopyHead = () => {
    const head = ledger.data?.head;
    if (!head) return;
    void copyText(head).then(ok => {
      if (!ok) return;
      setCopiedHead(true);
      window.setTimeout(() => setCopiedHead(false), 1400);
    });
  };

  const handleBlockClick = (seq: number) => {
    const entry = ledger.data?.entries.find(e => e.seq === seq);
    if (entry?.hash) {
      const match = items.find(v => v.ledger_hash?.startsWith(entry.hash));
      if (match) {
        openVerdict(match.id);
        return;
      }
    }
    const idxFromEnd = (ledger.data?.count ?? 0) - seq;
    if (idxFromEnd >= 0 && idxFromEnd < items.length) openVerdict(items[idxFromEnd].id);
  };

  const focusRow = (idx: number) => {
    const target = filtered[idx];
    if (!target) return;
    setActiveId(target.id);
    rowRefs.current.get(target.id)?.focus();
  };

  const handleRowKey = (e: KeyboardEvent<HTMLTableRowElement>, idx: number, id: string) => {
    if (isRowActivationKey(e.key)) {
      e.preventDefault();
      setActiveId(id);
      openVerdict(id);
      return;
    }
    const next = nextRowIndex(e.key, idx, filtered.length);
    if (next !== null) {
      e.preventDefault();
      focusRow(next);
    }
  };

  const token = encodeURIComponent(getToken());
  const complyParams = `days=${encodeURIComponent(complyDays)}${agentId ? `&agent=${encodeURIComponent(agentId)}` : ''}&t=${token}`;
  const hasFilters = Boolean(query || decision !== 'all' || agentId || reasonFilter || bucketKey !== null);
  const chainOk = ledger.data?.chain.ok;
  const activeBucket = bucketKey !== null ? timelineBuckets.find(b => b.minKey === bucketKey) : undefined;
  const maxReason = Math.max(1, ...topReasons.map(r => r[1]));
  const head = ledger.data?.head;
  const blocks = ledger.data?.blocks ?? [];
  const firstSeq = blocks[0]?.seq;
  const lastSeq = blocks[blocks.length - 1]?.seq;
  const activeIndex = filtered.findIndex(v => v.id === activeId);
  const activeRow = activeIndex >= 0 ? activeIndex : 0;
  const visibleReasons = compact ? topReasons.slice(0, 4) : topReasons;

  const chainTitle = ledger.error && !ledger.data
    ? 'Цепочка недоступна'
    : !ledger.data
      ? 'Проверка цепочки…'
      : chainOk
        ? 'Цепочка цела'
        : `Целостность нарушена · блок № ${ledger.data.chain.broken_at ?? '?'}`;

  return (
    <div className={compact ? 'space-y-4' : 'space-y-6'}>
      <section aria-labelledby="chain-h" className="rounded-lg border border-line bg-card">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
          <h2 id="chain-h" className={`flex min-w-0 items-center gap-2 text-sm font-semibold ${chainOk === false || (ledger.error && !ledger.data) ? 'text-deny' : 'text-ink'}`}>
            {ledger.data ? <CheckIcon ok={chainOk !== false} size={15} /> : null}
            <span className="truncate">{chainTitle}</span>
          </h2>
          {ledger.data ? (
            <span className={`text-xs text-muted ${MONO}`}>
              {ledger.data.count} записей{checkedAt ? ` · проверено ${clockText(checkedAt)}` : ''}
            </span>
          ) : null}
          {ledger.error && ledger.data ? <span className="text-xs text-revise">▲ обновление не удалось: {ledger.error}</span> : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-3 py-2">
          {head ? (
            <>
              <span className="text-faint">HEAD</span>
              <code title={head} className={`break-all text-ink ${MONO}`}>{shortHash(head)}</code>
              <button
                type="button"
                onClick={handleCopyHead}
                className="inline-flex min-h-[24px] items-center rounded-sm border border-control px-2 text-xs text-muted hover:bg-raised hover:text-ink"
                aria-label={`Скопировать полный HEAD ${head}`}
              >
                {copiedHead ? 'Скопировано' : 'Копировать'}
              </button>
            </>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 md:ml-auto" aria-label="Проверка и экспорт">
            <button type="button" onClick={ledger.reload} disabled={ledger.loading} className="fx-btn">
              {ledger.loading ? 'Проверяю…' : 'Проверить заново'}
            </button>
            <div className="inline-flex items-center overflow-hidden rounded-sm border border-control">
              <label className="sr-only" htmlFor="comply-days">Период отчёта</label>
              <select id="comply-days" value={complyDays} onChange={e => setComplyDays(e.target.value)} className="min-h-[32px] bg-transparent px-2 text-[13px] text-muted outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel focus-visible:outline-offset-2">
                {DAYS_OPTIONS.map(d => (
                  <option key={d} value={d} className="bg-card">
                    {d} дн.
                  </option>
                ))}
              </select>
              <span className="border-l border-line px-2 text-[11px] text-faint" title={`Все даты и время в отчёте — ${JOURNAL_TZ_LABEL}`}>MSK</span>
              <a href={`/api/comply/export.csv?${complyParams}`} download={`finvex_comply_${complyDays}d.csv`} title={`Время в отчёте — ${JOURNAL_TZ_LABEL}; смещение +03:00`} className="flex min-h-[32px] items-center border-l border-line px-3 text-[13px] text-ink hover:bg-steel-soft">
                Отчёт CSV
              </a>
              <a href={`/api/comply/export.json?${complyParams}`} download={`finvex_comply_${complyDays}d.json`} title={`Время в отчёте — ${JOURNAL_TZ_LABEL}; смещение +03:00`} className="flex min-h-[32px] items-center border-l border-line px-3 text-[13px] text-ink hover:bg-steel-soft">
                JSON
              </a>
            </div>
          </div>
        </div>

        {blocks.length ? (
          <div className="border-t border-line px-3 py-2">
            <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-xs">
              <span className="text-faint">{blocks.length} блоков</span>
              <span className={`text-muted ${MONO}`}>#{firstSeq} → #{lastSeq}</span>
            </div>
            <div className="flex gap-0.5 overflow-x-auto pb-1" role="group" aria-label="Блоки хэш-цепочки">
              {blocks.map(b => {
                const col = b.bad ? THEME.deny : (BLOCK_COLOR[b.decision ?? 'other'] ?? BLOCK_COLOR.other);
                return (
                  <button
                    key={b.seq}
                    type="button"
                    onClick={() => handleBlockClick(b.seq)}
                    title={`Блок #${b.seq} · ${b.decision ?? b.kind}${b.bad ? ' · нарушен' : ''}`}
                    aria-label={`Блок ${b.seq}, ${b.decision ?? b.kind}${b.bad ? ', нарушен' : ''}`}
                    className="flex h-[24px] min-w-[18px] flex-1 items-center transition-[filter] hover:brightness-125 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-steel"
                  >
                    <span className="h-2.5 w-full border-b-2" style={{ backgroundColor: b.bad ? 'rgb(42 23 24)' : THEME.s2, borderBottomColor: col }} />
                  </button>
                );
              })}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-faint">
              <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full" style={{ background: THEME.allow }} />разрешено</span>
              <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full" style={{ background: THEME.revise }} />доработать</span>
              <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full" style={{ background: THEME.deny }} />отклонено</span>
            </div>
          </div>
        ) : null}
      </section>

      <section aria-labelledby="tl-h" className="min-h-[340px] md:min-h-[480px]">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
            <h2 id="tl-h" className="text-[15px] font-semibold text-ink">Решения во времени <span className="ml-1 text-[11px] font-normal text-faint">MSK (UTC+3)</span></h2>
            <div className="fx-seg" role="group" aria-label="Масштаб графика">
              {(Object.keys(SCALES) as JournalScale[]).map(k => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={scale === k}
                  onClick={() => {
                    setScale(k);
                    setBucketKey(null);
                  }}
                >
                  {SCALES[k].label}
                </button>
              ))}
            </div>
          </div>
          <p className="mb-2 text-xs text-muted">Вердиктов {items.length} · {windowInfo.label}</p>
          {partial ? <p className="mb-2 text-xs text-revise">▲ Выборка ограничена.</p> : null}
          {verdicts.error && !verdicts.data ? (
            <ErrorState compact title="Не удалось загрузить вердикты" description={verdicts.error} />
          ) : verdicts.loading && !verdicts.data ? (
            <LoadingState compact title="Загрузка вердиктов…" />
          ) : (
            <Suspense fallback={(
              <div aria-busy="true">
                <div className="mb-2 h-4 w-80 rounded-sm bg-raised motion-safe:animate-pulse" />
                <div style={{ height: compact ? 200 : 300 }} className="rounded-md border border-dashed border-line bg-card motion-safe:animate-pulse" />
              </div>
            )}>
              <VerdictTimelineChart buckets={timelineBuckets} activeMinKey={bucketKey} onSelectMinute={setBucketKey}
                onOpenVerdict={openVerdict} emptyText={emptyText} demo={state.data?.demo ?? false}
                height={compact ? 200 : 300} />
            </Suspense>
          )}

      </section>

      <div className="mt-6 grid gap-6 min-[1100px]:grid-cols-[minmax(0,1.6fr)_minmax(0,0.9fr)]">
        <section aria-labelledby="bal-h" className="min-h-[320px] md:min-h-[400px]">
          <div className="mb-1 flex items-center justify-between">
            <h2 id="bal-h" className="text-[15px] font-semibold text-ink">Допуск и барьеры</h2>
          </div>

          <Suspense fallback={(
            <div aria-busy="true">
              <div className="mb-2 h-4 w-80 rounded-sm bg-raised motion-safe:animate-pulse" />
              <div style={{ height: compact ? 200 : 260 }} className="rounded-md border border-dashed border-line bg-card motion-safe:animate-pulse" />
            </div>
          )}>
            <VerdictBalanceChart buckets={timelineBuckets} demo={state.data?.demo ?? false}
              loading={verdicts.loading && !verdicts.data}
              error={verdicts.data ? null : verdicts.error}
              onRetry={() => verdicts.reload()} height={compact ? 200 : 260} />
          </Suspense>
        </section>

        <section aria-label="Причины остановки">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-xs text-muted">Причины остановки</h3>
              {reasonFilter ? (
                <button type="button" onClick={() => setReasonFilter(null)} className="text-xs text-ink underline decoration-line-strong underline-offset-2 hover:text-steel-300">
                  Сбросить
                </button>
              ) : null}
            </div>
            {visibleReasons.length ? (
              <ul className="border-y border-line">
                {visibleReasons.slice(0, 5).map(([label, cnt]) => {
                  const active = reasonFilter === label;
                  return (
                    <li key={label}>
                      <button
                        type="button"
                        aria-pressed={active}
                        onClick={() => setReasonFilter(active ? null : label)}
                        className={`fx-row grid ${compact ? 'min-h-[28px]' : 'min-h-[32px]'} w-full grid-cols-[minmax(0,1fr)_72px_32px] items-center gap-3 px-2 text-left text-[13px] first:border-t-0 ${active ? 'bg-steel-soft' : ''}`}
                      >
                        <span className="truncate text-ink" title={label}>{label}</span>
                        <span className="h-1.5 bg-raised" aria-hidden>
                          <i className="block h-full" style={{ width: `${(cnt / maxReason) * 100}%`, background: THEME.ink3 }} />
                        </span>
                        <span className={`text-right text-ink ${MONO}`}>{cnt}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : verdicts.data ? (
              <p className="py-3 text-sm text-muted">В загруженной выборке нет остановленных вердиктов с проверками fail/warn.</p>
            ) : null}
          </div>
        </section>
      </div>

      <section aria-labelledby="tbl-h">
        <div className={`${compact ? 'mb-1' : 'mb-2'} flex flex-wrap items-baseline justify-between gap-2`}>
          <h2 id="tbl-h" className="text-[15px] font-semibold text-ink">Вердикты</h2>
          <p className="text-xs text-faint">↑/↓ — строки · Home/End — края · Enter/Space — вердикт · Esc — закрыть</p>
        </div>
        <div className={`${compact ? 'mb-2' : 'mb-3'} flex flex-wrap items-center gap-2`}>
          <input type="search" aria-label="Поиск по тикеру, хэшу или агенту" value={query} onChange={e => setQuery(e.target.value)} placeholder="Поиск: тикер, хэш, агент" className="fx-field w-64" />
          <div className="fx-seg" role="group" aria-label="Статус решения">
            {(
              [
                ['all', 'Все'],
                ['allow', 'Разрешено'],
                ['revise', 'Доработать'],
                ['deny', 'Отклонено'],
                ['needs_approval', 'Согласование'],
              ] as [DecisionFilter, string][]
            ).map(([k, lbl]) => (
              <button key={k} type="button" aria-pressed={decision === k} onClick={() => setDecision(k)}>
                {lbl}
              </button>
            ))}
          </div>
          <select aria-label="Фильтр по агенту" value={agentId} onChange={e => setAgentId(e.target.value)} className="fx-field">
            <option value="">Все агенты</option>
            {(agents.data?.items ?? []).map(a => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          {activeBucket ? (
            <button type="button" onClick={() => setBucketKey(null)} className="fx-btn" aria-label="Снять фильтр по интервалу графика">
              Интервал {activeBucket.label} ×
            </button>
          ) : null}
          {hasFilters ? (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setDecision('all');
                setAgentId('');
                setReasonFilter(null);
                setBucketKey(null);
              }}
              className="fx-btn"
            >
              Сбросить фильтры
            </button>
          ) : null}
          <span className="text-sm text-muted md:ml-auto" aria-live="polite">
            Показано <span className={MONO}>{filtered.length}</span> из <span className={MONO}>{items.length}</span>
          </span>
        </div>

        {verdicts.error && !verdicts.data ? (
          <ErrorState compact title="Не удалось загрузить журнал" description={verdicts.error} />
        ) : verdicts.loading && !verdicts.data ? (
          <LoadingState compact title="Загрузка журнала…" />
        ) : !items.length ? (
          <p className="text-sm text-muted">Шлюз ещё не выдавал вердиктов.</p>
        ) : !filtered.length ? (
          <p className="text-sm text-muted">Под выбранные фильтры не подходит ни одна из {items.length} загруженных записей.</p>
        ) : (
          <Table
            maxHeight="clamp(504px,70vh,640px)"
            minWidth={980}
            className="table-fixed"
            ariaLabel="Вердикты журнала. Стрелки вверх и вниз перемещают фокус, Enter или пробел открывают вердикт."
            caption="Вердикты журнала: дата и время, агент, действие, цена, решение, хэш."
          >
            <colgroup>
              <col className="w-[164px]" />
              <col className="w-[17%]" />
              <col />
              <col className="w-[108px]" />
              <col className="w-[132px]" />
              <col className="w-[118px]" />
            </colgroup>
            <TableHead>
              <tr>
                <TableHeaderCell className="pl-2">
                  Дата / время
                  <span className="block text-[10px] font-normal text-faint">MSK (UTC+3)</span>
                </TableHeaderCell>
                <TableHeaderCell>Агент</TableHeaderCell>
                <TableHeaderCell>Действие</TableHeaderCell>
                <TableHeaderCell className="text-right" title="Лимитная цена заявки или цена контекста">Цена</TableHeaderCell>
                <TableHeaderCell className="pl-4">Решение</TableHeaderCell>
                <TableHeaderCell className="pr-2">Хэш</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {filtered.map((v, idx) => {
                const px = v.intent.limit_price ?? v.context?.price ?? null;
                const active = activeId === v.id;
                const dt = verdictDateTime(v.ts);
                return (
                  <TableRow
                    key={v.id}
                    ref={el => {
                      if (el) rowRefs.current.set(v.id, el);
                      else rowRefs.current.delete(v.id);
                    }}
                    selected={active}
                    tabIndex={idx === activeRow ? 0 : -1}
                    aria-current={active ? 'true' : undefined}
                    data-verdict-id={v.id}
                    data-verdict-ts={v.ts}
                    onClick={() => {
                      setActiveId(v.id);
                      openVerdict(v.id);
                    }}
                    onFocus={() => setActiveId(v.id)}
                    onKeyDown={e => handleRowKey(e, idx, v.id)}
                    className="cursor-pointer"
                  >
                    <TableCell className={`whitespace-nowrap py-1.5 pl-2 text-ink ${MONO}`} title={dt.full}>
                      {dt.date} <span className="text-faint">{dt.time}</span>
                    </TableCell>
                    <TableCell className="py-1.5 pr-3">
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          openAgent(v.agent_id);
                        }}
                        className="inline-flex min-h-[24px] min-w-0 max-w-full items-center truncate text-left text-ink underline decoration-line-strong underline-offset-2 hover:text-ink"
                      >
                        {v.agent_name}
                      </button>
                    </TableCell>
                    <TableCell className="truncate py-1.5 pr-3 text-ink">
                      <span className="text-muted">{v.intent.side === 'buy' ? 'покупка' : 'продажа'}</span>{' '}
                      <span className={MONO}>{v.intent.symbol} × {fmt(v.intent.quantity, 0)}</span>
                    </TableCell>
                    <TableCell className={`py-1.5 text-right text-ink ${MONO}`}>{fmt(px, px !== null && px < 10 ? 4 : 2)}</TableCell>
                    <TableCell className="py-1.5 pl-4" title={v.reasons[0] ?? undefined}>
                      <DecisionBadge d={v.decision} />
                    </TableCell>
                    <TableCell className={`truncate py-1.5 pr-2 text-muted ${MONO}`} title={v.ledger_hash ?? undefined}>
                      {(v.ledger_hash ?? '').slice(0, 10)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
