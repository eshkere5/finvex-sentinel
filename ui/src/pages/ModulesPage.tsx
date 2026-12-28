import { publicMarket } from '../lib/marketVenues';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../lib/api';
import { useModuleRegistry, useModuleToggle, type ModuleCategory, type ModuleManifest, type ServerModule } from '../core/moduleRegistry';
import { useRealtimeEvent } from '../core/realtime';
import { ModuleApiDrawer } from '../components/inspector';
import { fmtAge, fmtNum } from '../lib/theme';
import { Icon, type IconName } from '../components/ui/Icon';
import { LoadingState } from '../components/ui/StateBlock';
import type { StreamEnvelope } from '../types/terminal';
import { ModuleLinks } from '../components/ModuleLinks';

const CATS: ModuleCategory[] = ['Данные', 'Защита', 'Проверка', 'Аудит'];

const ICON: Record<string, IconName> = {
  'market-context': 'database', analytics: 'analytics', guardrails: 'shield', 'agent-hub': 'agents',
  monitoring: 'activity', 'audit-chain': 'lock', compliance: 'journal', mandates: 'mandate', flow: 'flow',
};
const STATE_LABEL = { error: 'сбой', active: 'активен', idle: 'ожидает', off: 'выключен' } as const;
const stateOf = (srv: ServerModule | undefined, on: boolean): keyof typeof STATE_LABEL => (!on ? 'off' : srv?.health?.state ?? 'idle');
const ms = (v: number | null | undefined) => (v == null ? '—' : `${fmtNum(v, v < 10 ? 1 : 0)} мс`);

function Bars({ values, label, className }: { values: number[]; label: string; className: string }) {
  const max = Math.max(...values, 0);
  return (
    <div className={`fx-mod-bars ${className}`} role="img" aria-label={label} title={label}>
      {values.map((v, i) => <i key={i} data-on={v > 0} style={{ height: `${max > 0 ? Math.max(8, (v / max) * 100) : 8}%` }} />)}
    </div>
  );
}

function Row({ id, selected, onSelect, srv, live }: { id: string; selected: boolean; onSelect: (id: string) => void; srv?: ServerModule; live: boolean }) {
  const man = useModuleRegistry(s => s.manifests[id]);
  const { on, blockedReason, toggle } = useModuleToggle(id);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => setMsg(null), [id]);
  useEffect(() => {
    if (!msg) return;
    const t = window.setTimeout(() => setMsg(null), 4000);
    return () => window.clearTimeout(t);
  }, [msg]);
  const health = srv?.health;
  const state = stateOf(srv, on);
  const stats = srv?.stats;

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
      className="fx-mod-row"
    >
      <span className="fx-mod-icon" data-state={state}><Icon name={ICON[id] ?? 'modules'} size={16} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{man.title}</span>
        <span className={`block truncate text-xs ${state === 'error' || msg ? 'text-deny' : 'text-muted'}`} title={msg ?? health?.last_error ?? undefined}>
          {msg ?? STATE_LABEL[state]}
        </span>
      </span>
      {stats?.buckets?.length ? (
        <Bars className="hidden h-6 w-28 sm:flex" values={stats.buckets}
          label={`Вызовы за последние ${stats.window_sec ?? 60} с: ${stats.buckets.reduce((x, y) => x + y, 0)}`} />
      ) : null}
      <span className={`w-16 shrink-0 text-right text-xs text-ink tabular-nums`} title="Средняя задержка">{ms(stats?.avg_ms)}</span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={`${man.title}: ${on ? 'выключить' : 'включить'}`}
        disabled={publicMarket || !!blockedReason}
        title={blockedReason ?? undefined}
        onClick={async e => {
          e.stopPropagation();
          setMsg(null);
          const r = await toggle();
          if (!r.ok) setMsg(r.reason ?? 'Ошибка');
        }}
        className="fx-mod-switch"
      ><span /></button>
    </li>
  );
}

type Links = Record<string, { id: string; optional: boolean }[]>;

