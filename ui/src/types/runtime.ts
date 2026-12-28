interface LatchState {
  account_id: string;
  latched: boolean;
  reason: string;
  actor: string;
  rule_id?: string;
  updated_at?: string | null;
}

interface RuntimeReservation {
  reservation_id: string;
  status: string;
  symbol: string;
  side: string;
  quantity: string;
  notional: string;
  approval_id?: string | null;
  order_id?: string | null;
  expires_at?: string;
}

interface RuntimeOrder {
  order_id: string;
  status: string;
  symbol: string;
  side: string;
  quantity: string;
  filled_qty: string;
  broker_ref?: string | null;
}

interface RuntimeFinding {
  finding_id: string;
  kind: string;
  severity: string;
  symbol?: string | null;
  expected?: string | null;
  actual?: string | null;
  created_at?: string;
}

interface HangingReservation {
  reservation_id: string;
  kind: string;
  status: string;
  order_id?: string | null;
  order_status?: string | null;
}

export interface AssetRuntime {
  symbol: string;
  market: string;
  adapter: string;
  account_id: string;
  provider: string;
  currency: string;
  timezone: string;
  session_open: boolean;
  latch: LatchState;
  reservations: RuntimeReservation[];
  orders: RuntimeOrder[];
  findings: RuntimeFinding[];
  hanging: HangingReservation[];
  last_reconcile: { run_id?: string; findings: number; resolved_unknown: number } | null;
}

export interface ExternalAccount {
  venue: string;
  title: string;
  error: string | null;
  currency?: string;
  equity?: number;
  cash?: number;
  positions?: { symbol: string; quantity: number }[];
}

export interface ExternalOrder {
  client_order_id: string;
  venue_order_id: string;
  venue: string;
  symbol: string;
  side: 'buy' | 'sell';
  order_type: 'market' | 'limit';
  limit_price: number | null;
  quantity: number;
  filled_qty: number;
  filled_price: number;
  status: 'sending' | 'accepted' | 'partially_filled' | 'filled' | 'cancelled' | 'rejected' | 'not_sent' | 'unknown';
  verdict_id: string;
  ts: string;
  note: string;
}

/** Торговля на тестовой бирже: можно ли отправлять заявки, остановлена ли она и что посчитал автостоп. */
export interface VenueControl {
  can_trade: boolean;
  stopped: boolean;
  kill_switch: boolean;
  reason: string;
  actor: string;
  at: string | null;
  agents: string[];
  autostop: { venue: string; latched: boolean; reason: string; daily_pnl_pct: number | null; drawdown_pct: number | null }[];
}

export type PlanKind = 'buy' | 'sell' | 'corridor' | 'protect' | 'alert';
/** План по цене с графика. Следит за ним сервер Finvex, это не заявка на бирже. */
export interface PricePlan {
  id: string;
  kind: PlanKind;
  symbol: string;
  venue: string;
  quantity: number;
  entry: number | null;
  take: number | null;
  stop: number | null;
  repeat: boolean;
  phase: 'wait' | 'sending' | 'sent' | 'hold';
  status: 'active' | 'paused' | 'done' | 'cancelled' | 'expired' | 'failed';
  leg: string;
  approval_id: string;
  retry_at: string | null;
  held: number | null;
  entry_price: number | null;
  cycles: number;
  result: number;
  created_at: string;
  expires_at: string | null;
  note: string;
  /** Стоп, цель и срок, которые агент назвал в покупке. */
  agent?: string;
  until?: string | null;
  blocked?: string;
  events: { ts: string; level: string; text: string }[];
  price: number | null;
}

export interface RuntimeStatus {
  enabled: boolean;
  assets: AssetRuntime[];
  gate: { kill_switch: boolean; paused: boolean; agents_stopped: boolean };
  latch: LatchState[];
  external?: { accounts: ExternalAccount[]; orders: ExternalOrder[]; control?: VenueControl; plans?: PricePlan[] } | null;
}
