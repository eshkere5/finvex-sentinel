import { publicMarket } from '../lib/marketVenues';
import { useEffect, useMemo, useState } from 'react';
import { api, apiMessage, useApi } from '../lib/api';
import type { RuntimeStatus } from '../types/runtime';
import { isRuntime, isStale, record, updateTime, useOperatorClock } from '../lib/operator';
import { ExternalOrders } from '../components/operator/ExternalOrders';
import { TradingHalt } from '../components/operator/TradingHalt';
import { useVenueDesk } from '../hooks/useVenueDesk';
import { Button } from '../components/ui/Button';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Stat } from '../components/ui/Stat';

const MONO = 'font-mono tabular-nums';

const MARKET_LABEL: Record<string, string> = { crypto: 'Крипто', ru: 'Россия', foreign: 'Иностранный' };

function stateLabel(open: boolean) {
  return open ? 'сессия открыта' : 'вне сессии';
}

/** Песочница с биржами: остановка, счета и заявки без отдельного контура этапа 5. */
function VenueDesk() {
  const desk = useVenueDesk();
  const external = desk.runtime.data?.external;
  if (!external) return null;
  const run = (name: string, path: string, body?: unknown) => void desk.run(name, path, body);
  return (
    <>
      {desk.error ? <p role="alert" className="fx-note bg-deny/10 text-sm text-deny">{desk.error}</p> : null}
      {desk.notice ? <p role="status" className="fx-note bg-allow/10 text-sm text-allow">{desk.notice}</p> : null}
      {external.control?.can_trade ? <TradingHalt control={external.control} busy={desk.busy} onRun={run} reasonId="runtime-stop-reason" /> : null}
      <ExternalOrders accounts={external.accounts} orders={external.orders} busy={desk.busy} disabled={!!desk.busy} onRun={run} />
    </>
  );
}

