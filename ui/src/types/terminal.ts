export type AssetRange = '1d' | '1w' | '1m' | '3m' | '1y';
export type ChartMode = 'line' | 'candles';
export type AssetStatus = 'loading' | 'ready' | 'empty' | 'error';
export type StreamStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
export type DecisionKind = 'allow' | 'revise' | 'deny' | 'needs_approval';

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface AssetResp {
  symbol: string;
  timeframe: string;
  source: string;
  points: [string, number][];
  candles: [string, number, number, number, number][];
  first: number;
  last: number;
  high: number;
  low: number;
  volume: number;
  last_volume?: number;
  synthetic: boolean;
}

export interface ForecastZoneAgent {
  count: number;
  buy: number;
  sell: number;
  avg_confidence: number;
  bias: number;
  direction: -1 | 0 | 1;
  window?: string;
  evidence_only?: boolean;
  conflict?: boolean;
  by_agent?: { agent: string; buy: number; sell: number; weight: number; avg_confidence: number }[];
  recent?: { agent: string; side?: string; confidence?: number | null; decision?: string; ts?: string }[];
}

export interface ForecastZoneResp {
  status: string;
  error?: string;
  symbol?: string;
  timeframe?: string;
  last?: number;
  horizon?: number;
  target?: number;
  change?: number | null;
  up_probability?: number | null;
  down_probability?: number | null;
  probability_available?: boolean;
  generated_at?: string;
  as_of?: string;
  valid_until?: string;
  future_timestamps?: string[];
  stale?: boolean;
  model_version?: string;
  model?: string;
  samples?: number;
  source?: string;
  method?: string;
  advisory?: boolean;
  note?: string;
  agent?: ForecastZoneAgent;
  quantiles?: { q10: number[]; q50: number[]; q90: number[] };
  probability_path?: number[];
  paths?: number[][];
  grid?: { prices: number[]; cells: number[][]; bins: number; kind?: string } | null;
}

export interface MarketContextResp {
  symbol?: string;
  price?: number | null;
  price_time?: string | null;
  data_age_min?: number | null;
  regime?: string | null;
  trend?: string | null;
  volatility_20d_pct?: number | null;
  rsi14?: number | null;
  drawdown_60d_pct?: number | null;
  source?: string | null;
  [key: string]: unknown;
}

export interface TerminalTick {
  symbol: string;
  demo: boolean;
  price: number | null;
  price_time: string | null;
  data_age_min: number | null;
  error: string | null;
  /** Свежесть с учётом расписания биржи: вне сессии старая цена — норма. */
  session?: 'open' | 'closed' | '24h';
  session_open?: boolean;
  stale?: boolean;
  stale_after_min?: number;
  effective_age_min?: number | null;
  next_open?: string | null;
  freshness?: { session: string; session_open: boolean; stale: boolean; stale_after_min: number; effective_age_min: number | null; reason: string; next_open: string | null };
}

export interface TerminalMarker {
  id: string;
  ts: string;
  side: 'buy' | 'sell';
  price: number;
  decision: DecisionKind;
  quantity: number;
  agent: string;
}

export interface TerminalLevel {
  kind: string;
  price: number;
  label: string;
  source?: string;
}

export interface ModuleActivity {
  id?: string;
  last_ago_s: number | null;
  per_min: number;
  avg_ms: number | null;
  p95_ms?: number | null;
  calls_1h?: number;
  buckets?: number[];
}

export interface TerminalModule extends ModuleActivity {
  id: string;
  title: string;
  enabled: boolean;
  state: 'ACTIVE' | 'IDLE' | 'OFF';
}

export interface TerminalLogLine {
  id?: number;
  ts: number;
  level: 'DEFAULT' | 'WARNING' | 'ERROR' | string;
  module: string;
  tag: string;
  text: string;
}

export interface TerminalStats {
  window: number;
  allow: number;
  avg_confidence: number | null;
  agents: number;
}

export interface IntentPoint {
  t: number;
  d: DecisionKind;
  s: string;
}

export interface TerminalSnapResp {
  now: number;
  symbol: string;
  tick: TerminalTick;
  markers: TerminalMarker[];
  levels: TerminalLevel[];
  modules: TerminalModule[];
  logs: TerminalLogLine[];
  last_id: number;
  intents: [string, DecisionKind, string][];
  stats: TerminalStats;
}

export interface StreamTickPayload {
  ts: number;
  tick: TerminalTick;
  activity: Record<string, ModuleActivity>;
  enabled: Record<string, boolean>;
}

export interface StreamVerdictData {
  id: string;
  ts: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  decision: DecisionKind;
  agent?: string;
  agent_name?: string;
  price?: number | null;
  limit_price?: number | null;
  confidence?: number | null;
  timing_ms?: Record<string, number>;
  lines?: Omit<TerminalLogLine, 'id' | 'ts'>[];
}

export interface StreamEnvelope<T> {
  id: number;
  ts: number;
  kind: string;
  data: T;
}

export interface StreamGenericData {
  lines?: Omit<TerminalLogLine, 'id' | 'ts'>[];
}

export interface PublicAssetItem {
  symbol: string;
  name?: string;
  exchange?: string;
  price?: number | null;
  change_1d_pct?: number | null;
  /** Прежний псевдоним; backend отдаёт change_1d_pct. */
  change_pct?: number | null;
}
