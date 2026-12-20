import { create } from 'zustand';
import type {
  AssetRange,
  AssetStatus,
  AssetResp,
  Candle,
  ChartMode,
  IntentPoint,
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

function parseIsoSec(iso: string): number | null {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t / 1000 : null;
}

const CRYPTO_RE = /^(BTC|ETH|SOL|XRP|DOGE|TON)(USDT|USDC|USD)?$|(USDT|USDC|PERP)$/;

/** Подбирает биржу по тикеру: крипто-пары идут на Bybit, остальное на MOEX. */
function guessExchange(symbol: string): string {
  return CRYPTO_RE.test(symbol) ? 'bybit' : 'moex';
}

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
  lastId: number;
  snapAt: number;

  asset: AssetResp | null;
  assetError: string | null;
  assetStatus: AssetStatus;
  reloadNonce: number;
  candles: Candle[];
  context: MarketContextResp | null;

  tick: TerminalTick | null;
  markers: TerminalMarker[];
  levels: TerminalLevel[];
  intents: IntentPoint[];
  modules: TerminalModule[];
  logs: TerminalLogLine[];
  stats: TerminalStats | null;
  pulse: RoutePulse | null;

  setSymbol: (symbol: string) => void;
  setExchange: (exchange: string) => void;
  setRange: (range: AssetRange) => void;
  setMode: (mode: ChartMode) => void;
  toggleOnlyThis: () => void;
  setStatus: (status: StreamStatus) => void;
  reloadAsset: () => void;
  setAsset: (asset: AssetResp | null, error: string | null) => void;
  setContext: (ctx: MarketContextResp | null) => void;
  applySnapshot: (snap: TerminalSnapResp) => void;
  applyTick: (payload: StreamTickPayload) => void;
  pushVerdict: (id: number, ts: number, v: StreamVerdictData) => void;
  pushGenericEvent: (kind: 'verify' | 'module', id: number, ts: number, data: StreamGenericData) => void;
}

const DEC_COLOR = { allow: THEME.allow, revise: THEME.revise, deny: THEME.deny, needs_approval: THEME.accent } as const;

/** Поля, принадлежащие конкретному активу: не переживают смену тикера. */
const RESET_ASSET = {
  asset: null,
  assetError: null,
  assetStatus: 'loading' as AssetStatus,
  candles: [] as Candle[],
  context: null,
  tick: null,
  markers: [] as TerminalMarker[],
  levels: [] as TerminalLevel[],
};

export const useTerminalStore = create<TerminalState>((set, get) => ({
  symbol: 'SBER',
  exchange: 'moex',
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

  tick: null,
  markers: [],
  levels: [],
  intents: [],
  modules: [],
  logs: [],
  stats: null,
  pulse: null,

  // Смена тикера/биржи/периода сразу сбрасывает данные прошлого актива.
  setSymbol: symbol => {
    const clean = symbol.trim().toUpperCase();
    if (!/^[A-Z0-9._-]{1,20}$/.test(clean) || clean === get().symbol) return;
    set({ ...RESET_ASSET, symbol: clean, exchange: guessExchange(clean) });
  },
  setExchange: exchange => {
    if (exchange === get().exchange) return;
    set({ ...RESET_ASSET, exchange });
  },
  setRange: range => {
    if (range === get().range) return;
    set({ range, asset: null, assetError: null, assetStatus: 'loading', candles: [] });
  },
  setMode: mode => set({ mode }),
  toggleOnlyThis: () => set(s => ({ onlyThis: !s.onlyThis })),
  setStatus: status => set({ status }),
  reloadAsset: () => set(s => ({ assetStatus: 'loading', assetError: null, reloadNonce: s.reloadNonce + 1 })),

  setAsset: (asset, error) => {
    if (!asset) {
      set({ asset: null, assetError: error ?? 'нет данных', assetStatus: 'error' });
      return;
    }
    const candles: Candle[] = [];
    for (const c of asset.candles) {
      const t = parseIsoSec(c[0]);
      if (t !== null) candles.push({ t, o: c[1], h: c[2], l: c[3], c: c[4] });
    }
    set({ asset, assetError: null, assetStatus: candles.length ? 'ready' : 'empty', candles });
  },

  setContext: context => set({ context }),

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
