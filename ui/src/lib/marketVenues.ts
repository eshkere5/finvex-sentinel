export const publicMarket = typeof document !== 'undefined' && document.querySelector('meta[name="finvex-public"]')?.getAttribute('content') === '1';
/** Инструменты тестового прогона и биржа, по свечам которой решал шлюз. Пусто, если прогона нет. */
export const replay = new Map((typeof document === 'undefined' ? '' : document.querySelector('meta[name="finvex-replay"]')?.getAttribute('content') ?? '')
  .split(',').map(s => s.split(':') as [string, string]).filter(s => s.length === 2));
export const VENUES = [
  { id: 'moex', name: 'MOEX' },
  { id: 'bybit', name: 'Bybit' },
  { id: 'binance', name: 'Binance' },
  { id: 'kraken', name: 'Kraken' },
] as const;

// Эти площадки подключены только к просмотру истории. У событий шлюза нет биржи.
export const chartOnly = (venue: string) => publicMarket || venue === 'binance' || venue === 'kraken';

/** Решения показываем только на свечах той биржи, по которой они приняты. */
export const hasDecisions = (venue: string, symbol: string) => !chartOnly(venue) || replay.get(symbol) === venue;

export function forecastInterval(venue: string, range: string) {
  if (!publicMarket) return ['1m', '3m', '1y'].includes(range) ? '1d' : '1h';
  if (range === '1d') return venue === 'moex' ? '' : '15m';
  if (range === '1m' && venue !== 'moex') return '4h';
  return ['3m', '1y'].includes(range) ? '1d' : '1h';
}

export function guessExchange(symbol: string): string {
  const tested = replay.get(symbol);
  if (tested) return tested;
  if (/^(BTC|ETH|SOL|XRP|DOGE|TON)(USDT|USDC)?$|(USDT|USDC|PERP)$/.test(symbol)) return 'bybit';
  if (/^[A-Z0-9]+USD$/.test(symbol)) return 'kraken';
  return 'moex';
}

export function typedVenue(symbol: string, current: string) {
  if (current === 'binance' && /US(DT|DC)$/.test(symbol)) return current;
  return guessExchange(symbol);
}

/** При смене площадки сохраняем совместимую пару. Предлагаемый тикер виден до выбора. */
export function symbolOnVenue(symbol: string, venue: string): string {
  if (!venue) return symbol;
  const inferred = guessExchange(symbol);
  if (venue === 'moex') return inferred === 'moex' ? symbol : 'SBER';
  if (venue === 'kraken') return inferred === 'kraken' ? symbol : 'XBTUSD';
  return /US(DT|DC)$/.test(symbol) ? symbol : 'BTCUSDT';
}
