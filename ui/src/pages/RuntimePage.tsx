import { useMemo, useState } from 'react';
import { api, useApi } from '../lib/api';
import { Button } from '../components/ui/Button';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Stat } from '../components/ui/Stat';

const MONO = 'font-mono tabular-nums';

interface LatchState {
  account_id: string;
  latched: boolean;
  reason: string;
  actor: string;
  rule_id?: string;
  updated_at?: string | null;
}

interface RuntimeReservation {
  reservation_id: string;
  status: string;
  symbol: string;
  side: string;
  quantity: string;
  notional: string;
  approval_id?: string | null;
  order_id?: string | null;
  expires_at?: string;
}

interface RuntimeOrder {
  order_id: string;
  status: string;
  symbol: string;
  side: string;
  quantity: string;
  filled_qty: string;
  broker_ref?: string | null;
}

interface RuntimeFinding {
  finding_id: string;
  kind: string;
  severity: string;
  symbol?: string | null;
  expected?: string | null;
  actual?: string | null;
  created_at?: string;
}

interface HangingReservation {
  reservation_id: string;
  kind: string;
  status: string;
  order_id?: string | null;
  order_status?: string | null;
}

interface AssetRuntime {
  symbol: string;
  market: string;
  adapter: string;
  account_id: string;
  provider: string;
  currency: string;
  timezone: string;
  session_open: boolean;
  latch: LatchState;
  reservations: RuntimeReservation[];
  orders: RuntimeOrder[];
  findings: RuntimeFinding[];
  hanging: HangingReservation[];
  last_reconcile: { run_id?: string; findings: number; resolved_unknown: number } | null;
}

interface RuntimeStatus {
  enabled: boolean;
  assets: AssetRuntime[];
  gate: { kill_switch: boolean; paused: boolean; agents_stopped: boolean };
  latch: LatchState[];
}

const MARKET_LABEL: Record<string, string> = { crypto: 'Крипто', ru: 'Россия', foreign: 'Иностранный' };

function stateLabel(open: boolean) {
  return open ? 'сессия открыта' : 'вне сессии';
}

