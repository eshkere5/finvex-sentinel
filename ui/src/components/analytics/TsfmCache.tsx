import { useApi } from '../../lib/api';
import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../ui/Table';

interface TsfmForecast {
  symbol: string;
  timeframe: string;
  horizon: number;
  generated_at: string;
  valid_until?: string;
  model_version: string;
  samples?: number;
  q10: number[];
  q50: number[];
  q90: number[];
}

interface TsfmCache {
  status: string;
  advisory_only: boolean;
  note?: string;
  model_version?: string;
  generated_at?: string;
  items: TsfmForecast[];
}

const range = (values: number[]): string => {
  if (!values.length) return '—';
  return `${values[0].toFixed(2)} → ${values[values.length - 1].toFixed(2)}`;
};

export function TsfmCache() {
  const cache = useApi<TsfmCache>('/api/tsfm/forecasts', 60_000);
  const data = cache.data;
  return (
    <section aria-labelledby="tsfm-cache-h" className="border border-line bg-card p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="tsfm-cache-h" className="text-sm font-semibold text-ink">Кэшированные прогнозы TSFM</h3>
        <span className="text-xs text-muted">кэш прогноза, не торговый сигнал</span>
      </div>
      <p className="mt-1 text-xs text-muted">
        Модель и веса не запускаются; показан готовый демо-кэш с q10/q90, временем выпуска и версией модели.
      </p>
      {cache.error && !data ? <ErrorState compact title="Кэш прогнозов недоступен" description={cache.error} /> : null}
      {!data && !cache.error ? <LoadingState compact title="Загрузка кэша прогнозов…" /> : null}
      {data && data.items.length === 0 ? <EmptyState compact title="Кэш прогнозов пуст" description="Добавьте configs/tsfm_demo.json." /> : null}
      {data && data.items.length > 0 ? (
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Бумага</TableHeaderCell>
              <TableHeaderCell>Горизонт</TableHeaderCell>
              <TableHeaderCell>q10</TableHeaderCell>
              <TableHeaderCell>q50</TableHeaderCell>
              <TableHeaderCell>q90</TableHeaderCell>
              <TableHeaderCell>Выпуск</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {data.items.map(item => (
              <TableRow key={`${item.symbol}-${item.timeframe}`}>
                <TableCell>
                  <span className="font-semibold text-ink">{item.symbol}</span>
                  <span className="text-xs text-muted"> · {item.timeframe}</span>
                </TableCell>
                <TableCell className="font-mono tabular-nums">{item.horizon} бар.</TableCell>
                <TableCell className="font-mono tabular-nums">{range(item.q10)}</TableCell>
                <TableCell className="font-mono tabular-nums">{range(item.q50)}</TableCell>
                <TableCell className="font-mono tabular-nums">{range(item.q90)}</TableCell>
                <TableCell title={`${item.model_version}${item.valid_until ? ` · до ${item.valid_until}` : ''}`}>
                  <span className="block text-xs text-muted">{item.generated_at}</span>
                  <span className="block max-w-[18rem] truncate text-xs text-muted">{item.model_version}</span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </section>
  );
}
