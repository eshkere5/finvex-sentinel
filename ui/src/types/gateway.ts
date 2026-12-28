/** Типы ответов бэкенда Finvex (сверены с finvex/gateway/models.py, finvex/web/server.py, sandbox.py, verify.py, settings.py). */

export interface GwIntent {
  client_id: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  order_type: 'market' | 'limit';
  limit_price: number | null;
  rationale: string;
  confidence: number | null;
  sources: string[];
  task_id?: string;
  action_id?: string;
  mandate_id?: string;
  idempotency_key?: string;
  claims?: Array<{ symbol: string; metric: string; value: number }>;
  action?: string;
}

export type MandateStatus = 'draft' | 'active' | 'revoked' | 'expired';
export type MandateDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export interface MandateWindow { days: MandateDay[]; from: string; to: string }
export type MandateConditionKind = 'price' | 'rsi14' | 'volatility_20d_pct' | 'change_1d_pct' | 'adx' | 'spread_pct';
export type MandateConditionOp = 'gte' | 'lte' | 'between';
export interface MandateCondition {
  kind: MandateConditionKind;
  op: MandateConditionOp;
  value: number;
  value2?: number;
  side: 'buy' | 'sell' | 'any';
}
export interface MandateStructure {
  symbols: string[];
  sides: Array<'buy' | 'sell'>;
  allowed_actions: string[];
  max_quantity: number | null;
  max_notional: number | null;
  max_orders_per_day: number | null;
  valid_from: string | null;
  valid_until: string | null;
  agents: string[];
  require_approval: boolean;
  /** operator — решает оператор, auto — платформа согласует сама. */
  approval_mode?: 'operator' | 'auto';
  windows: MandateWindow[];
  conditions: MandateCondition[];
  /** Пусто или null: не ограничено. */
  order_types?: Array<'market' | 'limit'> | null;
  max_position_pct?: number | null;
  max_daily_notional?: number | null;
  min_interval_min?: number | null;
  min_confidence?: number | null;
  max_spread_pct?: number | null;
  blocked_regimes?: string[] | null;
}
export interface Mandate extends MandateStructure {
  id: string;
  owner: string;
  status: MandateStatus;
  version: number;
  created_at: string;
  updated_at: string;
  approved_by: string | null;
  approved_at: string | null;
  revoked_at: string | null;
  text: string;
  directive: string;
  directive_hash: string;
  structure_hash: string;
  /** Старый API отдавал хэш структуры как policy_hash; читаем для совместимости. */
  policy_hash?: string;
  /** Что уже израсходовано по активному мандату сегодня. */
  usage?: { spent_today: number | null; last_order_at: string | null; orders_today: number };
}
export interface ReplayResp {
  ok: boolean;
  status: string;
  verdict_id: string;
  data_snapshot_id?: string;
  policy_hash?: string;
  policy_version?: string;
  mandate_structure_hash?: string;
  directive_hash?: string;
  engine_version?: string;
  engine_version_match?: boolean;
  original_decision?: string;
  replay_decision?: string;
  matches?: boolean;
  reason?: string;
  codes?: string[];
  reasons?: string[];
}

export interface ChatTool { name: string; ok: boolean; detail?: string }
export interface ChatResp { answer: string; images: string[]; via?: 'agent' | 'analyst'; note?: string; tools?: ChatTool[] }
export interface AgentLite { id: string; name: string; kind: string; revoked: boolean; mode: 'shadow' | 'enforce' }

export interface LlmPreset { id: string; title: string; base_url: string; model_hint: string; needs_key: boolean; note: string }
export interface LlmPublic {
  provider: string;
  base_url: string;
  model: string;
  has_key: boolean;
  key_hint: string;
  source: 'env' | 'file' | 'none';
  needs_key: boolean;
}
export interface SettingsResp extends LlmPublic { providers: LlmPreset[] }
export interface CheckResp { ok: boolean; message: string }
export interface StateResp { demo: boolean; sandbox?: boolean; chat: boolean; chat_note: string; llm: LlmPublic; execution: { enabled: boolean } }

export interface AdapterRow { name: string; type: string | null; source: string; removable: boolean }
export interface AdaptersResp { market_data: AdapterRow[]; execution: { type: string; enabled: boolean } }
export interface LedgerResp { chain: { ok: boolean; broken_at?: number | null }; count: number; last_ts: string | null }

export interface ExecutionConnectionRow {
  provider: string;
  label: string;
  mode: 'testnet' | 'sandbox' | 'paper';
  venue: string;
  configured: boolean;
  enabled: boolean;
  key_hint: string;
  category: string;
  updated_at: string | null;
}
export interface ExecutionConnectionsResp {
  items: ExecutionConnectionRow[];
  execution: {
    enabled: boolean;
    provider: string | null;
    stage5_active: boolean;
    can_apply: boolean;
  };
}

/** Согласование: действие агента, замороженное до решения оператора. Контракт — contracts/RUNTIME_APPROVALS.md. */
export type ApprovalStatus = 'awaiting_approval' | 'approved' | 'denied' | 'expired' | 'executing' | 'executed' | 'failed' | 'unknown' | 'cancelled';
export type ApprovalStep = 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled'
  | 'blocked' | 'ready' | 'executing' | 'executed' | 'failed' | 'unknown';
export interface ApprovalLogEntry {
  task_id: string;
  approval_id: string;
  step: 'create' | 'approval' | 'execution' | 'reconcile';
  from: string | null;
  to: string;
  actor: string;
  ts: string;
  reason: string;
  action_id: string;
  params_hash: string;
  action_fingerprint: string;
  policy_hash: string;
  mandate_version: number | null;
  mandate_structure_hash: string;
  directive_hash: string;
  data_snapshot_id: string;
  fencing_token: number;
}
export interface Approval {
  task_id: string;
  approval_id: string;
  verdict_id: string | null;
  action_id: string;
  agent_id: string;
  mandate_id: string | null;
  mandate_version: number | null;
  params_hash: string;
  policy_hash: string;
  policy_version: string | null;
  mandate_structure_hash: string;
  directive_hash: string;
  data_snapshot_id: string;
  action_fingerprint: string;
  broker_idempotency_key: string;
  fencing_token: number;
  intent: GwIntent;
  status: ApprovalStatus;
  created_at: string;
  expires_at: string;
  approved_by: string | null;
  approved_at: string | null;
  consumed_at: string | null;
  lease_owner: string | null;
  lease_until: string | null;
  broker_ref: string | null;
  unknown_since: string | null;
  reason: string | null;
  steps: { approval: ApprovalStep; execution: ApprovalStep };
  log: ApprovalLogEntry[];
  ttl_s: number;
  lease_s: number;
  execution_note?: string;
  /** Исполнение было демонстрационным: заявка брокеру не уходила. */
  demo?: boolean;
  snapshot_state?: 'ok' | 'missing' | 'expired' | 'none';
  /** Почему согласование уже недействительно (сменился мандат/снимок/правила). */
  invalid_reason?: string;
  price_at_check?: number | null;
  price_now?: number | null;
  price_shift_pct?: number | null;
  price_adverse_pct?: number | null;
  price_tolerance_pct?: number;
  price_drift_applies?: boolean;
  reconciled_manual?: boolean;
}
export interface ApprovalsResp {
  items: Approval[];
  stats: { total: number; by_status: Record<string, number> };
  journal: { ok: boolean; checked: number; broken_at?: number };
  ttl_s: number;
  lease_s: number;
  /** Время сервера: в демо часы отличаются от настенных, остаток считается от него. */
  now: string;
}
