import type { Verdict } from '../components/inspector';
import type { DecisionKind } from '../types/terminal';
import type { ExternalOrder } from '../types/runtime';
import type { ReplayResp } from '../types/gateway';
import type { Deal } from './deals';

/** true цело, false изменено, null проверять нечего. */
type Intact = boolean | null;

export interface DecisionReview {
  verdict: Verdict;
  inputs: {
    captured_at: string | null;
    expires_at: string | null;
    context: Record<string, unknown>;
    analytics: Record<string, unknown>;
    sources: string[] | null;
  };
  integrity: { chain: boolean; recorded: boolean; snapshot: Intact; policy: Intact };
  replay: Pick<ReplayResp, 'ok' | 'status' | 'reason' | 'matches' | 'replay_decision' | 'engine_version_match'>;
  order: ExternalOrder | null;
  outcome: Deal | null;
  outcome_error: string | null;
}

export interface SourceReview {
  source: string;
  total: number;
  unmarked: number;
  decisions: Partial<Record<DecisionKind, number>>;
  items: {
    id: string; ts: string; agent: string; agent_id: string; decision: DecisionKind;
    symbol: string; side: 'buy' | 'sell'; quantity: number; order: ExternalOrder['status'] | null;
  }[];
}

const KIND: Record<string, string> = {
  price: 'Цена', second: 'Вторая цена', book: 'Стакан', forecast: 'Прогноз', news: 'Новости',
};

export function sourceName(source: string): string {
  const at = source.indexOf(':');
  const name = source.slice(at + 1);
  return `${KIND[source.slice(0, at)] ?? 'Источник'} · ${name === 'DEMO' ? 'учебные данные' : name}`;
}

export const sourceHref = (source: string): string => `#journal/source/${encodeURIComponent(source)}`;

/** Общий итог по записи: одна строка вместо четырёх, пока всё цело. */
export function integrityText({ integrity: i }: Pick<DecisionReview, 'integrity'>): { text: string; bad: boolean } {
  const broken = [
    !i.chain && 'цепочка журнала нарушена', !i.recorded && 'записи нет в журнале',
    i.snapshot === false && 'снимок данных изменён', i.policy === false && 'правила изменены',
  ].filter(Boolean);
  if (broken.length) return { text: broken.join(', '), bad: true };
  return { text: i.snapshot === null ? 'цела, снимок данных не хранится' : 'цела', bad: false };
}

export function replayText({ replay: r }: Pick<DecisionReview, 'replay'>, label: (d: string) => string): { text: string; bad: boolean } {
  if (!r.ok) return { text: r.status === 'evidence_expired' ? 'срок хранения снимка вышел' : 'снимка нет', bad: false };
  if (r.matches) return { text: 'тот же ответ', bad: false };
  return { text: `${label(r.replay_decision ?? '')}${r.engine_version_match === false ? ', версия правил другая' : ''}`, bad: true };
}
