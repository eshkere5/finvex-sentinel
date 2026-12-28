import type { Candle } from '../types/terminal';

export type LiveBar = Candle & { volume: number; event: number };
export type FeedState = 'waiting' | 'ws' | 'rest' | 'delayed';
export const intervals: Record<string, number> = { '15m': 15, '1h': 60, '4h': 240, '1d': 1440 };

export function subscription(venue: string, symbol: string, tf: string) {
  const minutes = intervals[tf];
  if (!minutes || !/^[A-Z0-9]{2,20}$/.test(symbol)) return null;
  if (venue === 'binance') return { url: 'wss://data-stream.binance.vision/ws/' + symbol.toLowerCase() + '@kline_' + tf };
  if (venue === 'bybit') return { url: 'wss://stream.bybit.com/v5/public/spot',
    message: { op: 'subscribe', args: ['kline.' + (minutes === 1440 ? 'D' : minutes) + '.' + symbol] } };
  if (venue === 'kraken' && symbol.endsWith('USD')) {
    const base = symbol.slice(0, -3);
    const pair = (base === 'XBT' ? 'BTC' : base === 'XDG' ? 'DOGE' : base) + '/USD';
    return { url: 'wss://ws.kraken.com/v2',
      message: { method: 'subscribe', params: { channel: 'ohlc', symbol: [pair], interval: minutes, snapshot: false } } };
  }
  return null;
}

export function decodeBar(raw: string, venue: string, symbol: string, tf: string, now = Date.now()): LiveBar | null {
  const spec = subscription(venue, symbol, tf);
  if (!spec || raw.length > 65536) return null;
  try {
    const msg = JSON.parse(raw);
    const k = venue === 'binance' ? msg.k : msg.data?.at(-1);
    if (!k) return null;
    const binance = venue === 'binance';
    if (binance && (msg.e !== 'kline' || k.s !== symbol || k.i !== tf)) return null;
    if (venue === 'bybit' && (msg.topic !== spec.message?.args?.[0] || String(k.interval) !== (tf === '1d' ? 'D' : String(intervals[tf])))) return null;
    if (venue === 'kraken' && (msg.channel !== 'ohlc' || msg.type !== 'update' ||
      k.symbol !== spec.message?.params?.symbol[0] || k.interval !== intervals[tf])) return null;
    const ms = binance ? k.t : venue === 'bybit' ? k.start : Date.parse(k.interval_begin);
    const event = binance ? msg.E : venue === 'bybit' ? msg.ts : now;
    const step = intervals[tf] * 60000;
    if (!Number.isSafeInteger(ms) || ms % step || ms > now || ms + step <= now ||
        !Number.isSafeInteger(event) || Math.abs(event - now) > 60000) return null;
    const fields = binance ? [k.o,k.h,k.l,k.c,k.v] : [k.open,k.high,k.low,k.close,k.volume];
    if (fields.some(v => !(typeof v === 'number' || typeof v === 'string' && v.trim()) || !Number.isFinite(+v))) return null;
    const [o,h,l,c,volume] = fields.map(Number);
    if (volume < 0 || l <= 0 || l > Math.min(o,c) || h < Math.max(o,c)) return null;
    return { t: ms / 1000, o,h,l,c,volume,event };
  } catch { return null; }
}

/** Open does not imply live. Only a verified update for the current candle changes the badge. */
export function watchMarket(venue: string, symbol: string, tf: string, onBar: (bar: LiveBar) => boolean,
                            status: (state: FeedState) => void) {
  const spec = subscription(venue, symbol, tf);
  if (!spec) { status(venue === 'moex' ? 'delayed' : 'rest'); return; }
  let stopped = false, attempts = 0, retry = 0, timer = 0, last = 0, lastEvent = 0;
  let socket: WebSocket | undefined;
  const reconnect = () => {
    clearInterval(timer);
    if (stopped) return;
    status('rest');
    retry = window.setTimeout(connect, Math.min(60000, 1500 * 2 ** attempts++) + Math.random() * 500);
  };
  function connect() {
    if (stopped || !spec) return;
    try { socket = new WebSocket(spec.url); } catch { reconnect(); return; }
    const ws = socket;
    last = Date.now();
    ws.onopen = () => { if (!stopped && spec.message) ws.send(JSON.stringify(spec.message)); };
    ws.onmessage = e => {
      if (stopped || typeof e.data !== 'string') return;
      const bar = decodeBar(e.data, venue, symbol, tf);
      if (bar && bar.event >= lastEvent && onBar(bar)) {
        last = Date.now(); lastEvent = bar.event; attempts = 0;
        status('ws');
      }
    };
    ws.onclose = reconnect;
    ws.onerror = () => ws.close();
    timer = window.setInterval(() => {
      if (Date.now() - last > 45000) { status('rest'); ws.close(); }
      else if (venue === 'bybit' && ws.readyState === WebSocket.OPEN) ws.send('{"op":"ping"}');
    }, 15000);
  }
  status('waiting');
  connect();
  return () => { stopped = true; clearInterval(timer); clearTimeout(retry); socket?.close(); };
}
