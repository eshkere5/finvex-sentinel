import { useMemo } from 'react';
import { create } from 'zustand';
import { api } from '../lib/api';

export type ModuleCategory = 'Данные' | 'Защита' | 'Проверка' | 'Аудит';
export type WidgetKey = 'pipeline' | 'verdict-feed' | 'module-health' | 'agent-flags' | 'chain-status';
export type NavSection = 'terminal' | 'journal' | 'agents' | 'lab' | 'rules' | 'modules' | 'settings' | 'analytics' | 'mandates' | 'approvals' | 'runtime' | 'scenario';

export interface NavItem { id: string; label: string; section: NavSection; tab?: string }
export interface DashboardWidget { id: string; key: WidgetKey; title: string; cols: 3 | 4 | 5 | 6 | 7 | 8 | 12; order: number }

export interface ModuleManifest {
  id: string;
  serverId: string;                 // id модуля в бэкенде Finvex
  title: string;
  category: ModuleCategory;
  dependencies: string[];           // перекрывается значением requires с сервера после hydrate()
  apiEndpoints: string[];
  navItems: NavItem[];
  dashboardWidgets: DashboardWidget[];
}

export interface ServerModule {
  id: string; title: string; enabled: boolean; requires: string[]; optional: string[];
  can_enable: boolean; can_disable: boolean; api: string[]; layer?: string; version?: string;
  stats?: {
    avg_ms: number | null; p95_ms: number | null; calls_1h: number; last_ago_s: number | null; per_min: number;
    buckets?: number[]; bucket_sec?: number; bucket_count?: number; window_sec?: number;
  } | null;
  health?: { state: 'idle' | 'active' | 'error'; last_call_ago_s: number | null; last_error: string | null; last_error_ago_s: number | null } | null;
}

export const MANIFESTS: ModuleManifest[] = [
  { id: 'market-context', serverId: 'data', title: 'Контекст рынка', category: 'Данные', dependencies: [], apiEndpoints: ['GET /api/asset', 'GET /api/context', 'GET /gateway/v1/market'],
    navItems: [], dashboardWidgets: [{ id: 'health-market-context', key: 'module-health', title: 'Контекст рынка', cols: 3, order: 30 }] },
  { id: 'analytics', serverId: 'analytics', title: 'Аналитика', category: 'Данные', dependencies: ['market-context'], apiEndpoints: ['GET /api/analytics', 'GET /api/tsfm'],
    navItems: [{ id: 'analytics', label: 'Аналитика', section: 'analytics' }], dashboardWidgets: [{ id: 'health-analytics', key: 'module-health', title: 'Аналитика', cols: 3, order: 31 }] },
  { id: 'guardrails', serverId: 'guard', title: 'Защитный слой', category: 'Защита', dependencies: ['market-context'], apiEndpoints: ['POST /gateway/v1/propose', 'GET /api/verdicts', 'GET /api/rules'],
    navItems: [{ id: 'journal', label: 'Журнал', section: 'journal' }, { id: 'rules', label: 'Правила', section: 'rules' }, { id: 'agents', label: 'Агенты', section: 'agents' }],
    dashboardWidgets: [
      { id: 'pipeline', key: 'pipeline', title: 'Путь решения', cols: 5, order: 10 },
      { id: 'verdict-feed', key: 'verdict-feed', title: 'Последние вердикты', cols: 7, order: 11 },
      { id: 'health-guardrails', key: 'module-health', title: 'Защитный слой', cols: 3, order: 32 }] },
  { id: 'fact-check', serverId: 'verify', title: 'Проверка фактов', category: 'Проверка', dependencies: ['market-context'], apiEndpoints: ['POST /api/verify', 'POST /gateway/v1/verify'],
    navItems: [], dashboardWidgets: [{ id: 'health-fact-check', key: 'module-health', title: 'Проверка фактов', cols: 3, order: 33 }] },
  { id: 'agent-hub', serverId: 'hub', title: 'Хаб агентов', category: 'Проверка', dependencies: ['guardrails'], apiEndpoints: ['POST /api/sandbox/run', 'POST /api/chat'],
    navItems: [], dashboardWidgets: [{ id: 'health-agent-hub', key: 'module-health', title: 'Хаб агентов', cols: 3, order: 34 }] },
  { id: 'monitoring', serverId: 'monitor', title: 'Мониторинг', category: 'Аудит', dependencies: ['guardrails'], apiEndpoints: ['GET /api/monitor'],
    navItems: [], dashboardWidgets: [{ id: 'agent-flags', key: 'agent-flags', title: 'Предупреждения по агентам', cols: 6, order: 20 }, { id: 'health-monitoring', key: 'module-health', title: 'Мониторинг', cols: 3, order: 35 }] },
  { id: 'audit-chain', serverId: 'ledger', title: 'Журнал SHA-256', category: 'Аудит', dependencies: ['guardrails'], apiEndpoints: ['GET /api/ledger'],
    navItems: [], dashboardWidgets: [{ id: 'chain-status', key: 'chain-status', title: 'Целостность журнала', cols: 6, order: 21 }, { id: 'health-audit-chain', key: 'module-health', title: 'Журнал', cols: 3, order: 36 }] },
  { id: 'compliance', serverId: 'comply', title: 'Комплаенс-отчёт', category: 'Аудит', dependencies: ['audit-chain'], apiEndpoints: ['GET /api/comply'],
    navItems: [], dashboardWidgets: [{ id: 'health-compliance', key: 'module-health', title: 'Отчёт', cols: 3, order: 37 }] },
  { id: 'mandates', serverId: 'mandate', title: 'Мандаты', category: 'Защита', dependencies: ['guardrails'],
    apiEndpoints: ['GET /api/mandates', 'POST /api/mandates', 'PATCH /api/mandates', 'GET /api/runtime', 'POST /api/runtime/stop-all'],
    navItems: [{ id: 'mandates', label: 'Мандаты', section: 'mandates' }, { id: 'approvals', label: 'Согласования', section: 'approvals' }, { id: 'runtime', label: 'Контур исполнения', section: 'runtime' }, { id: 'scenario', label: 'Сценарий', section: 'scenario' }],
    dashboardWidgets: [{ id: 'health-mandates', key: 'module-health', title: 'Мандаты', cols: 3, order: 38 }] },
];

