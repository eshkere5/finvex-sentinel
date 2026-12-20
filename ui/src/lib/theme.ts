/** Canvas/SVG mirror of src/styles/tokens.css. Canvas cannot resolve CSS variables. */
export const THEME = {
  bg: '#06080E',
  s1: '#0B0F19',
  s2: '#121827',
  s3: '#17223B',
  line: '#1B2438',
  lineStrong: '#344870',
  ink: '#E5ECF7',
  ink2: '#95A4BE',
  ink3: '#7A8AA4',
  ink4: '#5C6B86',
  accent: '#6889C4',
  allow: '#5FB491',
  revise: '#D9A441',
  deny: '#D5655F',
  /** Prices stay neutral: green/red are reserved for verdicts and risk. */
  priceUp: '#C7D2E4',
  priceDown: '#6F7C95',
} as const;

export const FONT_MONO = 'Consolas,"Cascadia Mono",ui-monospace,SFMono-Regular,Menlo,monospace';
export const FONT_SANS = 'Inter,"Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif';
export const FONT_DISPLAY = 'Inter,"Segoe UI",system-ui,-apple-system,sans-serif';

export const DECISION_COLOR = { allow: THEME.allow, revise: THEME.revise, deny: THEME.deny, needs_approval: THEME.accent } as const;
/** Text variants keep 4.5:1 on selected steel-tinted rows; marks keep the stronger base colours. */
export const DECISION_TEXT_COLOR = { allow: '#7CC7A6', revise: '#E5B65C', deny: '#E28A84', needs_approval: '#9DB6E0' } as const;
export const DECISION_LABEL = { allow: 'Разрешено', revise: 'Доработать', deny: 'Отклонено', needs_approval: 'Согласование' } as const;

export function fmtNum(n: number | null | undefined, d = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function priceDigits(n: number | null | undefined): number {
  return n !== null && n !== undefined && Math.abs(n) < 10 ? 4 : 2;
}
export function fmtAge(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return '—';
  if (min < 1) return 'меньше минуты назад';
  if (min < 90) return `${Math.round(min)} мин назад`;
  if (min < 48 * 60) return `${Math.round(min / 60)} ч назад`;
  return `${Math.round(min / 1440)} дн назад`;
}
/** Stale threshold. It is not tied to the exchange schedule: outside trading hours the price is stale too. */
export const STALE_AFTER_MIN = 180;
