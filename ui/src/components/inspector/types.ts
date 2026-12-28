export interface Check {
  rule_id?: string;
  name?: string;
  status: 'pass' | 'warn' | 'fail' | 'skip';
  message?: string;
}

export interface Verdict {
  id: string;
  ts: string;
  agent_id: string;
  agent_name: string;
  mode: string;
  decision: 'allow' | 'revise' | 'deny' | 'needs_approval';
  reasons: string[];
  codes?: string[];
  checks?: Check[];
  ledger_hash?: string;
  agent_message?: string;
  mandate_hash?: string;
  policy_hash?: string;
  policy_version?: string;
  mandate_structure_hash?: string;
  directive_hash?: string;
  data_snapshot_id?: string;
  approval_id?: string;
  reservation_id?: string;
  executed?: boolean;
  execution_note?: string;
  task_id?: string;
  intent: {
    symbol: string;
    side: 'buy' | 'sell';
    quantity: number;
    order_type?: string;
    limit_price?: number | null;
    confidence?: number | null;
    rationale?: string;
    mandate_id?: string;
    stop?: number;
    take?: number;
    hold_hours?: number;
  };
  context?: { price?: number } & Record<string, unknown>;
}

export interface RuleMeta {
  id: string;
  title: string;
  kind: 'number' | 'flag' | 'list';
  unit: string;
  default: unknown;
  desc: string;
}

export type RuleValue = { enabled: boolean; value: unknown };
export interface RulesResp { meta: RuleMeta[]; rules: Record<string, RuleValue> }
export interface AgentRow {
  id: string; name: string; mode: 'shadow' | 'enforce'; revoked: boolean; kind: string; verdicts: number;
  call_quota?: number; calls_today?: number; call_quota_left?: number;
  breaker?: { state: 'closed' | 'open' | 'half_open'; failures: number; retry_in_s: number };
}
export interface MonitorResp { agents: { agent_id: string; allow: number; revise: number; deny: number; total: number; held_pct: number }[] }
export interface AssetResp { symbol: string; points: [string, number][]; source?: string }