type Graph = { manifests: Record<string, ModuleManifest>; enabled: Record<string, boolean> };

export const dependentsOf = (g: Graph, id: string): string[] => Object.values(g.manifests).filter(m => m.dependencies.includes(id)).map(m => m.id);
export const activeDependents = (g: Graph, id: string): string[] => dependentsOf(g, id).filter(d => g.enabled[d]);
export const missingDependencies = (g: Graph, id: string): string[] => (g.manifests[id]?.dependencies ?? []).filter(d => !g.enabled[d]);
const names = (g: Graph, ids: string[]) => ids.map(i => g.manifests[i]?.title ?? i).join(', ');

/** Причина, по которой переключение запрещено, либо null. Сервер проверяет то же самое повторно. */
export function toggleReason(g: Graph, id: string, next: boolean): string | null {
  if (!g.manifests[id]) return `Неизвестный модуль: ${id}`;
  if (next) { const miss = missingDependencies(g, id); return miss.length ? `Сначала включите: ${names(g, miss)}` : null; }
  const dep = activeDependents(g, id);
  return dep.length ? `Нельзя выключить: от модуля зависят включённые ${names(g, dep)}` : null;
}

interface RegistryState extends Graph {
  server: Record<string, ServerModule>;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  hydrate: (items: ServerModule[]) => void;
  load: () => Promise<void>;
  toggle: (id: string, next: boolean) => Promise<{ ok: boolean; reason?: string }>;
}

const initial: Record<string, ModuleManifest> = Object.fromEntries(MANIFESTS.map(m => [m.id, m]));

export const useModuleRegistry = create<RegistryState>()((set, get) => ({
  manifests: initial, enabled: {}, server: {}, status: 'idle', error: null,

  hydrate: items => {
    const byServer = new Map(MANIFESTS.map(m => [m.serverId, m.id]));
    const manifests: Record<string, ModuleManifest> = { ...get().manifests };
    const enabled: Record<string, boolean> = {};
    const server: Record<string, ServerModule> = {};
    for (const it of items) {
      const id = byServer.get(it.id);
      if (!id) continue;
      server[id] = it;
      enabled[id] = it.enabled;
      manifests[id] = { ...initial[id], dependencies: it.requires.map(r => byServer.get(r)).filter((x): x is string => !!x) };   // сервер главнее манифеста
    }
    set({ manifests, enabled, server, status: 'ready', error: null });
  },

  load: async () => {
    if (get().status === 'idle') set({ status: 'loading' });
    try { get().hydrate((await api<{ items: ServerModule[] }>('/api/modules')).items); }
    catch (e) { set({ status: 'error', error: (e as Error).message }); }
  },

  toggle: async (id, next) => {
    const reason = toggleReason(get(), id, next);
    if (reason) return { ok: false, reason };
    const prev = get().enabled[id];
    set(s => ({ enabled: { ...s.enabled, [id]: next } }));                     // оптимистично
    try {
      const r = await api<{ items: ServerModule[] }>('/api/modules', { method: 'PATCH', body: { id: get().manifests[id].serverId, enabled: next } });
      get().hydrate(r.items);
      return { ok: true };
    } catch (e) {
      set(s => ({ enabled: { ...s.enabled, [id]: prev } }));
      return { ok: false, reason: (e as Error).message };
    }
  },
}));

export interface ResolvedNav extends NavItem { moduleId: string }
export interface ResolvedWidget { widget: DashboardWidget; moduleId: string; enabled: boolean }

export function selectNavItems(g: Graph): ResolvedNav[] {
  const seen = new Set<string>();
  return Object.values(g.manifests).filter(m => g.enabled[m.id]).flatMap(m => m.navItems.map(n => ({ ...n, moduleId: m.id })))
    .filter(n => (seen.has(n.id) ? false : (seen.add(n.id), true)));
}

export function selectWidgets(g: Graph, includeDisabled: boolean): ResolvedWidget[] {
  return Object.values(g.manifests)
    .flatMap(m => m.dashboardWidgets.map(widget => ({ widget, moduleId: m.id, enabled: !!g.enabled[m.id] })))
    .filter(w => includeDisabled || w.enabled)
    .sort((a, b) => a.widget.order - b.widget.order);
}

export function useNavItems(): ResolvedNav[] {
  const manifests = useModuleRegistry(s => s.manifests), enabled = useModuleRegistry(s => s.enabled);
  return useMemo(() => selectNavItems({ manifests, enabled }), [manifests, enabled]);
}

export function useDashboardWidgets(includeDisabled = true): ResolvedWidget[] {
  const manifests = useModuleRegistry(s => s.manifests), enabled = useModuleRegistry(s => s.enabled);
  return useMemo(() => selectWidgets({ manifests, enabled }, includeDisabled), [manifests, enabled, includeDisabled]);
}

export function useModuleToggle(id: string) {
  const manifests = useModuleRegistry(s => s.manifests), enabled = useModuleRegistry(s => s.enabled), toggle = useModuleRegistry(s => s.toggle);
  return useMemo(() => {
    const on = !!enabled[id];
    return { on, blockedReason: toggleReason({ manifests, enabled }, id, !on), toggle: () => toggle(id, !on) };
  }, [manifests, enabled, id, toggle]);
}
