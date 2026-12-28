import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../components/ui/Table';
import { useModuleRegistry, type ModuleView } from '../core/moduleRegistry';
import { useApi } from '../lib/api';

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 });
const time = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const WORDS: Record<string, string> = {
  buy: 'Покупка', sell: 'Продажа', allow: 'Разрешено', deny: 'Отказ', revise: 'На доработку', require_approval: 'Согласование',
  sending: 'Отправляется', accepted: 'На бирже', partially_filled: 'Исполнена частично', filled: 'Исполнена', cancelled: 'Снята',
  rejected: 'Отказ биржи', refused: 'Не отправлена', waiting: 'Ждёт решения', expired: 'Срок вышел', unknown: 'Неизвестно', not_sent: 'Не отправлена',
};

/** Модуль присылает данные без оформления: число, время, да/нет или строку. */
export function show(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
  if (typeof value === 'number') return Number.isFinite(value) ? number.format(value) : '—';
  if (typeof value === 'object') return JSON.stringify(value).slice(0, 200);
  const text = String(value);
  if (ISO.test(text) && !Number.isNaN(Date.parse(text))) return time.format(new Date(text));
  return WORDS[text] ?? text;
}

function View({ id, view }: { id: string; view: ModuleView }) {
  const query = new URLSearchParams(view.query ?? {}).toString();
  const { data, error, reload } = useApi<Record<string, unknown>>(`/api/modules/${id}${view.path}${query ? `?${query}` : ''}`, 5000);
  const rows = view.kind === 'table' && data && Array.isArray(data[view.rows ?? 'items']) ? data[view.rows ?? 'items'] as Array<Record<string, unknown>> : [];
  const columns = view.columns ?? [];
  return (
    <section aria-label={view.title} className="fx-panel">
      <div><h2 className="text-[15px] font-semibold text-ink">{view.title}</h2></div>
      {!data ? (error ? <ErrorState compact title="Нет ответа" description={error} action={<button type="button" className="fx-btn" onClick={reload}>Повторить</button>} />
        : <LoadingState compact title="Загрузка…" />)
        : view.kind === 'cards' ? (
          <dl className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-3 xl:grid-cols-4">
            {(view.items ?? []).map(item => (
              <div key={item.key} className="min-w-0">
                <dt className="text-xs text-muted">{item.title}</dt>
                <dd className="mt-1 break-words text-[17px] font-medium text-ink tabular-nums">{show(data[item.key])}</dd>
              </div>
            ))}
          </dl>
        ) : rows.length ? (
          <Table minWidth={Math.max(480, columns.length * 120)} maxHeight={520} ariaLabel={view.title}>
            <TableHead><tr>{columns.map(c => <TableHeaderCell key={c.key}>{c.title}</TableHeaderCell>)}</tr></TableHead>
            <TableBody>
              {rows.map((row, i) => (
                <TableRow key={String(row.id ?? row.seq ?? i)}>
                  {columns.map(c => <TableCell key={c.key} className="max-w-[360px] break-words tabular-nums">{show(row[c.key])}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : <EmptyState compact title="Записей нет" />}
    </section>
  );
}

export default function ModulePage({ id }: { id: string }) {
  const service = useModuleRegistry(s => s.services.find(m => m.id === id));
  if (!service) return <EmptyState icon="modules" title="Модуль не подключён" action={<a className="fx-btn" href="#modules">К модулям</a>} />;
  return (
    <div className="space-y-8" data-module-page={id}>
      {service.state === 'error' ? <p role="alert" className="text-sm text-revise">Модуль не отвечает: {service.error}</p> : null}
      {service.views.length ? service.views.map(v => <View key={v.kind + v.path} id={id} view={v} />)
        : <EmptyState icon="modules" title="У модуля нет страниц" />}
    </div>
  );
}
