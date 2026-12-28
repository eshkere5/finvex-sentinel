import { guessExchange, publicMarket, replay } from '../lib/marketVenues';
import type { FeedState, LiveBar } from '../lib/marketStream';
import { normalizeBars, parseIsoSec } from '../lib/terminalSeries';
import { create } from 'zustand';
import type {
  AssetRange,
  AssetStatus,
  AssetResp,
  Candle,
  ChartMode,
  IntentPoint,
  ForecastZoneResp,
  MarketContextResp,
  StreamGenericData,
  StreamStatus,
  StreamTickPayload,
  StreamVerdictData,
  TerminalLevel,
  TerminalLogLine,
  TerminalMarker,
  TerminalModule,
  TerminalSnapResp,
  TerminalStats,
  TerminalTick,
} from '../types/terminal';

import { THEME } from '../lib/theme';

const MAX_BUFFER = 200;

export interface RoutePulse {
  kind: 'verdict' | 'verify' | 'module';
  color: string;
  ts: number;
}

interface TerminalState {
  symbol: string;
  exchange: string;
  range: AssetRange;
  mode: ChartMode;
  onlyThis: boolean;
  status: StreamStatus;
  feed: FeedState;
  received: number;
  mergeLive: (bar: LiveBar, step: number) => boolean;
  lastId: number;
  snapAt: number;

  asset: AssetResp | null;
  assetError: string | null;
  assetStatus: AssetStatus;
  reloadNonce: number;
  candles: Candle[];
  context: MarketContextResp | null;
  forecastZone: ForecastZoneResp | null;
  forecastError: string | null;
  forecastLoading: boolean;

  tick: TerminalTick | null;
  markers: TerminalMarker[];
  levels: TerminalLevel[];
  intents: IntentPoint[];
  modules: TerminalModule[];
  logs: TerminalLogLine[];
  stats: TerminalStats | null;
  pulse: RoutePulse | null;

  setSymbol: (symbol: string, venue?: string) => void;
  setRange: (range: AssetRange) => void;
  setMode: (mode: ChartMode) => void;
  toggleOnlyThis: () => void;
  setStatus: (status: StreamStatus) => void;
  reloadAsset: () => void;
  setAsset: (asset: AssetResp | null, error: string | null) => void;
  setContext: (ctx: MarketContextResp | null) => void;
  setForecastZone: (forecast: ForecastZoneResp | null, error: string | null) => void;
  setForecastLoading: (loading: boolean) => void;
  applySnapshot: (snap: TerminalSnapResp) => void;
  applyTick: (payload: StreamTickPayload) => void;
  pushVerdict: (id: number, ts: number, v: StreamVerdictData) => void;
  pushGenericEvent: (kind: 'verify' | 'module', id: number, ts: number, data: StreamGenericData) => void;
}

const DEC_COLOR = { allow: THEME.allow, revise: THEME.revise, deny: THEME.deny, needs_approval: THEME.accent } as const;

/** Поля, принадлежащие конкретному активу: не переживают смену тикера. */
const RESET_ASSET = {
  feed: 'waiting' as FeedState, received: 0,
  asset: null,
  assetError: null,
  assetStatus: 'loading' as AssetStatus,
  candles: [] as Candle[],
  context: null,
  forecastZone: null,
  forecastError: null,
  forecastLoading: true,
  tick: null,
  markers: [] as TerminalMarker[],
  levels: [] as TerminalLevel[],
};

const [first] = replay;

