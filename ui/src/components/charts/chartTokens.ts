import { FONT_MONO, FONT_SANS, THEME } from '../../lib/theme';

/** Shared chart tokens. SVG/Canvas cannot resolve CSS variables, so this mirrors tokens.css. */
export const CHART = {
  surface: THEME.s1,
  grid: 'rgba(40, 53, 65, 0.82)',
  gridFaint: 'rgba(34, 44, 54, 0.55)',
  baseline: THEME.ink4,
  axis: THEME.ink3,
  crosshair: THEME.ink3,
  series: THEME.ink,
  price: THEME.priceLine,
  areaTop: 'rgba(92, 174, 237, 0.26)',
  areaBottom: 'rgba(92, 174, 237, 0.01)',
  seriesMuted: THEME.ink4,
  band: 'rgba(94, 172, 232, 0.14)',
  bandLine: 'rgba(159, 217, 255, 0.78)',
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
    case 'binance_spot':
      return 'Binance Spot';
    case 'kraken_spot':
      return 'Kraken Spot';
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
