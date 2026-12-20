import { useState } from 'react';
import { api, useApi } from '../lib/api';
import { Button } from '../components/ui/Button';
import { DemoDataBadge } from '../components/ui/DemoDataBadge';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../components/ui/Table';

interface ScenarioCatalogItem {
  id: number;
  title: string;
  ui: string;
}

interface ScenarioStep {
  step: number;
  asset: string;
  title: string;
  ui: string;
  status: string;
  summary: string;
  verdict_id?: string;
  ledger_hash?: string;
  journal_href?: string;
}

interface ScenarioState {
  status: string;
  started_at?: string;
  finished_at?: string;
  read_only?: boolean;
  catalog: ScenarioCatalogItem[];
  steps: ScenarioStep[];
}

const STATUS: Record<string, string> = {
  ok: 'выполнен',
  info: 'информация',
  idle: 'ожидает запуска',
  running: 'выполняется',
  finished: 'сценарий завершён',
  not_run: 'сценарий не запускался',
};

const STEP_STATUS_TONE: Record<string, string> = {
  ok: 'text-allow',
  info: 'text-muted',
  error: 'text-deny',
};

export default function ScenarioPage() {
  const scenario = useApi<ScenarioState>('/api/scenario', 1500);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const data = scenario.data;

  const reset = async () => {
    let headers: Record<string, string> | undefined;
    if (data?.read_only) {
      const operator = window.prompt('Введите токен оператора для сброса read-only демо:');
      if (!operator) { setNotice('Сброс отменён: нужен токен оператора'); return; }
      headers = { 'X-Operator-Token': operator };
    }
    if (!window.confirm('Сбросить демо-состояние? Сценарий и журнал будут созданы заново.')) return;
    setBusy(true);
    setNotice('');
    try {
      await api('/api/demo/reset', { method: 'POST', headers });
      setNotice('Демо-состояние сброшено. Данные восстановлены из начального состояния.');
      scenario.reload();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось сбросить демо-состояние');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="flex flex-wrap items-start justify-between gap-3 border border-line bg-card p-4">
        <div>
          <h2 className="text-base font-semibold text-ink">Сценарий живого демо</h2>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Восемь шагов показывают резерв, частичное исполнение, unknown и сверку, согласование,
            автостоп с latch, отказ вне сессии, stop-all и проверку хэш-цепочки. Все расчёты и данные
            синтетические; реальные заявки и деньги не двигаются.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DemoDataBadge />
          <span className="rounded-sm border border-line px-2 py-1 text-xs text-muted">
            {data?.read_only ? 'только чтение' : 'демо-режим'}
          </span>
          <Button variant="secondary" size="sm" loading={busy} onClick={() => void reset()}>
            Сбросить состояние
          </Button>
        </div>
      </section>

      {notice ? <p className="border border-line bg-raised px-3 py-2 text-sm text-ink" role="status">{notice}</p> : null}
      {scenario.error && !data ? <ErrorState compact title="Сценарий недоступен" description={scenario.error} /> : null}
      {!data && !scenario.error ? <LoadingState compact title="Загрузка сценария…" /> : null}

      {data ? (
        <>
          <section aria-labelledby="scenario-status-h" className="border border-line bg-card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 id="scenario-status-h" className="text-sm font-semibold text-ink">Состояние</h3>
              <span className="text-xs text-muted">{STATUS[data.status] ?? data.status}</span>
            </div>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
              <div><dt className="text-muted">Начат</dt><dd className="font-mono tabular-nums text-ink">{data.started_at ?? '—'}</dd></div>
              <div><dt className="text-muted">Завершён</dt><dd className="font-mono tabular-nums text-ink">{data.finished_at ?? '—'}</dd></div>
              <div><dt className="text-muted">Записей сценария</dt><dd className="font-mono tabular-nums text-ink">{data.steps.length}</dd></div>
            </dl>
          </section>

          {data.steps.length === 0 ? (
            <EmptyState
              title="Сценарий ещё не выполнялся"
              description="Запустите scripts/demo_live.py или сбросьте состояние, чтобы увидеть шаги и ссылки на журнал."
            />
          ) : (
            <section aria-labelledby="scenario-steps-h" className="border border-line bg-card p-4">
              <h3 id="scenario-steps-h" className="text-sm font-semibold text-ink">Выполненные шаги</h3>
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Шаг</TableHeaderCell>
                    <TableHeaderCell>Актив</TableHeaderCell>
                    <TableHeaderCell>Действие</TableHeaderCell>
                    <TableHeaderCell>Итог</TableHeaderCell>
                    <TableHeaderCell>Журнал</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.steps.map((step, index) => (
                    <TableRow key={`${step.step}-${step.asset}-${index}`}>
                      <TableCell className="font-mono tabular-nums">{step.step}</TableCell>
                      <TableCell className="font-mono">{step.asset}</TableCell>
                      <TableCell>
                        <span className="block text-ink">{step.title}</span>
                        <span className="block text-xs text-muted">{step.ui}</span>
                      </TableCell>
                      <TableCell>
                        <span className={`block text-xs ${STEP_STATUS_TONE[step.status] ?? 'text-muted'}`}>
                          {STATUS[step.status] ?? step.status}
                        </span>
                        <span className="block text-xs text-muted">{step.summary}</span>
                      </TableCell>
                      <TableCell>
                        <a className="text-xs text-steel underline decoration-line underline-offset-2 hover:text-steel-300"
                           href={step.journal_href ?? '#journal'}>
                          {step.verdict_id ? `Запись ${step.verdict_id}` : 'Открыть журнал'}
                        </a>
                        {step.ledger_hash ? <span className="block max-w-[14rem] truncate font-mono text-[10px] text-muted">{step.ledger_hash}</span> : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}

          <section aria-labelledby="scenario-catalog-h" className="border border-line bg-card p-4">
            <h3 id="scenario-catalog-h" className="text-sm font-semibold text-ink">Что показывают шаги</h3>
            <ol className="mt-3 grid gap-2 sm:grid-cols-2">
              {data.catalog.map(item => (
                <li key={item.id} className="border border-line bg-raised px-3 py-2 text-sm">
                  <span className="font-mono tabular-nums text-muted">{item.id}.</span>{' '}
                  <span className="font-medium text-ink">{item.title}</span>
                  <span className="mt-1 block text-xs text-muted">{item.ui}</span>
                </li>
              ))}
            </ol>
          </section>
        </>
      ) : null}
    </div>
  );
}
