export type FlowSide = 'buy' | 'sell';

export interface FlowEvent {
  id: number; t: number; side: FlowSide; value: number; qty: number; price: number; price_from: number; fills: number;
  move: number; after_1m: number | null; after_5m: number | null;
}
export interface FlowWindow {
  minutes: number; covered: number; buy: number; sell: number; trades: number; buy_share: number | null;
  big_buy: number; big_sell: number; small_buy: number; small_sell: number;
}
export interface FlowWall { side: FlowSide; price: number; value: number; since: number; dist: number | null; traded: number }
export interface FlowWallEnded { side: FlowSide; price: number; value: number; since: number; ended: number; near: number; traded: number; outcome: 'filled' | 'pulled' }
export interface FlowMinute { t: number; price: number | null; total: number; buy: number | null; big_buy: number; big_sell: number }
export interface FlowSeries { side: FlowSide; qty: number; n: number; value: number; interval_ms: number; since: number; last: number }
export interface FlowTracked { venue: string; symbol: string; state: string }

export interface FlowView {
  venue: string; symbol: string; state: 'connecting' | 'live' | 'stale' | 'error' | 'unsupported'; tracked: FlowTracked[];
  error?: string; book_error?: string; now?: number; price?: number | null; last_t?: number; since?: number;
  threshold?: number | null; threshold_auto?: number | null; threshold_user?: number | null;
  windows?: FlowWindow[]; activity?: number | null; events?: FlowEvent[];
  effect?: { n: number; enough: boolean; move?: number; after_1m?: number; after_5m?: number; followed_pct?: number };
  walls?: FlowWall[]; walls_ended?: FlowWallEnded[]; walls_outcome?: { n: number; pulled_pct: number } | null; book_band?: number | null;
  series?: FlowSeries[]; minutes?: FlowMinute[]; gaps?: [number, number][];
}
