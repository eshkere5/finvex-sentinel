import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../lib/api';
import { useModuleRegistry, useModuleToggle, type ModuleCategory, type ModuleManifest, type ServerModule } from '../core/moduleRegistry';
import { useRealtimeEvent } from '../core/realtime';
import { ModuleApiDrawer, MONO } from '../components/inspector';
import { THEME, fmtAge, fmtNum } from '../lib/theme';
import { CHART } from '../components/charts/chartTokens';

import { EmptyState, LoadingState } from '../components/ui/StateBlock';
import type { StreamEnvelope } from '../types/terminal';

const CATS: ModuleCategory[] = ['Данные', 'Защита', 'Проверка', 'Аудит'];

/** Корзины телеметрии; шаг приходит с сервера (5 с), подпись не выдумывает ось. */
function BucketSpark({ values, stepSec }: { values: number[] | undefined; stepSec?: number }) {
  const W = 84;
  const H = 24;
  if (!values || values.length < 2) return null;
  const max = Math.max(...values);
  if (max <= 0) return <span className="w-[84px] shrink-0 text-center text-xs text-faint" title="Вызовы не зафиксированы; это не отсутствие телеметрии">0</span>;
  const bw = W / values.length;
  const step = stepSec && stepSec > 0 ? `шаг ${stepSec} с, окно ${values.length * stepSec} с` : 'шаг не передан';
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-6 w-[84px] shrink-0" role="img" aria-label={`Вызовы модуля по ${values.length} корзинам, шт.; максимум ${max}; ${step}; источник /api/modules.`}>
      <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} stroke={CHART.baseline} />
      {values.map((v, i) => (v > 0 ? <rect key={i} x={i * bw + 0.5} y={H - 1 - (v / max) * (H - 3)} width={Math.max(1, bw - 1)} height={(v / max) * (H - 3) + 0.5} fill={CHART.axis} /> : null))}
    </svg>
  );
}

function Row({ id, selected, onSelect, srv, related, live }: { id: string; selected: boolean; onSelect: (id: string) => void; srv?: ServerModule; related: boolean; live: boolean }) {
  const man = useModuleRegistry(s => s.manifests[id]);
  const manifests = useModuleRegistry(s => s.manifests);
  const { on, blockedReason, toggle } = useModuleToggle(id);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => setMsg(null), [id]);
  useEffect(() => {
    if (!msg) return;
    const t = window.setTimeout(() => setMsg(null), 4000);
    return () => window.clearTimeout(t);
  }, [msg]);
  const avg = srv?.stats?.avg_ms ?? null;
  const health = srv?.health;
  const healthError = health?.state === 'error' && health.last_error;

  return (
    <li
      tabIndex={0}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(id)}
      onKeyDown={e => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onSelect(id);
        }
      }}
      data-module-row={man.serverId}
      data-module-live={live ? 'true' : undefined}
      data-module-health={health?.state ?? 'unknown'}
      className={`fx-row flex min-h-[52px] cursor-pointer items-center gap-x-3 px-2 py-2 transition-colors duration-hover ease-out ${related && !selected ? 'bg-raised' : ''} ${live ? 'bg-steel-soft' : ''}`}
    >
      <span className={`w-[52px] shrink-0 text-xs ${on ? 'text-ink' : 'text-ink0'}`}>
        <span aria-hidden>{on ? '● ' : '○ '}</span>
        {on ? 'вкл' : 'выкл'}
      </span>
      <span className="min-w-0 flex-1" title={blockedReason ?? undefined}>
        <span className="block truncate text-sm font-medium text-ink">{man.title}</span>
        <span className="block truncate text-xs text-muted">
          {man.dependencies.length ? `Требует: ${man.dependencies.map(d => manifests[d]?.title ?? d).join(', ')}` : 'Без зависимостей'}
          {live ? <span className="ml-2 text-steel-300">● вызов</span> : null}
        </span>
      </span>
      {healthError ? (
        <span className="hidden max-w-[120px] shrink-0 truncate text-xs text-deny min-[1120px]:inline"
          title={`${health.last_error}${health.last_error_ago_s != null ? ` · ${fmtAge(health.last_error_ago_s / 60)}` : ''}`}>
          ▲ сбой
        </span>
      ) : msg ? (
        <span className="hidden max-w-[120px] shrink-0 truncate text-xs text-revise min-[1120px]:inline" title={msg}>
          ▲ ошибка
        </span>
      ) : null}
      <span className="hidden shrink-0 min-[1024px]:inline-flex"><BucketSpark values={srv?.stats?.buckets} stepSec={srv?.stats?.bucket_sec} /></span>
      <span className={`hidden w-[64px] shrink-0 text-right text-xs text-ink sm:inline-block ${MONO}`} title={health ? `Последний вызов: ${health.last_call_ago_s == null ? 'не было' : `${Math.round(health.last_call_ago_s)} с назад`}` : 'Средняя задержка модуля'}>
        {avg != null ? `${avg.toFixed(avg < 10 ? 1 : 0).replace('.', ',')} мс` : '—'}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={`${man.title}: ${on ? 'выключить' : 'включить'}`}
        disabled={!!blockedReason}
        title={blockedReason ?? undefined}
        onClick={async e => {
          e.stopPropagation();
          setMsg(null);
          const r = await toggle();
          if (!r.ok) setMsg(r.reason ?? 'Ошибка');
        }}
        className={`relative h-5 w-10 shrink-0 border transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${on ? 'border-steel bg-steel' : 'border-control bg-transparent'}`}
      >
        <span className={`absolute top-[2px] h-3 w-3 transition-[left,background-color] duration-hover ease-out ${on ? 'left-[22px] bg-canvas' : 'left-[2px] bg-faint'}`} />
      </button>
    </li>
  );
}