export default function RuntimePage() {
  const runtime = useApi<RuntimeStatus>('/api/runtime', 5000, isRuntime);
  const stale = isStale(runtime, useOperatorClock());
  const [busy, setBusy] = useState('');
  const blocked = stale || runtime.loading || !!busy;
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [actor, setActor] = useState('оператор');
  const [stopReason, setStopReason] = useState('');
  const [stopConfirmed, setStopConfirmed] = useState(false);

  const d = runtime.data;
  useEffect(() => {
    const focusStop = () => {
      if (location.hash !== '#runtime/stop') return;
      document.getElementById('emergency-stop')?.scrollIntoView({ block: 'center' });
      document.getElementById('runtime-stop-reason')?.focus({ preventScroll: true });
    };
    focusStop();
    window.addEventListener('hashchange', focusStop);
    return () => window.removeEventListener('hashchange', focusStop);
  }, [d?.enabled]);
  const latched = useMemo(() => (d?.latch ?? []).some(l => l.latched), [d]);

  const run = async (name: string, path: string, body?: unknown) => {
    const emergency = path === '/api/runtime/stop-all';
    if (busy || (!emergency && (runtime.loading || isStale(runtime)))) return;
    setBusy(name); setError(''); setNotice('');
    try {
      const result = await api<unknown>(path, body === undefined ? { method: 'POST' } : { method: 'POST', body });
      if (emergency) {
        if (!record(result) || !Array.isArray(result.reports) || !result.reports.length ||
            !result.reports.every(x => record(x) && x.gate_stopped_after === true &&
              Array.isArray(x.failed_orders) && Array.isArray(x.failed_approvals))) throw new Error();
        if (result.reports.some(x => x.failed_orders.length || x.failed_approvals.length)) {
          setError('Агенты остановлены. Не все отмены подтверждены. Проверьте заявки и согласования.');
        } else setNotice('Остановка агентов подтверждена. Проверьте состояние открытых заявок.');
      } else setNotice(`${name} · получен ответ сервера`);
      setStopConfirmed(false);
      runtime.reload();
      return result;
    } catch (e) {
      setError(apiMessage(e, true));
      runtime.reload();
      return null;
    } finally {
      setBusy('');
    }
  };

  const resetLatch = async () => {
    if (!reason.trim()) { setError('Для сброса блокировки нужна причина'); return; }
    await run('Сброс блокировки', '/api/runtime/autostop/latch/reset', {
      actor: actor.trim() || 'оператор', reason: reason.trim(), confirm: true,
    });
  };

  const stopAll = async () => {
    if (!stopReason.trim()) { setError('Для остановки всех агентов нужна причина'); return; }
    if (!stopConfirmed) { setError('Подтвердите остановку всех агентов'); return; }
    await run('Остановка всех агентов', '/api/runtime/stop-all', {
      actor: actor.trim() || 'оператор', reason: stopReason.trim(), policy: 'open_only',
      set_kill_switch: true, revoke_agents: true, cancel_pending_approvals: true,
    });
  };

  return (
    <div className="fx-stack" data-runtime>
      <div data-runtime-freshness={stale ? 'stale' : 'fresh'} className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-muted">
          <p className="font-medium text-ink">Последнее обновление состояния · {updateTime(runtime.updatedAt)}</p>
          {d && stale ? <p role="alert" className="mt-1 text-revise">Данные устарели. {runtime.error} Возобновление заблокировано до обновления.</p> : null}
        </div>
        <Button variant="secondary" onClick={runtime.reload} loading={runtime.loading}>Обновить</Button>
      </div>

      {runtime.error && !d ? <ErrorState title="Контур исполнения недоступен" description={runtime.error} /> : null}
      {!d && !runtime.error ? <LoadingState title="Загрузка состояния контура…" /> : null}
      {error ? <p role="alert" className="fx-note bg-deny/10 text-sm text-deny">{error}</p> : null}
      {notice ? <p role="status" className="fx-note bg-allow/10 text-sm text-allow">{notice}</p> : null}

      {d && !d.enabled && d.external ? (
        <VenueDesk />
      ) : d && !d.enabled ? (
        <EmptyState title="Контур исполнения выключен" description={publicMarket ? "В этой сессии нет счёта, только котировки и прогнозы." : "Включается в configs/gateway.yaml."} />
      ) : null}

      {d?.enabled && d.latch.filter(l => l.latched).map(l => (
        <div key={l.account_id} className="fx-note bg-deny/10">
          <div className="text-sm font-semibold text-deny">Автостоп · {l.account_id}</div>
          <div className="mt-1 text-sm text-ink">{l.reason || 'Причина не указана'}</div>
        </div>
      ))}
      {d?.enabled ? (
        <>
          <div className="fx-stats">
            <Stat label="Аварийная остановка" value={d.gate.kill_switch ? 'включена' : 'выключена'} tone={d.gate.kill_switch ? 'bad' : 'ok'} />
            <Stat label="Пауза" value={d.gate.paused ? 'да' : 'нет'} tone={d.gate.paused ? 'warn' : 'ok'} />
            <Stat label="Агенты остановлены" value={d.gate.agents_stopped ? 'да' : 'нет'} tone={d.gate.agents_stopped ? 'warn' : 'ok'} />
            <Stat label="Блокировка автостопа" value={latched ? 'нужно подтверждение' : 'снята'} tone={latched ? 'warn' : 'ok'} />
          </div>

          <section aria-labelledby="runtime-actions">
            <h2 id="runtime-actions" className="text-sm font-semibold text-ink">Действия оператора</h2>
                        <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" disabled={blocked} loading={busy === 'Сверка'} onClick={() => run('Сверка', '/api/runtime/reconcile')}>Сверить счета</Button>
              <Button variant="secondary" disabled={blocked} loading={busy === 'Проверка автостопа'} onClick={() => run('Проверка автостопа', '/api/runtime/autostop/run')}>Проверить автостоп</Button>
              <Button variant="secondary" disabled={blocked} loading={busy === 'Освобождение резервов'} onClick={() => run('Освобождение резервов', '/api/runtime/sweep')}>Освободить зависшие резервы</Button>
              <Button variant="secondary" disabled={blocked} loading={busy === 'Возобновление'} onClick={() => run('Возобновление', '/api/runtime/resume', { actor: actor.trim() || 'оператор', reason: 'возобновление оператором' })}>Снять остановку агентов</Button>
            </div>

            <div className="mt-6 grid grid-cols-1 items-start gap-x-10 gap-y-6 lg:grid-cols-2">
              <div>
                <label htmlFor="runtime-reason" className="text-xs font-medium text-ink">Причина сброса блокировки</label>
                <div className="mt-1 flex gap-2">
                  <input id="runtime-reason" value={reason} onChange={e => setReason(e.target.value)} placeholder="Например: инцидент разобран" className="fx-field min-w-0 flex-1" />
                  <input aria-label="Актор" value={actor} onChange={e => setActor(e.target.value)} className="fx-field w-28" />
                </div>
                                <Button className="mt-2" variant="secondary" loading={busy === 'Сброс блокировки'} disabled={!latched || blocked} onClick={resetLatch}>Подтвердить сброс блокировки</Button>
              </div>

              <div id="emergency-stop" className="fx-note scroll-mt-52 bg-deny/10">
                <label htmlFor="runtime-stop-reason" className="text-xs font-medium text-ink">Причина остановки всех агентов</label>
                <input id="runtime-stop-reason" value={stopReason} onChange={e => setStopReason(e.target.value)} placeholder="Например: плановый разбор инцидента" className="fx-field mt-1 w-full" />
                <label className="mt-2 flex items-start gap-2 text-xs text-muted">
                  <input type="checkbox" checked={stopConfirmed} onChange={e => setStopConfirmed(e.target.checked)} className="mt-0.5" />
                  <span>Подтверждаю остановку всех агентов, отмену ожидающих согласований и открытых заявок выбранных paper-счетов.</span>
                </label>
                <Button className="mt-2" variant="danger" loading={busy === 'Остановка всех агентов'} disabled={!stopConfirmed || !stopReason.trim() || !!busy} onClick={stopAll}>Остановить всех агентов</Button>
              </div>
            </div>
          </section>

          <div className="fx-stack">
            {d.assets.map(asset => (
              <section key={asset.account_id} aria-labelledby={`runtime-${asset.symbol}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 id={`runtime-${asset.symbol}`} className="text-sm font-semibold text-ink">{asset.symbol} <span className="font-normal text-muted">· {MARKET_LABEL[asset.market] ?? asset.market}</span></h2>
                    <p className="mt-0.5 text-xs text-muted">
                      {asset.adapter} · {asset.provider} · {asset.currency} · {asset.timezone} · счёт {asset.account_id}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <span className={`fx-tag ${asset.session_open ? 'bg-allow/15 text-allow' : 'bg-revise/15 text-revise'}`}>{stateLabel(asset.session_open)}</span>
                    <span className={`fx-tag ${asset.latch.latched ? 'bg-deny/15 text-deny' : 'text-muted'}`}>{asset.latch.latched ? 'сработал автостоп' : 'блокировка снята'}</span>
                  </div>
                </div>

                {asset.latch.latched ? (
                  <p className="fx-note mt-3 bg-revise/10 text-[13px] text-revise">
                    Причина: {asset.latch.reason || '—'} · оператор: {asset.latch.actor || '—'} · с {asset.latch.updated_at || '—'}
                  </p>
                ) : null}

                <div className="mt-3 grid min-w-0 grid-cols-1 gap-4 break-words lg:grid-cols-2">
                  <div>
                    <h3 className="text-xs text-muted">Резервы и заявки</h3>
                    {asset.reservations.length === 0 && asset.orders.length === 0 ? <p className="mt-1 text-xs text-faint">Нет резервов и заявок.</p> : null}
                    {asset.reservations.length > 0 ? (
                      <div className="mt-1 overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="text-faint"><tr><th className="py-1 pr-2">Резерв</th><th className="pr-2">Статус</th><th className="pr-2">Актив</th><th>Кол-во</th></tr></thead>
                          <tbody>
                            {asset.reservations.map(r => (
                              <tr key={r.reservation_id} >
                                <td className={`py-1 pr-2 ${MONO}`}>{r.reservation_id}</td>
                                <td className="pr-2">{r.status}</td>
                                <td className="pr-2">{r.symbol} {r.side}</td>
                                <td className={MONO}>{r.quantity}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                    {asset.hanging.length > 0 ? (
                      <p className="mt-2 text-xs text-revise">Зависшие резервы: {asset.hanging.map(h => h.reservation_id).join(', ')}</p>
                    ) : null}
                    {asset.orders.length > 0 ? (
                      <div className="mt-2 space-y-1 text-xs text-muted">
                        {asset.orders.map(o => <div key={o.order_id} className={MONO}>{o.order_id} · {o.status} · {o.symbol} {o.side} {o.filled_qty}/{o.quantity}</div>)}
                      </div>
                    ) : null}
                  </div>

                  <div>
                    <h3 className="text-xs text-muted">Сверка</h3>
                    <p className="mt-1 text-xs text-muted">
                      {asset.last_reconcile ? `Прогон ${asset.last_reconcile.run_id ?? '—'}: находок ${asset.last_reconcile.findings}, исходов уточнено ${asset.last_reconcile.resolved_unknown}.` : 'Сверка ещё не выполнялась.'}
                    </p>
                    {asset.findings.length === 0 ? <p className="mt-1 text-xs text-faint">Находок нет.</p> : (
                      <ul className="mt-1 space-y-1 text-xs">
                        {asset.findings.slice(-6).map(f => (
                          <li key={f.finding_id} className="border-l-2 border-revise/50 pl-2 text-muted">
                            <span className="text-ink">{f.kind}</span> · {f.severity}{f.symbol ? ` · ${f.symbol}` : ''} {f.expected || f.actual ? `· ${f.expected ?? '—'} → ${f.actual ?? '—'}` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </section>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