export const useTerminalStore = create<TerminalState>((set, get) => ({
  symbol: first?.[0] ?? (publicMarket ? 'XBTUSD' : 'SBER'),
  exchange: first?.[1] ?? (publicMarket ? 'kraken' : 'moex'),
  feed: 'waiting', received: 0,
  range: '1w',
  mode: 'line',
  onlyThis: true,     // нижняя панель по умолчанию привязана к выбранному инструменту
  status: 'connecting',
  lastId: 0,
  snapAt: Date.now(),

  asset: null,
  assetError: null,
  assetStatus: 'loading',
  reloadNonce: 0,
  candles: [],
  context: null,
  forecastZone: null,
  forecastError: null,
  forecastLoading: true,

  tick: null,
  markers: [],
  levels: [],
  intents: [],
  modules: [],
  logs: [],
  stats: null,
  pulse: null,

  // Смена тикера/биржи/периода сразу сбрасывает данные прошлого актива.
  setSymbol: (symbol, venue) => {
    const clean = symbol.trim().toUpperCase();
    const exchange = venue ?? (clean === get().symbol ? get().exchange : guessExchange(clean));
    if (!/^[A-Z0-9][A-Z0-9._-]{0,19}$/.test(clean) || (clean === get().symbol && exchange === get().exchange)) return;
    set({ ...RESET_ASSET, symbol: clean, exchange });
  },
  setRange: range => {
    if (range === get().range) return;
    set({ range, asset: null, assetError: null, assetStatus: 'loading', candles: [],
      forecastZone: null, forecastError: null, forecastLoading: true, received: 0, feed: 'waiting' });
  },
  setMode: mode => set({ mode }),
  toggleOnlyThis: () => set(s => ({ onlyThis: !s.onlyThis })),
  setStatus: status => set({ status }),
  reloadAsset: () => set(s => ({ assetStatus: 'loading', assetError: null, reloadNonce: s.reloadNonce + 1 })),

  mergeLive: (bar, step) => {
    const { candles, asset } = get();
    const last = candles.at(-1);
    if (!asset || asset.synthetic || !last || bar.t < last.t || bar.t > last.t + step) return false;
    const same = bar.t === last.t;
    if (same && (bar.volume < (asset.last_volume ?? 0) || bar.h < last.h || bar.l > last.l)) return false;
    const volume = asset.volume + bar.volume - (same ? asset.last_volume ?? 0 : 0);
    const next = same ? [...candles.slice(0, -1), bar] : [...candles, bar];
    set({ candles: next, received: Date.now(), assetStatus: 'ready', assetError: null,
      asset: { ...asset, last: bar.c, high: Math.max(bar.h,asset.high), low: Math.min(bar.l,asset.low),
        volume, last_volume: bar.volume } });
    return true;
  },

  setAsset: (asset, error) => {
    const previous = get().asset;
    if (previous && !previous.synthetic && asset?.synthetic && get().candles.length) {
      set({ assetError: 'Биржа не ответила. Сохранена последняя рыночная выборка.', assetStatus: 'ready' });
      return;
    }
    const candles = asset && asset.symbol === get().symbol ? normalizeBars(asset) : [];
    const invalid = asset && (asset.symbol !== get().symbol || asset.candles.length > 0 && !candles.length);
    if (!asset || invalid || (!candles.length && get().candles.length)) {
      if (get().candles.length) {
        set({ assetError: error ?? 'не удалось обновить свечи', assetStatus: 'ready' });
        return;
      }
      set({ asset: null, assetError: invalid ? 'Источник вернул некорректные свечи' : error ?? 'нет данных', assetStatus: 'error' });
      return;
    }
    if (publicMarket && previous && get().candles.length && candles.length) {
      const live = get().candles.at(-1)!;
      const end = candles.at(-1)!;
      if (end.t < live.t) return;
      if (end.t === live.t && ((asset.last_volume ?? 0) < (previous.last_volume ?? 0) ||
         (get().feed === 'ws' && asset.last_volume === previous.last_volume))) {
        candles[candles.length - 1] = live;
        asset = { ...asset, last: live.c, volume: asset.volume - (asset.last_volume ?? 0) + (previous.last_volume ?? 0),
          last_volume: previous.last_volume, high: Math.max(asset.high,live.h), low: Math.min(asset.low,live.l) };
      }
    }
    set({ asset, assetError: null, assetStatus: candles.length ? 'ready' : 'empty', candles,
      received: get().feed === 'ws' ? get().received : Date.now() });
  },

  setContext: context => set({ context }),

  setForecastZone: (forecastZone, forecastError) => {
    const current = get().symbol;
    if (forecastZone && forecastZone.symbol && forecastZone.symbol !== current) return;
    set({ forecastZone, forecastError, forecastLoading: false });
  },
  setForecastLoading: forecastLoading => set({ forecastLoading }),

  applySnapshot: snap => {
    if (snap.symbol && snap.symbol !== get().symbol) return;
    const intents: IntentPoint[] = [];
    for (const [ts, d, sym] of snap.intents) {
      const t = parseIsoSec(ts);
      if (t !== null) intents.push({ t, d, s: sym });
    }
    set(s => ({
      tick: snap.tick,
      markers: snap.markers.slice(-MAX_BUFFER),
      levels: snap.levels,
      modules: snap.modules,
      logs: snap.logs.slice(-MAX_BUFFER),
      intents: intents.slice(-MAX_BUFFER),
      stats: snap.stats,
      lastId: Math.max(s.lastId, snap.last_id),
      snapAt: Date.now(),
    }));
  },

  applyTick: payload =>
    set(s => {
      if (payload.tick.symbol && payload.tick.symbol !== s.symbol) return {};
      const modules = s.modules.map(m => {
        const act = payload.activity[m.id];
        const enabled = payload.enabled[m.id] !== undefined ? payload.enabled[m.id] : m.enabled;
        const state: TerminalModule['state'] = !enabled
          ? 'OFF'
          : (act?.per_min ?? m.per_min ?? 0) > 0
            ? 'ACTIVE'
            : 'IDLE';
        return { ...m, ...(act ?? {}), enabled, state };
      });
      return { tick: payload.tick, modules, snapAt: Date.now() };
    }),

  pushVerdict: (id, ts, v) =>
    set(s => {
      const addedLogs: TerminalLogLine[] = (v.lines ?? []).map(l => ({ ...l, id, ts }));
      const nextLogs = addedLogs.length ? [...s.logs, ...addedLogs].slice(-MAX_BUFFER) : s.logs;

      const tSec = parseIsoSec(v.ts) ?? ts;
      const nextIntents = [...s.intents, { t: tSec, d: v.decision, s: v.symbol }].slice(-MAX_BUFFER);

      let nextMarkers = s.markers;
      if (v.symbol === s.symbol) {
        const px = v.limit_price ?? v.price ?? null;
        // SSE может повторить вердикт после переподключения — маркер добавляем один раз.
        if (px !== null && !s.markers.some(m => m.id === v.id)) {
          nextMarkers = [
            ...s.markers,
            {
              id: v.id,
              ts: v.ts,
              side: v.side,
              price: px,
              decision: v.decision,
              quantity: v.quantity,
              agent: v.agent_name ?? v.agent ?? 'агент',
            },
          ].slice(-MAX_BUFFER);
        }
      }

      const prevStats = s.stats ?? { window: 0, allow: 0, avg_confidence: null, agents: 0 };
      const nextWindow = Math.min(50, prevStats.window + 1);
      const nextAllow = Math.min(nextWindow, prevStats.allow + (v.decision === 'allow' ? 1 : 0));

      return {
        lastId: Math.max(s.lastId, id),
        logs: nextLogs,
        intents: nextIntents,
        markers: nextMarkers,
        stats: { ...prevStats, window: nextWindow, allow: nextAllow },
        pulse: { kind: 'verdict', color: DEC_COLOR[v.decision], ts: Date.now() },
      };
    }),

  pushGenericEvent: (kind, id, ts, data) =>
    set(s => {
      const addedLogs: TerminalLogLine[] = (data.lines ?? []).map(l => ({ ...l, id, ts }));
      return {
        lastId: Math.max(s.lastId, id),
        logs: addedLogs.length ? [...s.logs, ...addedLogs].slice(-MAX_BUFFER) : s.logs,
        pulse: { kind, color: kind === 'verify' ? THEME.accent : THEME.ink3, ts: Date.now() },
      };
    }),
}));
