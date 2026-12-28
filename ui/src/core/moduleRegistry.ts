import { useMemo } from 'react';
import { create } from 'zustand';
import { api } from '../lib/api';

export type ModuleCategory = 'Данные' | 'Защита' | 'Проверка' | 'Аудит';
export type NavSection = 'terminal' | 'journal' | 'agents' | 'lab' | 'rules' | 'modules' | 'settings' | 'analytics' | 'mandates' | 'approvals' | 'runtime' | 'balance' | 'flow';

export interface NavItem { id: string; label: string; section: NavSection; tab?: string }

export interface ModuleManifest {
  id: string;
  serverId: string;                 // id модуля в бэкенде Finvex
  title: string;
  category: ModuleCategory;
  dependencies: string[];           // перекрывается значением requires с сервера после hydrate()
  apiEndpoints: string[];
  navItems: NavItem[];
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

export interface ModuleView {
  title: string; kind: 'cards' | 'table'; path: string; query?: Record<string, string>; rows?: string;
  items?: Array<{ key: string; title: string }>; columns?: Array<{ key: string; title: string }>;
}

/** Самостоятельный модуль: свой внутри Finvex или чужой по адресу. */
export interface ModuleService {
  id: string; title: string; version: string; summary: string; place: 'local' | 'remote'; url: string;
  state: 'ok' | 'off' | 'error' | 'checking'; error: string; views: ModuleView[];
}
interface Links { items: ModuleService[]; can_connect: boolean }

export const MANIFESTS: ModuleManifest[] = [
  { id: 'market-context', serverId: 'data', title: 'Контекст рынка', category: 'Данные', dependencies: [], apiEndpoints: ['GET /api/asset', 'GET /api/context', 'GET /gateway/v1/market'],
    navItems: [] },
  { id: 'flow', serverId: 'flow', title: 'Крупные сделки', category: 'Данные', dependencies: [], apiEndpoints: ['GET /api/flow', 'POST /api/flow/threshold', 'GET /gateway/v1/flow'],
    navItems: [{ id: 'flow', label: 'Крупные сделки', section: 'flow' }] },
  { id: 'analytics', serverId: 'analytics', title: 'Аналитика', category: 'Данные', dependencies: ['market-context'], apiEndpoints: ['GET /api/analytics', 'GET /api/tsfm'],
    navItems: [{ id: 'analytics', label: 'Аналитика', section: 'analytics' }] },
  { id: 'guardrails', serverId: 'guard', title: 'Защитный слой', category: 'Защита', dependencies: ['market-context'], apiEndpoints: ['POST /gateway/v1/propose', 'GET /api/verdicts', 'GET /api/rules', 'GET /api/balance'],
    navItems: [{ id: 'journal', label: 'Журнал', section: 'journal' }, { id: 'rules', label: 'Правила', section: 'rules' }, { id: 'agents', label: 'Агенты', section: 'agents' }, { id: 'balance', label: 'Баланс', section: 'balance' }] },
  { id: 'agent-hub', serverId: 'hub', title: 'Агент', category: 'Проверка', dependencies: ['guardrails'], apiEndpoints: ['POST /api/sandbox/run', 'POST /api/chat'],
    navItems: [] },
  { id: 'monitoring', serverId: 'monitor', title: 'Мониторинг', category: 'Аудит', dependencies: ['guardrails'], apiEndpoints: ['GET /api/monitor'],
    navItems: [] },
  { id: 'audit-chain', serverId: 'ledger', title: 'Журнал SHA-256', category: 'Аудит', dependencies: ['guardrails'], apiEndpoints: ['GET /api/ledger'],
    navItems: [] },
  { id: 'compliance', serverId: 'comply', title: 'Комплаенс-отчёт', category: 'Аудит', dependencies: ['audit-chain'], apiEndpoints: ['GET /api/comply'],
    navItems: [] },
  { id: 'mandates', serverId: 'mandate', title: 'Мандаты', category: 'Защита', dependencies: ['guardrails'],
    apiEndpoints: ['GET /api/mandates', 'POST /api/mandates', 'PATCH /api/mandates', 'GET /api/runtime', 'POST /api/runtime/stop-all', 'POST /api/plans'],
    navItems: [{ id: 'mandates', label: 'Мандаты', section: 'mandates' }, { id: 'approvals', label: 'Согласования', section: 'approvals' }, { id: 'runtime', label: 'Контур исполнения', section: 'runtime' }] },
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
  services: ModuleService[];
  canLink: boolean;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  hydrate: (items: ServerModule[]) => void;
  load: () => Promise<void>;
  toggle: (id: string, next: boolean) => Promise<{ ok: boolean; reason?: string }>;
  link: (url: string, key: string) => Promise<void>;
  unlink: (id: string) => Promise<void>;
}

const initial: Record<string, ModuleManifest> = Object.fromEntries(MANIFESTS.map(m => [m.id, m]));

const takeLinks = (r: Links) => ({ services: Array.isArray(r.items) ? r.items.filter(m => Array.isArray(m.views)) : [], canLink: !!r.can_connect });

export const useModuleRegistry = create<RegistryState>()((set, get) => ({
  manifests: initial, enabled: {}, server: {}, services: [], canLink: false, status: 'idle', error: null,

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
    const links = api<Links>('/api/module-links').then(takeLinks).then(set, () => undefined);   // без внешних модулей свои разделы работают
    try { const [r] = await Promise.all([api<{ items: ServerModule[] }>('/api/modules'), links]); get().hydrate(r.items); }
    catch (e) { set({ status: 'error', error: (e as Error).message }); }
  },

  link: async (url, key) => set(takeLinks(await api<Links>('/api/module-links', { method: 'POST', body: { url, key } }))),
  unlink: async id => set(takeLinks(await api<Links>(`/api/module-links?id=${encodeURIComponent(id)}`, { method: 'DELETE' }))),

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

export function selectNavItems(g: Graph): ResolvedNav[] {
  const seen = new Set<string>();
  return Object.values(g.manifests).filter(m => g.enabled[m.id]).flatMap(m => m.navItems.map(n => ({ ...n, moduleId: m.id })))
    .filter(n => (seen.has(n.id) ? false : (seen.add(n.id), true)));
}

export function useNavItems(): ResolvedNav[] {
  const manifests = useModuleRegistry(s => s.manifests), enabled = useModuleRegistry(s => s.enabled);
  return useMemo(() => selectNavItems({ manifests, enabled }), [manifests, enabled]);
}

export function useModuleToggle(id: string) {
  const manifests = useModuleRegistry(s => s.manifests), enabled = useModuleRegistry(s => s.enabled), toggle = useModuleRegistry(s => s.toggle);
  return useMemo(() => {
    const on = !!enabled[id];
    return { on, blockedReason: toggleReason({ manifests, enabled }, id, !on), toggle: () => toggle(id, !on) };
  }, [manifests, enabled, id, toggle]);
}
