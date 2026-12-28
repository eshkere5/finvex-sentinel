import type { Verdict } from './types';

export const DEC = {
  allow: ['Разрешено', 'text-allow bg-allow/10 border-allow/30'],
  revise: ['Доработать', 'text-revise bg-revise/10 border-revise/30'],
  deny: ['Отклонено', 'text-deny bg-deny/10 border-deny/30'],
  needs_approval: ['Согласование', 'text-steel-300 bg-steel-soft border-steel/40'],
} as const;

export const MONO = 'font-mono tabular-nums';

export const quantity = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 12 });
export const fmt = (n: number | null | undefined, d = 2): string =>
  n == null || !Number.isFinite(n) ? '—' : n.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });

export const Pill = ({ d }: { d: Verdict['decision'] }) => (
  <span className={`inline-block rounded-md border px-2 py-0.5 text-xs font-semibold ${DEC[d][1]}`}>{DEC[d][0]}</span>
);
