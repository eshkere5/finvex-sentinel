import { create } from 'zustand';

export type DiagId = 'llm' | 'data' | 'ledger';
export type DiagStatus = 'idle' | 'running' | 'ok' | 'fail';
export interface DiagResult { status: DiagStatus; ms: number | null; message: string }
export interface DiagLine { id: number; ts: number; level: 'INFO' | 'OK' | 'FAIL'; text: string }

interface DiagState {
  results: Record<DiagId, DiagResult>;
  log: DiagLine[];
  seq: number;
  busy: boolean;
  setResult: (id: DiagId, r: DiagResult) => void;
  push: (level: DiagLine['level'], text: string) => void;
  setBusy: (b: boolean) => void;
  clearLog: () => void;
}

const idle = (): DiagResult => ({ status: 'idle', ms: null, message: 'не проверялось' });

export const useDiagStore = create<DiagState>()((set) => ({
  results: { llm: idle(), data: idle(), ledger: idle() },
  log: [],
  seq: 1,
  busy: false,
  setResult: (id, r) => set(s => ({ results: { ...s.results, [id]: r } })),
  push: (level, text) => set(s => ({ log: [...s.log, { id: s.seq, ts: Date.now(), level, text }].slice(-120), seq: s.seq + 1 })),
  setBusy: busy => set({ busy }),
  clearLog: () => set({ log: [], seq: 1 }),
}));