/** Входящие связи модуля: обязательные и необязательные, обе приходят с сервера. */
function inputs(manifests: Record<string, ModuleManifest>, server: Record<string, ServerModule>): Links {
  const byServer = new Map(Object.values(manifests).map(m => [m.serverId, m.id]));
  return Object.fromEntries(Object.values(manifests).map(m => [m.id, [
    ...m.dependencies.filter(d => manifests[d]).map(id => ({ id, optional: false })),
    ...(server[m.id]?.optional ?? []).flatMap(d => { const id = byServer.get(d); return id ? [{ id, optional: true }] : []; }),
  ]]));
}

function layers(links: Links): string[][] {
  const depth = new Map<string, number>();
  const visit = (id: string, stack: string[]): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (stack.includes(id)) return 0;
    const d = links[id].length ? 1 + Math.max(...links[id].map(x => visit(x.id, [...stack, id]))) : 0;
    depth.set(id, d);
    return d;
  };
  for (const id of Object.keys(links)) visit(id, []);
  const out: string[][] = [];
  for (const [id, d] of depth) (out[d] ??= []).push(id);
  return Array.from(out, l => l ?? []);
}

/** Прямую связь не рисуем, если она уже видна через другой обязательный модуль: ledger > comply вместо guard > comply. */
function visibleLinks(links: Links): { from: string; to: string; optional: boolean }[] {
  const reaches = (from: string, target: string): boolean => links[from].some(x => !x.optional && (x.id === target || reaches(x.id, target)));
  return Object.entries(links).flatMap(([to, list]) => list
    .filter(x => !list.some(y => y !== x && !y.optional && reaches(y.id, x.id)))
    .map(x => ({ from: x.id, to, optional: x.optional })));
}

