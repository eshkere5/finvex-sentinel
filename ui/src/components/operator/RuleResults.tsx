import { useApi } from '../../lib/api';
import { signed, tone } from '../../lib/money';
import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';

interface Row {
  rule_id: string | null; title: string; ideas: number; counted: number; waiting: number; unknown: number;
  saved: number; missed: number; effect: Record<string, number>; alone: number; alone_effect: Record<string, number>;
}
interface Results { total: Row; items: Row[]; error: string | null }

const HOW = 'По ценам биржи после отказа: плюс - отказ сберёг деньги, минус - упустил прибыль. Повторы одной покупки считаются один раз.';

function Sums({ effect }: { effect: Record<string, number> }) {
  const list = Object.entries(effect);
  return (
    <span className="flex shrink-0 flex-col items-end font-mono tabular-nums">
      {list.length ? list.map(([currency, v]) => <span key={currency} className={tone(v)}>{signed(v, currency)}</span>) : <span className="text-muted">нет исхода</span>}
    </span>
  );
}

const share = (r: Row): string => `${r.counted} из ${r.ideas}${r.alone && r.alone < r.counted ? `, без других правил ${Object.entries(r.alone_effect).map(([c, v]) => signed(v, c)).join(', ')}` : ''}`;

/** Сберегло правило деньги или стоило их: остановленные покупки, доведённые до исхода по ценам биржи. */
export function RuleResults({ rules, onPick }: { rules: Record<string, unknown>; onPick: (id: string) => void }) {
  const { data, error } = useApi<Results>('/api/rules/results', 300_000);
  return (
    <section aria-labelledby="gain-h" data-rule-results={data ? data.total.ideas : undefined}>
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <h2 id="gain-h" className="text-[15px] font-semibold text-ink" title={HOW}>Что дали правила</h2>
        {data?.total.counted ? <Sums effect={data.total.effect} /> : null}
      </div>
      {error && !data ? <ErrorState compact title="Итог не посчитан" description={error} />
        : !data ? <LoadingState compact title="Считаем исходы…" />
          : !data.total.counted ? <EmptyState compact icon="rules" title="Исходов пока нет" description={data.error ?? 'Появятся, когда у остановленных покупок выйдет срок.'} />
            : (
              <ul className="fx-list" title={HOW}>
                {data.items.map(r => (
                  <li key={r.rule_id}>
                    <button type="button" className="fx-row block w-full py-2 text-left" disabled={!r.rule_id || !(r.rule_id in rules)} onClick={() => r.rule_id && onPick(r.rule_id)}>
                      <span className="flex items-start justify-between gap-3 text-[13px]">
                        <span className="min-w-0 text-ink">{r.title}</span>
                        <Sums effect={r.effect} />
                      </span>
                      <span className="mt-0.5 block text-xs text-muted">Исход известен у {share(r)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
      {data?.error && data.total.counted ? <p className="mt-2 text-xs text-muted">{data.error}</p> : null}
    </section>
  );
}