/** Слои считаются по реальным зависимостям из реестра (manifests после hydrate с сервера). */
function layers(manifests: Record<string, ModuleManifest>): string[][] {
  const depth = new Map<string, number>();
  const visit = (id: string, stack: string[]): number => {
    if (depth.has(id)) return depth.get(id) ?? 0;
    if (stack.includes(id)) return 0;
    const m = manifests[id];
    const d = m && m.dependencies.length ? 1 + Math.max(...m.dependencies.filter(x => manifests[x]).map(x => visit(x, [...stack, id])), -1) : 0;
    depth.set(id, d);
    return d;
  };
  for (const id of Object.keys(manifests)) visit(id, []);
  const out: string[][] = [];
  for (const [id, d] of depth) (out[d] ??= []).push(id);
  return Array.from(out, l => l ?? []);
}

function Topology({ selected, onSelect, live }: { selected: string; onSelect: (id: string) => void; live: Record<string, number> }) {
  const manifests = useModuleRegistry(s => s.manifests);
  const enabled = useModuleRegistry(s => s.enabled);
  const server = useModuleRegistry(s => s.server);
  const status = useModuleRegistry(s => s.status);
  const [focusId, setFocusId] = useState<string | null>(null);
  const cols = useMemo(() => layers(manifests), [manifests]);

  const NW = 168;
  const NH = 64;
  const GX = 28;
  const GY = 18;
  const maxRows = Math.max(1, ...cols.map(c => c.length));
  const W = cols.length * NW + (cols.length - 1) * GX;
  const H = maxRows * NH + (maxRows - 1) * GY;
  const pos = new Map<string, { x: number; y: number }>();
  cols.forEach((c, ci) => {
    const off = ((maxRows - c.length) * (NH + GY)) / 2;
    c.forEach((id, ri) => pos.set(id, { x: ci * (NW + GX), y: off + ri * (NH + GY) }));
  });

  const edges: [string, string][] = [];
  for (const m of Object.values(manifests)) for (const d of m.dependencies) if (manifests[d]) edges.push([d, m.id]);

  // Связанные с выбранным: транзитивно вверх (что требуется) и вниз (кто зависит)
  const related = useMemo(() => {
    const set = new Set<string>([selected]);
    const up = (id: string) => manifests[id]?.dependencies.forEach(d => !set.has(d) && (set.add(d), up(d)));
    const down = (id: string) => Object.values(manifests).filter(m => m.dependencies.includes(id)).forEach(m => !set.has(m.id) && (set.add(m.id), down(m.id)));
    up(selected);
    down(selected);
    return set;
  }, [manifests, selected]);

  const enabledStats = Object.values(server).filter(s => enabled[Object.keys(manifests).find(k => manifests[k].serverId === s.id) ?? ''] && s.stats);
  const avg = enabledStats.map(s => s.stats?.avg_ms).filter((v): v is number => typeof v === 'number');
  const avgValue = avg.length ? avg.reduce((a, b) => a + b, 0) / avg.length : null;
  const load = enabledStats.reduce((sum, s) => sum + (s.stats?.per_min ?? 0), 0);
  const linkCount = Math.max(0, related.size - 1);

  if (status === 'loading' || status === 'idle') return <LoadingState compact title="Загрузка реестра модулей…" />;
  if (!Object.keys(manifests).length) return <EmptyState compact icon="modules" title="Реестр модулей пуст" description="Сервер не вернул ни одного модуля." />;

  const metric = (id: string): { avg: string; load: string; state: string; color: string } => {
    const h = server[id]?.health;
    const s = server[id]?.stats;
    const active = h?.state === 'active';
    return {
      avg: s?.avg_ms == null ? '—' : `${fmtNum(s.avg_ms, s.avg_ms < 10 ? 1 : 0)} мс`,
      load: s?.per_min == null ? '—' : `${s.per_min}/мин`,
      state: h?.state === 'error' ? 'сбой' : active ? 'активен' : enabled[id] ? 'ожидает' : 'выключен',
      color: h?.state === 'error' ? THEME.deny : active ? THEME.allow : enabled[id] ? THEME.ink3 : THEME.ink4,
    };
  };

  return (
    <div className="overflow-x-auto">
      <div className="rounded-lg border border-line bg-card/70 p-3">
        <svg viewBox={`-2 -2 ${W + 4} ${H + 4}`} className="h-auto w-full max-w-[820px]" role="group" aria-label={`Граф зависимостей модулей из реестра. Средняя задержка ${avgValue == null ? 'нет данных' : `${fmtNum(avgValue, 1)} мс`}, нагрузка ${load} вызовов в минуту.`}>
          <defs>
            <marker id="mod-arrow" viewBox="0 0 6 6" refX="5.6" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0 0L6 3L0 6z" fill={THEME.ink4} />
            </marker>
            <marker id="mod-arrow-hi" viewBox="0 0 6 6" refX="5.6" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0 0L6 3L0 6z" fill={THEME.accent} />
            </marker>
          </defs>
          {edges.map(([from, to]) => {
            const a = pos.get(from);
            const b = pos.get(to);
            if (!a || !b) return null;
            const x1 = a.x + NW;
            const y1 = a.y + NH / 2;
            const x2 = b.x - 1;
            const y2 = b.y + NH / 2;
            const mx = (x1 + x2) / 2;
            const hi = related.has(from) && related.has(to);
            const bothOn = enabled[from] && enabled[to];
            const d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
            return (
              <g key={`${from}>${to}`}>
                <path
                  d={d}
                  fill="none"
                  stroke={hi ? THEME.accent : THEME.ink4}
                  strokeWidth={hi ? 1.6 : 1}
                  strokeDasharray={bothOn ? undefined : '3 4'}
                  markerEnd={hi ? 'url(#mod-arrow-hi)' : 'url(#mod-arrow)'}
                  opacity={hi ? 0.95 : 0.26}
                />
                {hi && bothOn ? <path d={d} fill="none" stroke={THEME.accent} strokeWidth="2.4" strokeDasharray="1 10" className="fx-flow" opacity="0.9" /> : null}
              </g>
            );
          })}
          {[...pos.entries()].map(([id, p]) => {
            const m = manifests[id];
            const on = Boolean(enabled[id]);
            const isSel = id === selected;
            const inChain = related.has(id);
            const hot = live[id] != null && Date.now() - live[id] < 1400;
            const h = server[id]?.health;
            const met = metric(id);
            return (
              <g
                key={id}
                transform={`translate(${p.x} ${p.y})`}
                className="cursor-pointer"
                tabIndex={0}
                role="button"
                aria-pressed={isSel}
                aria-label={`${m.title}, ${on ? 'включён' : 'выключен'}${h ? `, состояние ${h.state}` : ''}${inChain && !isSel ? ', в цепочке выбранного модуля' : ''}. ${met.avg}, ${met.load}.`}
                opacity={inChain ? 1 : 0.45}
                onFocus={() => setFocusId(id)}
                onBlur={() => setFocusId(null)}
                onClick={() => onSelect(id)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(id);
                  }
                }}
              >
                {focusId === id ? <rect x={-3} y={-3} width={NW + 6} height={NH + 6} rx="10" fill="none" stroke={CHART.focus} strokeWidth={1.5} /> : null}
                <rect width={NW} height={NH} rx="8" fill={hot ? THEME.s3 : on ? THEME.s2 : THEME.s1} stroke={h?.state === 'error' ? THEME.deny : hot || isSel ? THEME.accent : on ? THEME.lineStrong : THEME.ink4} strokeWidth={hot || isSel ? 1.8 : 1} strokeDasharray={on ? undefined : '3 3'} />
                <rect x="10" y="11" width="4" height="14" rx="2" fill={met.color} opacity={on ? 1 : 0.55} />
                <text x="22" y="23" fill={on ? THEME.ink : THEME.ink3} fontSize="12.5" fontFamily={CHART.fontSans} fontWeight={isSel ? 700 : 600}>
                  {m.title.length > 17 ? `${m.title.slice(0, 16)}…` : m.title}
                </text>
                <text x="10" y="43" fill={met.color} fontSize="10.5" fontFamily={CHART.font}>
                  {met.avg} <tspan fill={THEME.ink3}>·</tspan> {met.load}
                </text>
                <text x="10" y="57" fill={THEME.ink4} fontSize="9.5" fontFamily={CHART.fontSans}>{met.state}</text>
                <circle cx={NW - 13} cy={14} r={3.5} fill={h?.state === 'error' ? THEME.deny : on ? met.color : 'transparent'} stroke={h?.state === 'error' ? THEME.deny : on ? met.color : THEME.ink4} strokeWidth={1} />
              </g>
            );
          })}
        </svg>
        <dl className="mt-3 grid grid-cols-3 gap-3 border-t border-line pt-2 text-xs">
          <div><dt className="text-faint">Средняя задержка</dt><dd className={`mt-0.5 text-ink ${MONO}`}>{avgValue == null ? 'нет данных' : `${fmtNum(avgValue, 1)} мс`}</dd></div>
          <div><dt className="text-faint">Нагрузка</dt><dd className={`mt-0.5 text-ink ${MONO}`}>{load} вызовов/мин</dd></div>
          <div><dt className="text-faint">Связи выбранного</dt><dd className={`mt-0.5 text-ink ${MONO}`}>{linkCount}</dd></div>
        </dl>
      </div>
    </div>
  );
}