/** Выбранный модуль, всё, что ему нужно, и всё, что от него зависит. */
function chainOf(manifests: Record<string, ModuleManifest>, selected: string): Set<string> {
  const set = new Set<string>([selected]);
  const up = (id: string) => manifests[id]?.dependencies.forEach(d => !set.has(d) && (set.add(d), up(d)));
  const down = (id: string) => Object.values(manifests).filter(m => m.dependencies.includes(id)).forEach(m => !set.has(m.id) && (set.add(m.id), down(m.id)));
  up(selected);
  down(selected);
  return set;
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

interface NodePos { x: number; y: number; r: number }

/** Схема рисуется в пикселях контейнера, поэтому подписи не масштабируются. На узком экране поток идёт сверху вниз. */
function place(links: Links, width: number) {
  const cols = layers(links);
  const shown = visibleLinks(links);
  const across = width >= 640;
  const rows = Math.max(1, ...cols.map(c => c.length));
  const height = across ? rows * 112 : cols.length * 124;
  const pos = new Map<string, NodePos>();
  cols.forEach((col, ci) => col.forEach((id, ri) => {
    const users = Object.values(links).filter(list => list.some(x => x.id === id)).length;
    const r = (across ? 23 : 20) + Math.min(users, 4) * (across ? 2.5 : 1.5);
    const main = (ci + 0.5) / cols.length;
    let cross = (ri + 0.5) / col.length;
    // Единственный узел слоя с одним источником ставим напротив источника.
    const [parent, ...others] = shown.filter(x => x.to === id).map(x => pos.get(x.from));
    if (col.length === 1 && parent && !others.length) cross = across ? (parent.y + 16) / height : parent.x / width;
    pos.set(id, across ? { x: main * width, y: cross * height - 16, r } : { x: cross * width, y: main * height - 18, r });
  }));
  return { pos, height, across, shown };
}

function Topology({ selected, onSelect, live }: { selected: string; onSelect: (id: string) => void; live: Record<string, number> }) {
  const manifests = useModuleRegistry(s => s.manifests);
  const enabled = useModuleRegistry(s => s.enabled);
  const server = useModuleRegistry(s => s.server);
  const status = useModuleRegistry(s => s.status);
  const [ref, width] = useWidth();
  const links = useMemo(() => inputs(manifests, server), [manifests, server]);
  const { pos, height, across, shown } = useMemo(() => place(links, Math.max(width, 280)), [links, width]);
  const related = useMemo(() => chainOf(manifests, selected), [manifests, selected]);
  const calm = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, []);

  const ready = status !== 'loading' && status !== 'idle';

  return (
    <div ref={ref} className="fx-mod-map">
      {!ready ? <LoadingState compact title="Загрузка реестра модулей…" /> : width > 0 ? (
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label="Схема зависимостей модулей">
          {shown.map(({ from, to, optional }) => {
            const a = pos.get(from);
            const b = pos.get(to);
            if (!a || !b) return null;
            const gap = 14;
            const d = across
              ? `M${a.x + a.r + gap} ${a.y}C${(a.x + b.x) / 2 + 12} ${a.y} ${(a.x + b.x) / 2 - 12} ${b.y} ${b.x - b.r - gap} ${b.y}`
              : `M${a.x} ${a.y + a.r + 42}C${a.x} ${(a.y + b.y) / 2 + 34} ${b.x} ${(a.y + b.y) / 2 + 8} ${b.x} ${b.y - b.r - gap}`;
            const calls = server[to]?.stats?.per_min ?? 0;
            const hi = related.has(from) && related.has(to);
            const hot = live[to] != null && Date.now() - live[to] < 1400;
            return (
              <g key={`${from}>${to}`} className="fx-mod-edge" data-chain={hi} data-optional={optional} data-off={!(enabled[from] && enabled[to])}>
                <path d={d} strokeWidth={1.25 + Math.min(2.5, Math.log2(1 + calls) * 0.4)} />
                {hot && !calm ? (
                  <circle key={live[to]} r="3"><animateMotion dur="0.9s" path={d} begin="0s" fill="freeze" /></circle>
                ) : null}
              </g>
            );
          })}
          {[...pos.entries()].map(([id, p]) => {
            const m = manifests[id];
            const on = Boolean(enabled[id]);
            const srv = server[id];
            const state = stateOf(srv, on);
            const buckets = srv?.stats?.buckets ?? [];
            const peak = Math.max(...buckets, 1);
            const isSel = id === selected;
            const words = m.title.split(' ');
            const lines = across || words.length < 2 ? [m.title] : [words[0], words.slice(1).join(' ')];
            return (
              <g
                key={id}
                transform={`translate(${p.x} ${p.y})`}
                className="fx-mod-node"
                data-state={state}
                tabIndex={0}
                role="button"
                aria-pressed={isSel}
                aria-label={`${m.title}, ${STATE_LABEL[state]}. Задержка ${ms(srv?.stats?.avg_ms)}, вызовов в минуту ${srv?.stats?.per_min ?? 0}.`}
                opacity={related.has(id) ? 1 : 0.5}
                onClick={() => onSelect(id)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(id);
                  }
                }}
              >
                <circle className="fx-mod-hit" r={p.r + 14} />
                <circle className="fx-mod-disc" r={p.r} />
                {/* Нагрузка за минуту: 12 отрезков по 5 секунд, последний наверху. */}
                {buckets.map((v, i) => {
                  const angle = ((i + 1) / buckets.length) * 360;
                  return <line key={i} className="fx-mod-tick" data-on={v > 0} transform={`rotate(${angle})`} y1={-(p.r + 4)} y2={-(p.r + 5 + (v > 0 ? 2 + (v / peak) * 6 : 0.5))} />;
                })}
                <Icon name={ICON[id] ?? 'modules'} size={20} x={-10} y={-10} />
                {lines.map((line, i) => <text key={line} className="fx-mod-title" y={p.r + 27 + i * 14}>{line}</text>)}
                {across ? <text className="fx-mod-meta" y={p.r + 43}>{srv?.stats?.per_min ? `${ms(srv.stats.avg_ms)} · ${srv.stats.per_min}/мин` : STATE_LABEL[state]}</text> : null}
              </g>
            );
          })}
        </svg>
      ) : null}
    </div>
  );
}