export default function RuntimePage() {
  const runtime = useApi<RuntimeStatus>('/api/runtime', 5000);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [actor, setActor] = useState('оператор');
  const [stopReason, setStopReason] = useState('');
  const [stopConfirmed, setStopConfirmed] = useState(false);

  const d = runtime.data;
  const latched = useMemo(() => (d?.latch ?? []).some(l => l.latched), [d]);

  const run = async (name: string, path: string, body?: unknown) => {
    setBusy(name); setError(''); setNotice('');
    try {
      const result = await api<unknown>(path, body === undefined ? { method: 'POST' } : { method: 'POST', body });
      setNotice(`${name}: выполнено`);
      setStopConfirmed(false);
      runtime.reload();
      return result;
    } catch (e) {
      setError((e as Error).message);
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
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Контур исполнения</h1>
          <p className="mt-1 max-w-[76ch] text-sm text-muted">
            Три актива из конфигурации, резервы до отправки, автостоп по снимку брокера, сверка и операторская остановка.
          </p>
        </div>
        <Button variant="secondary" onClick={runtime.reload} loading={runtime.loading}>Обновить</Button>
      </div>

      {runtime.error && !d ? <ErrorState title="Контур исполнения недоступен" description={runtime.error} /> : null}
      {!d && !runtime.error ? <LoadingState title="Загрузка состояния контура…" /> : null}
      {error ? <p role="alert" className="rounded border border-deny/40 bg-deny/5 p-2 text-xs text-deny">{error}</p> : null}
      {notice ? <p role="status" className="rounded border border-allow/40 bg-allow/5 p-2 text-xs text-allow">{notice}</p> : null}

      {d && !d.enabled ? (
        <EmptyState title="Контур исполнения выключен" description="Включите stage5.enabled в configs/gateway.yaml — demo/paper/real-fake не отправляют реальные заявки." />
      ) : null}

      {d?.enabled ? (
        <>
          <div className="grid grid-cols-2 gap-4 border border-line bg-card p-4 md:grid-cols-4">
            <Stat label="Аварийная остановка" value={d.gate.kill_switch ? 'включена' : 'выключена'} tone={d.gate.kill_switch ? 'bad' : 'ok'} />
            <Stat label="Пауза" value={d.gate.paused ? 'да' : 'нет'} tone={d.gate.paused ? 'warn' : 'ok'} />
            <Stat label="Агенты остановлены" value={d.gate.agents_stopped ? 'да' : 'нет'} tone={d.gate.agents_stopped ? 'warn' : 'ok'} />
            <Stat label="Блокировка автостопа" value={latched ? 'нужно подтверждение' : 'снята'} tone={latched ? 'warn' : 'ok'} />
          </div>

          <section aria-labelledby="runtime-actions" className="border border-line bg-card p-4">
            <h2 id="runtime-actions" className="text-sm font-semibold text-ink">Действия оператора</h2>
            <p className="mt-1 text-xs text-muted">Все действия защищены токеном интерфейса и пишутся в журнал. Реальный брокер не подключён.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" loading={busy === 'Сверка'} onClick={() => run('Сверка', '/api/runtime/reconcile')}>Сверить счета</Button>
              <Button variant="secondary" loading={busy === 'Проверка автостопа'} onClick={() => run('Проверка автостопа', '/api/runtime/autostop/run')}>Проверить автостоп</Button>
              <Button variant="secondary" loading={busy === 'Освобождение резервов'} onClick={() => run('Освобождение резервов', '/api/runtime/sweep')}>Освободить зависшие резервы</Button>
              <Button variant="secondary" loading={busy === 'Возобновление'} onClick={() => run('Возобновление', '/api/runtime/resume', { actor: actor.trim() || 'оператор', reason: 'возобновление оператором' })}>Снять остановку агентов</Button>
            </div>

            <div className="mt-4 grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
              <div>
                <label htmlFor="runtime-reason" className="text-xs font-medium text-ink">Причина сброса блокировки</label>
                <div className="mt-1 flex gap-2">
                  <input id="runtime-reason" value={reason} onChange={e => setReason(e.target.value)} placeholder="Например: инцидент разобран" className="min-w-0 flex-1 rounded border border-line bg-bg px-2 py-1.5 text-sm text-ink" />
                  <input aria-label="Актор" value={actor} onChange={e => setActor(e.target.value)} className="w-28 rounded border border-line bg-bg px-2 py-1.5 text-sm text-ink" />
                </div>
                <p className="mt-1 text-xs text-faint">Сброс — только явное подтверждение оператора с причиной. Пока блокировка не снята, следующий тик автостопа снова включит остановку.</p>
                <Button className="mt-2" variant="secondary" loading={busy === 'Сброс блокировки'} disabled={!latched} onClick={resetLatch}>Подтвердить сброс блокировки</Button>
              </div>

              <div>
                <label htmlFor="runtime-stop-reason" className="text-xs font-medium text-ink">Причина остановки всех агентов</label>
                <input id="runtime-stop-reason" value={stopReason} onChange={e => setStopReason(e.target.value)} placeholder="Например: плановый разбор инцидента" className="mt-1 w-full rounded border border-line bg-bg px-2 py-1.5 text-sm text-ink" />
                <label className="mt-2 flex items-start gap-2 text-xs text-muted">
                  <input type="checkbox" checked={stopConfirmed} onChange={e => setStopConfirmed(e.target.checked)} className="mt-0.5" />
                  <span>Подтверждаю остановку всех агентов, отмену ожидающих согласований и открытых заявок выбранных paper-счетов.</span>
                </label>
                <Button className="mt-2" variant="danger" loading={busy === 'Остановка всех агентов'} disabled={!stopConfirmed} onClick={stopAll}>Остановить всех агентов</Button>
              </div>
            </div>
          </section>

          <div className="space-y-4">
            {d.assets.map(asset => (
              <section key={asset.account_id} aria-labelledby={`runtime-${asset.symbol}`} className="border border-line bg-card p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 id={`runtime-${asset.symbol}`} className="text-sm font-semibold text-ink">{asset.symbol} <span className="font-normal text-muted">· {MARKET_LABEL[asset.market] ?? asset.market}</span></h2>
                    <p className="mt-0.5 text-xs text-muted">
                      {asset.adapter} · {asset.provider} · {asset.currency} · {asset.timezone} · счёт {asset.account_id}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <span className={`border px-2 py-0.5 ${asset.session_open ? 'border-allow/40 text-allow' : 'border-revise/40 text-revise'}`}>{stateLabel(asset.session_open)}</span>
                    <span className={`border px-2 py-0.5 ${asset.latch.latched ? 'border-deny/40 text-deny' : 'border-line text-muted'}`}>{asset.latch.latched ? 'автостоп заблокирован' : 'блокировка снята'}</span>
                  </div>
                </div>

                {asset.latch.latched ? (
                  <p className="mt-2 rounded border border-revise/30 bg-revise/5 p-2 text-xs text-revise">
                    Причина: {asset.latch.reason || '—'} · актор: {asset.latch.actor || '—'} · с {asset.latch.updated_at || '—'}
                  </p>
                ) : null}

                <div className="mt-3 grid gap-4 lg:grid-cols-2">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-faint">Резервы и заявки</h3>
                    {asset.reservations.length === 0 && asset.orders.length === 0 ? <p className="mt-1 text-xs text-faint">Нет резервов и заявок.</p> : null}
                    {asset.reservations.length > 0 ? (
                      <div className="mt-1 overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="text-faint"><tr><th className="py-1 pr-2">Резерв</th><th className="pr-2">Статус</th><th className="pr-2">Актив</th><th>Кол-во</th></tr></thead>
                          <tbody>
                            {asset.reservations.map(r => (
                              <tr key={r.reservation_id} className="border-t border-line/70">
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
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-faint">Сверка</h3>
                    <p className="mt-1 text-xs text-muted">
                      {asset.last_reconcile ? `Прогон ${asset.last_reconcile.run_id ?? '—'}: находок ${asset.last_reconcile.findings}, разрешено unknown ${asset.last_reconcile.resolved_unknown}.` : 'Сверка ещё не выполнялась.'}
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