function Inspector({ id }: { id: string }) {
  const manifests = useModuleRegistry(s => s.manifests);
  const enabled = useModuleRegistry(s => s.enabled);
  const srv = useModuleRegistry(s => s.server[id]);
  const man = manifests[id];
  const hist = useApi<{ id: string; items: { ts: number; ms: number | null }[] }>(man ? `/api/modules/history?id=${encodeURIComponent(man.serverId)}&limit=8` : null, 15_000);
  if (!man) return null;
  const st = srv?.stats ?? null;
  const health = srv?.health ?? null;
  const dependents = Object.values(manifests).filter(m => m.dependencies.includes(id));
  const fmtMs = (v: number | null | undefined) => (v == null ? '—' : `${fmtNum(v, 1)} мс`);
  const lastCall = health?.last_call_ago_s == null ? 'не было' : `${Math.round(health.last_call_ago_s)} с назад`;

  return (
    <div className="space-y-6">
      <section aria-labelledby="mi-h">
        <h2 id="mi-h" className="mb-2 text-[15px] font-semibold text-ink">{man.title}</h2>
        <dl className="border-y border-line text-[13px]">
          {st ? (
            <>
              <div className="flex justify-between border-b border-line py-2"><dt className="text-muted">Состояние</dt><dd className={health?.state === 'error' ? 'text-deny' : health?.state === 'active' ? 'text-allow' : 'text-ink'}>{health?.state === 'error' ? 'сбой' : health?.state === 'active' ? 'активен' : 'ожидает'}</dd></div>
              <div className="flex justify-between border-b border-line py-2"><dt className="text-muted">Средняя задержка</dt><dd className={`text-ink ${MONO}`}>{fmtMs(st.avg_ms)}</dd></div>
              <div className="flex justify-between border-b border-line py-2"><dt className="text-muted">p95</dt><dd className={`text-ink ${MONO}`}>{fmtMs(st.p95_ms)}</dd></div>
              <div className="flex justify-between border-b border-line py-2"><dt className="text-muted">Вызовов за час</dt><dd className={`text-ink ${MONO}`}>{st.calls_1h}</dd></div>
              <div className="flex justify-between py-2"><dt className="text-muted">Последний вызов</dt><dd className={`text-ink ${MONO}`}>{lastCall}</dd></div>
            </>
          ) : (
            <div className="py-2 text-muted">Сервер не передал телеметрию этого модуля (это не значит, что вызовов нет).</div>
          )}
        </dl>
        {health?.last_error ? (
          <p role="status" className="mt-2 border border-deny/30 bg-deny/5 p-2 text-xs text-deny">
            ▲ {health.last_error}{health.last_error_ago_s != null ? ` · ${fmtAge(health.last_error_ago_s / 60)}` : ''}
          </p>
        ) : null}
        <div className="mt-3">
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <h3 className="text-xs text-muted">Последние вызовы</h3>
            <span className={`text-xs text-faint ${MONO}`}>{hist.data?.items.length ?? 0}</span>
          </div>
          {hist.error && !hist.data ? <p className="text-xs text-muted">История недоступна: {hist.error}</p> : null}
          {hist.data && !hist.data.items.length ? <p className="text-xs text-muted">Вызовов ещё не было.</p> : null}
          {hist.data?.items.length ? (
            <ul className="border-y border-line">
              {hist.data.items.map((h, i) => (
                <li key={`${h.ts}-${i}`} className="flex justify-between border-t border-line py-1 text-xs first:border-t-0">
                  <time className={`text-muted ${MONO}`}>{new Date(h.ts * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
                  <span className={`text-ink ${MONO}`}>{h.ms == null ? '—' : `${fmtNum(h.ms, 1)} мс`}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </section>

      <section aria-labelledby="dep-h">
        <h3 id="dep-h" className="mb-1 text-xs text-muted">Требует</h3>
        {man.dependencies.length ? (
          <ul className="text-[13px]">
            {man.dependencies.map(d => (
              <li key={d} className="py-0.5 text-ink">
                <span aria-hidden>{enabled[d] ? '● ' : '○ '}</span>
                {manifests[d]?.title ?? d} <span className="text-xs text-muted">{enabled[d] ? '— включён' : '— выключен'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted">Без зависимостей</p>
        )}
        <h3 className="mb-1 mt-3 text-xs text-muted">Нужен для</h3>
        {dependents.length ? (
          <ul className="text-[13px]">
            {dependents.map(d => (
              <li key={d.id} className="py-0.5 text-ink">
                <span aria-hidden>{enabled[d.id] ? '● ' : '○ '}</span>
                {d.title}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted">От него ничего не зависит</p>
        )}
      </section>

      <section className="border-t border-line">
        <ModuleApiDrawer id={id} showStats={false} />
      </section>
    </div>
  );
}

export default function ModulesPage() {
  const manifests = useModuleRegistry(s => s.manifests);
  const server = useModuleRegistry(s => s.server);
  const regError = useModuleRegistry(s => s.error);
  const load = useModuleRegistry(s => s.load);
  const [sel, setSel] = useState('guardrails');
  const [live, setLive] = useState<Record<string, number>>({});

  useRealtimeEvent('module', event => {
    try {
      const env = JSON.parse(event.data) as StreamEnvelope<{ id?: string; action?: string; enabled?: boolean }> & { module?: string };
      const serverId = env.module ?? env.data.id;
      const state = useModuleRegistry.getState();
      const frontId = serverId ? Object.values(state.manifests).find(m => m.serverId === serverId)?.id : undefined;
      if (frontId) setLive(s => ({ ...s, [frontId]: Date.now() }));
      if (env.data.enabled !== undefined) void load();          // переключение из другой вкладки/API
    } catch {
      /* битый JSON не должен ломать страницу */
    }
  });

  useEffect(() => {
    if (!Object.keys(live).length) return;
    const t = window.setTimeout(() => {
      setLive(s => {
        const now = Date.now();
        const next = Object.fromEntries(Object.entries(s).filter(([, ts]) => now - ts < 1400));
        return Object.keys(next).length === Object.keys(s).length ? s : next;
      });
    }, 1450);
    return () => window.clearTimeout(t);
  }, [live]);

  const relatedSet = useMemo(() => {
    const set = new Set<string>([sel]);
    const up = (id: string) => manifests[id]?.dependencies.forEach(d => !set.has(d) && (set.add(d), up(d)));
    const down = (id: string) => Object.values(manifests).filter(m => m.dependencies.includes(id)).forEach(m => !set.has(m.id) && (set.add(m.id), down(m.id)));
    up(sel);
    down(sel);
    return set;
  }, [manifests, sel]);

  return (
    <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_350px]">
      <div className="min-w-0 space-y-8">
        {regError ? <p role="alert" className="text-sm text-revise">▲ Реестр с сервера не обновился: {regError}. Показаны последние известные данные.</p> : null}
        <section aria-labelledby="top-h">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h2 id="top-h" className="text-[15px] font-semibold text-ink">Зависимости модулей</h2>
            <span className="text-xs text-faint">{Object.keys(manifests).length} модулей</span>
          </div>
          <Topology selected={sel} onSelect={setSel} live={live} />
        </section>

        {CATS.map(c => {
          const ids = Object.values(manifests).filter(m => m.category === c).map(m => m.id);
          return ids.length ? (
            <section key={c} aria-label={c}>
              <div className="mb-1 flex items-baseline justify-between">
                <h2 className="text-[15px] font-semibold text-ink">{c}</h2>
                <span className={`text-xs text-muted ${MONO}`}>{ids.length}</span>
              </div>
              <ul className="border-y border-line">
                {ids.map(id => (
                  <Row key={id} id={id} selected={sel === id} related={relatedSet.has(id)} onSelect={setSel}
                    srv={server[id]} live={live[id] != null && Date.now() - live[id] < 1400} />
                ))}
              </ul>
            </section>
          ) : null;
        })}
        <p className="text-xs text-faint">Корзины — 5 с. Прочерк — нет данных.</p>
      </div>

      <aside className="xl:border-l xl:border-line xl:pl-8">
        <Inspector id={sel} />
      </aside>
    </div>
  );
}