function Inspector({ id, onSelect }: { id: string; onSelect: (id: string) => void }) {
  const manifests = useModuleRegistry(s => s.manifests);
  const enabled = useModuleRegistry(s => s.enabled);
  const srv = useModuleRegistry(s => s.server[id]);
  const man = manifests[id];
  const hist = useApi<{ id: string; items: { ts: number; ms: number | null }[] }>(man ? `/api/modules/history?id=${encodeURIComponent(man.serverId)}&limit=40` : null, 15_000);
  if (!man) return null;
  const st = srv?.stats;
  const health = srv?.health;
  const state = stateOf(srv, !!enabled[id]);
  const users = Object.values(manifests).filter(m => m.dependencies.includes(id)).map(m => m.id);
  const optional = Object.values(manifests).filter(m => srv?.optional.includes(m.serverId)).map(m => m.id);
  const calls = (hist.data?.id === man.serverId ? hist.data.items : []).filter(h => h.ms != null).reverse();
  const peak = Math.max(0, ...calls.map(h => h.ms ?? 0));
  const links = (title: string, ids: string[]) => ids.length ? (
    <div>
      <h3>{title}</h3>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {ids.map(d => <button key={d} type="button" className="fx-mod-chip" data-off={!enabled[d]} onClick={() => onSelect(d)}>
          <Icon name={ICON[d] ?? 'modules'} size={13} />{manifests[d]?.title ?? d}
        </button>)}
      </div>
    </div>
  ) : null;

  return (
    <div className="space-y-6">
      <header className="flex items-center gap-3">
        <span className="fx-mod-icon" data-size="lg" data-state={state}><Icon name={ICON[id] ?? 'modules'} size={20} /></span>
        <div className="min-w-0">
          <h2 className="truncate text-ink">{man.title}</h2>
          <p className={`text-xs ${state === 'error' ? 'text-deny' : state === 'active' ? 'text-allow' : 'text-muted'}`}>
            {STATE_LABEL[state]}{health?.last_call_ago_s != null ? `, вызов ${Math.round(health.last_call_ago_s)} с назад` : ''}
          </p>
        </div>
      </header>
      {health?.last_error ? (
        <p role="status" className="rounded-lg bg-deny/10 p-3 text-xs text-deny">
          {health.last_error}{health.last_error_ago_s != null ? ` · ${fmtAge(health.last_error_ago_s / 60)}` : ''}
        </p>
      ) : null}
      {st ? (
        <dl className="fx-mod-stats">
          <div><dt>Средняя задержка</dt><dd className="tabular-nums">{ms(st.avg_ms)}</dd></div>
          <div><dt>p95</dt><dd className="tabular-nums">{ms(st.p95_ms)}</dd></div>
          <div><dt>За час</dt><dd className="tabular-nums">{st.calls_1h}</dd></div>
        </dl>
      ) : <p className="text-sm text-muted">Телеметрия не передана</p>}
      {hist.error && !hist.data ? <p className="text-xs text-muted">История недоступна: {hist.error}</p> : calls.length > 1 ? (
        <div>
          <h3 className="flex justify-between">Задержка последних вызовов <span className="tabular-nums">до {ms(peak)}</span></h3>
          <Bars className="mt-2 flex h-14" values={calls.map(h => h.ms ?? 0)} label={`Задержка последних ${calls.length} вызовов, максимум ${ms(peak)}`} />
        </div>
      ) : null}
      {links('Требует', man.dependencies)}
      {links('Нужен для', users)}
      {links('Использует, если включён', optional)}
      <ModuleApiDrawer id={id} showStats={false} />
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

  const stats = Object.values(server).map(m => m.stats).filter(Boolean);
  const load1m = stats.reduce((sum, m) => sum + (m?.per_min ?? 0), 0);

  return (
    <div className="fx-mod grid grid-cols-1 gap-x-8 gap-y-6 xl:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-8">
        {regError ? <p role="alert" className="text-sm text-revise">Реестр не обновился: {regError}</p> : null}
        <section aria-labelledby="top-h">
          <div className="flex items-baseline justify-between gap-2">
            <h2 id="top-h" className="text-ink">Поток вызовов</h2>
            <span className={`text-xs text-muted tabular-nums`}>{load1m} за минуту</span>
          </div>
          <Topology selected={sel} onSelect={setSel} live={live} />
        </section>
        {CATS.map(c => {
          const ids = Object.values(manifests).filter(m => m.category === c).map(m => m.id);
          return ids.length ? (
            <section key={c} aria-label={c} className="fx-mod-group">
              <h2>{c}</h2>
              <ul>
                {ids.map(id => (
                  <Row key={id} id={id} selected={sel === id} onSelect={setSel}
                    srv={server[id]} live={live[id] != null && Date.now() - live[id] < 1400} />
                ))}
              </ul>
            </section>
          ) : null;
        })}
        <ModuleLinks />
      </div>
      <aside><Inspector id={sel} onSelect={setSel} /></aside>
    </div>
  );
}
