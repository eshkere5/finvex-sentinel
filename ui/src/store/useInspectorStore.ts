import { create } from 'zustand';

export type InspectorEntry =
  | { type: 'verdict'; id: string }
  | { type: 'agent'; id: string }
  | { type: 'rule'; id: string; fromVerdictId?: string }
  | { type: 'module'; id: string };               // id манифеста: 'guardrails', 'fact-check', ...

export const entryKey = (e: InspectorEntry): string => `${e.type}:${e.id}`;

interface InspectorState {
  stack: InspectorEntry[];
  mode: 'overlay' | 'push';
  navIds: string[];                                // порядок вердиктов в видимой таблице: для стрелок Up/Down
  open: (e: InspectorEntry) => void;               // новая цепочка: стек сбрасывается
  push: (e: InspectorEntry) => void;               // провал глубже, внизу остаётся «Назад»
  replaceTop: (e: InspectorEntry) => void;
  back: () => void;
  close: () => void;
  step: (delta: 1 | -1) => void;
  setNavIds: (ids: string[]) => void;
  setMode: (m: 'overlay' | 'push') => void;
}

export const useInspectorStore = create<InspectorState>()((set, get) => ({
  stack: [], mode: 'overlay', navIds: [],
  open: e => set({ stack: [e] }),
  push: e => set(s => (s.stack.length && entryKey(s.stack[s.stack.length - 1]) === entryKey(e) ? s : { stack: [...s.stack, e] })),
  replaceTop: e => set(s => ({ stack: s.stack.length ? [...s.stack.slice(0, -1), e] : [e] })),
  back: () => set(s => ({ stack: s.stack.slice(0, -1) })),
  close: () => set({ stack: [] }),
  step: delta => {
    const { stack, navIds } = get();
    const top = stack[stack.length - 1];
    if (!top || top.type !== 'verdict' || !navIds.length) return;
    const i = navIds.indexOf(top.id);
    const next = navIds[Math.min(navIds.length - 1, Math.max(0, (i < 0 ? 0 : i) + delta))];
    if (next && next !== top.id) get().replaceTop({ type: 'verdict', id: next });
  },
  setNavIds: ids => set(s => (s.navIds.length === ids.length && s.navIds.every((v, i) => v === ids[i]) ? s : { navIds: ids })),
  setMode: mode => set({ mode }),
}));

/** Хук для компонентов: из открытой шторки вложенные сущности открываются поверх с кнопкой «Назад». */
export const useInspectorDrawer = () => {
  const open = useInspectorStore(s => s.open), push = useInspectorStore(s => s.push);
  const inside = useInspectorStore(s => s.stack.length > 0);
  const go = inside ? push : open;
  return {
    openVerdict: (id: string) => open({ type: 'verdict', id }),
    openAgent: (id: string) => go({ type: 'agent', id }),
    openRule: (id: string, fromVerdictId?: string) => go({ type: 'rule', id, fromVerdictId }),
    openModule: (id: string) => go({ type: 'module', id }),
    close: useInspectorStore.getState().close,
  };
};
