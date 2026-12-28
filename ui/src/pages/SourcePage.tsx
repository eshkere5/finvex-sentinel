import { quantity } from '../components/inspector/tokens';
import { ORDER_LABEL } from '../components/operator/ExternalOrders';
import { DecisionBadge } from '../components/ui/DecisionMark';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { useApi } from '../lib/api';
import { sourceName, type SourceReview } from '../lib/decision';
import type { DecisionKind } from '../types/terminal';
import { verdictDateTime } from './journalUtils';

const shortTime = (iso: string): string => {
  const { date, time } = verdictDateTime(iso);
  return `${date} ${time.slice(0, 5)}`;
};
const ORDER: DecisionKind[] = ['allow', 'needs_approval', 'revise', 'deny'];

/** Все решения, на которые повлиял один источник данных. */
export default function SourcePage({ source }: { source: string }) {
  const { data, error, loading, reload } = useApi<SourceReview>(`/api/decision/source?name=${encodeURIComponent(source)}`, 15_000);
  return <article className="mx-auto max-w-5xl space-y-5" data-source={source}>
    <a href="#journal" className="text-sm text-steel-300 hover:underline">← Все операции</a>
    <header>
      <h2 className="text-xl font-semibold text-ink">{sourceName(source)}</h2>
      {data && <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
        <span>Решений <span className="font-mono text-ink">{data.total}</span></span>
        {ORDER.filter(d => data.decisions[d]).map(d => <span key={d} className="inline-flex gap-1.5"><DecisionBadge d={d} /><span className="font-mono">{data.decisions[d]}</span></span>)}
        {data.unmarked > 0 && <span>Записей без источника <span className="font-mono text-ink">{data.unmarked}</span></span>}
      </p>}
    </header>
    {error && !data ? <ErrorState title="Список недоступен" description={error} action={<button type="button" className="fx-btn" onClick={reload}>Повторить</button>} />
      : loading && !data ? <LoadingState title="Ищем решения…" />
      : !data?.items.length ? <EmptyState icon="database" title="Решений с этим источником нет" />
      : <ul className="divide-y divide-line" aria-label="Решения с этим источником">
        {data.items.map(i => <li key={i.id}>
          <a href={`#journal/operation/${encodeURIComponent(i.id)}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 py-2.5 text-sm hover:bg-raised sm:grid-cols-[9.5rem_minmax(0,1fr)_minmax(0,1fr)_8rem]">
            <span className="whitespace-nowrap font-mono text-muted" title={verdictDateTime(i.ts).full}>{shortTime(i.ts)}</span>
            <span className="truncate text-ink">{i.symbol} · {i.side === 'buy' ? 'покупка' : 'продажа'} {quantity(i.quantity)}</span>
            <span className="truncate text-muted">{i.agent}{i.order ? ` · ${ORDER_LABEL[i.order]}` : ''}</span>
            <DecisionBadge d={i.decision} />
          </a>
        </li>)}
      </ul>}
  </article>;
}
