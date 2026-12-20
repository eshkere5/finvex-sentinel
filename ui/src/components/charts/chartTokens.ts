import { FONT_MONO, FONT_SANS, THEME } from '../../lib/theme';

/** Shared chart tokens. SVG/Canvas cannot resolve CSS variables, so this mirrors tokens.css. */
export const CHART = {
  surface: THEME.s1,
  grid: 'rgba(27, 36, 56, 0.88)',
  gridFaint: 'rgba(27, 36, 56, 0.46)',
  baseline: THEME.ink4,
  axis: THEME.ink3,
  crosshair: THEME.ink3,
  series: THEME.ink,
  seriesMuted: THEME.ink4,
  band: 'rgba(104, 137, 196, 0.12)',
  bandLine: 'rgba(169, 189, 220, 0.75)',
  hover: 'rgba(229, 236, 247, 0.04)',
  focus: THEME.accent,
  track: THEME.s2,
  font: FONT_MONO,
  fontSans: FONT_SANS,
  tick: 12,
  label: 12,
} as const;

/** Map the API's source id to what the interface can honestly call it. */
export function sourceLabel(source: string | null | undefined): string {
  if (!source) return 'источник не указан';
  switch (source) {
    case 'moex_iss':
      return 'MOEX ISS';
    case 'bybit_public':
      return 'Bybit';
    case 'ccxt':
      return 'Bybit · CCXT';
    case 'demo':
      return 'демо';
    case 'gateway':
      return 'шлюз';
    default:
      return source;
  }
}
