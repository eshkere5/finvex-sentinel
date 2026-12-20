/** Типы ответов бэкенда Finvex (сверены с finvex/gateway/models.py, finvex/web/server.py, sandbox.py, verify.py, settings.py). */

export type Decision = 'allow' | 'revise' | 'deny' | 'needs_approval';
export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';

export interface GwCheck {
  rule_id: string;
  name: string;
  status: CheckStatus;
  message: string;
  severity: 'block' | 'revise';
  suggested_quantity: number | null;
  retry_after: number | null;
}

/** Тайминги этапов, мс. Поле есть только у бэкенда из finvex_ui_refactor.zip; у исходного бэкенда его нет. */
export interface TimingMs {
  context?: number;
  agent?: number;
  data?: number;
  guard?: number;
  ledger?: number;
  gateway_total?: number;
  verify?: number;
}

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

export interface GwVerdict {
  id: string;
  ts: string;
  agent_id: string;
  agent_name: string;
  mode: string;
  decision: Decision;
  intent: GwIntent;
  checks: GwCheck[];
  reasons: string[];
  suggested_quantity: number | null;
  executed: boolean;
  execution_note: string;
  context: Record<string, unknown>;
  codes: string[];
  retry_after: number | null;
  agent_message: string;
  ledger_hash: string;
  mandate_hash?: string;
  policy_hash?: string;
  policy_version?: string;
  mandate_structure_hash?: string;
  directive_hash?: string;
  data_snapshot_id?: string;
  approval_id?: string;
  task_id?: string;
  timing_ms?: TimingMs;
}

export type MandateStatus = 'draft' | 'active' | 'revoked' | 'expired';
export type MandateDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export interface MandateWindow { days: MandateDay[]; from: string; to: string }
export type MandateConditionKind = 'price' | 'rsi14' | 'volatility_20d_pct';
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

export type SourceId = 'model' | 'custom_api' | 'agent' | 'http' | 'analyst';
export interface SandboxSource { id: SourceId; title: string; hint: string }
export interface SandboxPreset { id: string; name: string; prompt: string }
export interface SandboxAgent { id: string; name: string; kind: string }
export interface SandboxInfo { items: SandboxPreset[]; sources: SandboxSource[]; agents: SandboxAgent[]; has_key: boolean }

export interface SandboxRunResp {
  ok: boolean;
  preset: string;
  symbol: string;
  source: SourceId;
  model: Record<string, unknown> | null;
  verdict: GwVerdict | null;
  note: string;
  latency_ms: number;
  tokens: { prompt?: number; completion?: number };
  agent_id: string;
  raw?: string;
  timing_ms?: TimingMs;
}

export interface RulesCheckItem { title: string; decision: Decision; reasons: string[]; message: string }
export interface RulesCheckResp { ok: boolean; symbol: string; items: RulesCheckItem[]; note: string }

export type VerifyStatus = 'confirmed' | 'mismatch' | 'stale' | 'unknown';
export interface VerifyRow {
  symbol: string;
  metric: string | null;
  label?: string;
  claimed: number | string | null;
  actual?: number | null;
  status: VerifyStatus;
  note?: string;
}
export interface VerifyResp {
  verdict: 'ok' | 'warn' | 'fail' | 'empty';
  action: 'pass' | 'review' | 'revise';
  trust_score: number | null;
  agent_message: string;
  tolerance_pct: number;
  counts: Record<VerifyStatus, number>;
  results: VerifyRow[];
  checked_at: string;
  extracted: boolean;
  timing_ms?: TimingMs;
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
export interface StateResp { demo: boolean; chat: boolean; chat_note: string; llm: LlmPublic; execution: { enabled: boolean } }

export interface AdapterRow { name: string; type: string | null; source: string; removable: boolean }
export interface AdaptersResp { market_data: AdapterRow[]; execution: { type: string; enabled: boolean } }
export interface LedgerResp { chain: { ok: boolean; broken_at?: number | null }; count: number; last_ts: string | null }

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
