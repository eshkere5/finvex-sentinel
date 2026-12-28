export interface BalancePosition {
  symbol: string;
  quantity: number;
  price: number | null;
  value: number | null;
  cost: number | null;
}

export interface BalanceAccount {
  id: string;
  title: string;
  error: string | null;
  currency?: string;
  equity?: number;
  cash?: number;
  positions?: BalancePosition[];
  /** Сколько ставок в портфеле и сколько из них независимых: похожие монеты ходят вместе. */
  bets?: { count: number; of: number } | null;
  history: { ts: string; equity: number; cash: number }[];
}

export interface AgentResult {
  agent_id: string;
  name: string;
  currency: string;
  trades: number;
  closed: number;
  wins: number;
  open: number;
  realized: number;
  /** null: текущей цены нет, открытые позиции не оценены. */
  open_result: number | null;
  /** null: биржа не сообщила комиссию. */
  fees: number | null;
  /** Результат по времени: только у тестового прогона, у биржи он приходит в wallets. */
  history?: MoneyPoint[];
}

export interface MoneyPoint { ts: string; result: number }

/** Счёт изменился сильнее, чем это объясняют цены и сделки. */
export interface AccountJump { was: number; now: number; pct: number; at: string; currency: string }

export interface WalletVenue {
  id: string;
  title: string;
  currency: string;
  error: string | null;
  jump: AccountJump | null;
  cash: number | null;
  /** Деньги счёта, которые никому не выделены. */
  spare: number | null;
  /** На сколько выделено больше, чем есть. */
  short: number;
  /** Бумаги, которых на бирже меньше, чем купили агенты. */
  mismatch: string[];
}

export interface AgentWallet {
  agent_id: string;
  name: string;
  book: string;
  currency: string;
  /** null: сумма агенту не выделена. */
  start: number | null;
  cash: number | null;
  reserved: number;
  free: number | null;
  positions: { symbol: string; quantity: number; cost: number }[];
  value: number;
  /** false: у части бумаг нет цены, взята цена покупки. */
  priced: boolean;
  equity: number | null;
  result: number;
  result_pct: number | null;
  realized: number;
  fees: number;
  trades: number;
  closed: number;
  wins: number;
  drawdown_pct: number | null;
  history: MoneyPoint[];
}

export interface Wallets {
  supported: boolean;
  mode: 'shared' | 'separate';
  venues: WalletVenue[];
  agents: AgentWallet[];
}

export interface BalanceResp {
  source: 'replay' | 'venue' | 'paper' | 'none';
  accounts: BalanceAccount[];
  agents: AgentResult[];
  wallets?: Wallets;
}
