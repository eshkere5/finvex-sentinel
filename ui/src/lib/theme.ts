/** Canvas/SVG mirror of src/styles/tokens.css. Canvas cannot resolve CSS variables. */
export const THEME = {
  bg: '#050608',
  s1: '#0D1014',
  s2: '#151A21',
  s3: '#152737',
  line: '#222932',
  lineStrong: '#374656',
  ink: '#F1F5FA',
  ink2: '#A6B5C6',
  ink3: '#95A9BF',
  ink4: '#697F97',
  accent: '#6FC0F9',
  allow: '#5FB491',
  revise: '#D9A441',
  deny: '#D5655F',
  /** Prices stay neutral: green/red are reserved for verdicts and risk. */
  priceUp: '#C7D2E4',
  priceDown: '#6F7C95',
  priceLine: '#9FD9FF',
  averageFast: '#64C8DB',
  averageSlow: '#BAA0F5',
} as const;

export const FONT_MONO = 'Consolas,"Cascadia Mono",ui-monospace,SFMono-Regular,Menlo,monospace';
export const FONT_SANS = 'Inter,"Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif';

export const DECISION_COLOR = { allow: THEME.allow, revise: THEME.revise, deny: THEME.deny, needs_approval: THEME.accent } as const;
/** Text variants keep 4.5:1 on selected steel-tinted rows; marks keep the stronger base colours. */
export const DECISION_TEXT_COLOR = { allow: '#7CC7A6', revise: '#E5B65C', deny: '#E28A84', needs_approval: '#9DB6E0' } as const;
export const DECISION_LABEL = { allow: 'Разрешено', revise: 'Доработать', deny: 'Отклонено', needs_approval: 'Согласование' } as const;

export function fmtNum(n: number | null | undefined, d = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function priceDigits(n: number | null | undefined): number {
  const value = Math.abs(n ?? 0);
  if (value > 0 && value < 1) return Math.min(12, 4 - Math.floor(Math.log10(value)));
  return value < 10 && n != null ? 4 : 2;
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

export const REGIMES: Record<string, string> = {
  RANGE_BOUND: 'Боковое движение',
  BULL_TREND: 'Восходящий тренд',
  BEAR_TREND: 'Нисходящий тренд',
  HIGH_VOL_CHOP: 'Боковик с резкими колебаниями',
  RANGE_SQUEEZE: 'Сжатие диапазона',
  RECOVERY: 'Восстановление',
  CRASH: 'Обвал',
  RALLY_FRENZY: 'Бурный рост',
  TRANSITION: 'Смена режима',
};
