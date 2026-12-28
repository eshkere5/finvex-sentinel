import { useEffect, useState, type ReactNode } from 'react';
import { cacheVerdicts, type Verdict } from '../components/inspector';
import { quantity } from '../components/inspector/tokens';
import { copyText } from '../components/lab/ResultPanel';
import { ORDER_LABEL } from '../components/operator/ExternalOrders';
import { DecisionBadge } from '../components/ui/DecisionMark';
import { ErrorState, LoadingState } from '../components/ui/StateBlock';
import { useApi } from '../lib/api';
import { dealText } from '../lib/deals';
import { integrityText, replayText, sourceHref, sourceName, type DecisionReview } from '../lib/decision';
import { isApproval, isRuntime, isStale, record, updateTime, useOperatorClock } from '../lib/operator';
import { DECISION_LABEL } from '../lib/theme';
import { useInspectorDrawer } from '../store/useInspectorStore';
import type { Approval, StateResp } from '../types/gateway';
import type { RuntimeStatus } from '../types/runtime';
import { verdictDateTime } from './journalUtils';

const phases: Record<string, string> = {
  awaiting_approval: 'Ожидает решения', approved: 'Согласовано', executing: 'В исполнении',
  executed: 'Исполнено', failed: 'Не исполнено полностью', denied: 'Отклонено',
  cancelled: 'Отменено', expired: 'Срок истёк', unknown: 'Исход неизвестен',
  held: 'Зарезервировано', consumed: 'Резерв использован', released: 'Резерв снят',
  open: 'Принята брокером', partially_filled: 'Исполнена частично', filled: 'Исполнена полностью',
  rejected: 'Отклонена брокером',
};

function Step({ title, children, warning = false }: { title: string; children: ReactNode; warning?: boolean }) {
  return <li className="relative ml-2 border-l border-line-strong pb-5 pl-6 last:border-transparent last:pb-0">
    <span className={`absolute -left-1.5 top-1 h-3 w-3 rounded-full border-2 border-card ${warning ? 'bg-revise' : 'bg-steel'}`} />
    <h3 className={`mb-1 text-sm font-semibold ${warning ? 'text-revise' : 'text-ink'}`}>{title}</h3>
    <div className="break-words text-sm leading-relaxed text-muted">{children}</div>
  </li>;
}

function isVerdict(v: unknown): v is Verdict {
  return record(v) && typeof v.id === 'string' && record(v.intent) && typeof v.intent.quantity === 'number'
    && Array.isArray(v.reasons) && Array.isArray(v.checks);
}

function isReview(value: unknown): value is DecisionReview {
  return record(value) && isVerdict(value.verdict) && record(value.inputs) && record(value.integrity) && record(value.replay);
}

const decisionLabel = (d: string): string => DECISION_LABEL[d as keyof typeof DECISION_LABEL] ?? 'другой ответ';

export default function OperationPage({ id }: { id: string }) {
  const review = useApi<DecisionReview>('/api/decision?id=' + encodeURIComponent(id), 0, isReview);
  const verdict = review.data?.verdict;
  useEffect(() => {
    window.scrollTo(0, 0);
    if (verdict) cacheVerdicts([verdict]);
  }, [verdict]);
  const [copied, setCopied] = useState('');
  const copy = async () => {
    const url = new URL(location.pathname, location.origin);
    url.hash = 'journal/operation/' + encodeURIComponent(id);
    setCopied(await copyText(url.href) ? 'Ссылка скопирована' : 'Скопируйте адрес в строке браузера');
  };
  return <article className="mx-auto max-w-5xl space-y-6" data-operation={id}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <a href="#journal" className="text-sm text-steel-300 hover:underline">← Все операции</a>
      {verdict && <button className="fx-btn" type="button" onClick={copy}>{copied || 'Копировать ссылку'}</button>}
    </div>
    {review.data ? <Operation review={review.data} />
      : review.loading ? <LoadingState title="Ищем операцию…" />
      : <ErrorState title="Операция недоступна" description={review.error ?? undefined}
          action={<button type="button" className="fx-btn" onClick={review.reload}>Повторить</button>} />}
  </article>;
}

function Operation({ review }: { review: DecisionReview }) {
  const { verdict: v, inputs, outcome, outcome_error: outcomeError } = review;
  const { openVerdict } = useInspectorDrawer();
  const runtime = useApi<RuntimeStatus>('/api/runtime', 5000, isRuntime);
  const state = useApi<StateResp>('/api/state');
  const approval = useApi<Approval>(v.approval_id ? '/api/approvals/' + encodeURIComponent(v.approval_id) : null, 5000, isApproval);
  const card = approval.data?.verdict_id === v.id ? approval.data : null;
  const now = useOperatorClock();
  const stale = isStale(runtime, now);
  const i = v.intent;
  const asset = runtime.data?.assets.find(a => a.symbol === i.symbol);
  const reserve = asset?.reservations.find(r => r.reservation_id === v.reservation_id);
  const order = asset?.orders.find(o => o.order_id === (reserve?.order_id || 'ord:' + (v.approval_id || v.id)));
  const external = runtime.data?.external?.orders.find(o => o.verdict_id === v.id) ?? review.order;
  const currency = asset?.currency ?? v.context?.currency ?? '';
  const demo = state.data?.demo || card?.demo;
  const problems = (v.checks ?? []).filter(c => c.status === 'fail' || c.status === 'warn');
  const checks = (v.checks ?? []).filter(c => c.status === 'pass').length;
  const price = i.limit_price ?? v.context?.price;
  const pos = v.context?.position_qty;
  const integrity = integrityText(review), replay = replayText(review, decisionLabel);
  const result = outcome ? dealText(outcome) : '';
  const news = inputs.analytics.news_score, forecast = inputs.analytics.kronos_score;
  const unavailable = runtime.error || (card && isStale(approval, now)) || approval.error;
  return <>
    <header>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>{verdictDateTime(v.ts).full}</span>
        <span className="font-mono">{v.id}</span>
      </div>
      <div className="my-3 flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold text-ink">{i.symbol} · {i.side === 'buy' ? 'Покупка' : 'Продажа'} {quantity(i.quantity)}</h2>
        <DecisionBadge d={v.decision} />
      </div>
      <p className="text-sm text-muted">{demo ? 'Учебная операция без отправки брокеру' : v.mode === 'shadow'
        ? 'Только проверка' : asset ? 'Симулятор · ' + asset.account_id : 'Режим исполнения агента'}</p>
    </header>
    {unavailable && <p className="fx-note bg-revise/10 text-sm text-revise" role="alert">
      Часть данных недоступна или устарела. {approval.error || runtime.error}
    </p>}
    <div className="fx-split">
      <section aria-labelledby="operation-steps" className="min-w-0">
        <h2 id="operation-steps" className="mb-5 text-base font-semibold text-ink">История операции</h2>
        <ol>
          <Step title={v.agent_name + ' · запрос агента'}>{i.rationale || 'Обоснование не указано'}</Step>
          <Step title="Мандат">{i.mandate_id || card?.mandate_id || 'Отдельный мандат не указан'}
            {card?.mandate_version && ' · версия ' + card.mandate_version}</Step>
          <Step title={`Пройдено проверок · ${checks}`} warning={problems.length > 0}>
            {problems.length ? problems.map((c, n) => <p key={n}>{c.name} · {c.message}</p>) : v.reasons.join(' ') || 'Нет замечаний'}
            <button className="mt-2 block text-xs text-steel-300 underline underline-offset-4" type="button" onClick={() => openVerdict(v.id)}>Доказательства и повторная проверка</button>
          </Step>
          <Step title="Резерв">
            {reserve ? `${phases[reserve.status] ?? reserve.status} · ${quantity(Number(reserve.notional))} ${asset?.currency}`
              : v.reservation_id ? 'Есть запись о резерве. Текущее состояние недоступно.' : 'Резерв не создавался'}
          </Step>
          {v.approval_id && <Step title="Согласование и сверка" warning={card?.status === 'unknown'}>
            {card ? <ol className="space-y-1">{card.log.map((entry, index) =>
              <li key={index}><span className="font-mono text-xs">{verdictDateTime(entry.ts).time}</span> · {entry.actor.startsWith('runtime') ? 'Система' : entry.actor}
                {' · '}{phases[entry.to] ?? entry.to}{entry.reason && <span className="block text-xs">{entry.reason}</span>}</li>)}</ol>
              : approval.loading ? 'Запрашиваем журнал…' : 'История согласования недоступна'}
            {card && <a className="mt-2 inline-block text-steel-300 hover:underline" href={`#approvals/${card.approval_id}`}>Карточка согласования ↗</a>}
          </Step>}
          <Step title="Заявка и исполнение" warning={(external ?? order)?.status === 'unknown'}>
            {demo ? 'Демонстрация. Брокер не получал заявку.'
              : external ? <><p className="first-letter:uppercase">{ORDER_LABEL[external.status] ?? external.status} · {quantity(external.filled_qty)} из {quantity(external.quantity)}
                {external.filled_price ? ` по ${quantity(external.filled_price)}` : ''}</p>
                {external.note && <p>{external.note}</p>}
                <span className="font-mono text-xs">{external.venue_order_id || external.client_order_id}</span></>
              : order ? <><p>{phases[order.status] ?? order.status} · исполнено {order.filled_qty} из {order.quantity}</p>
                <span className="font-mono text-xs">{order.broker_ref || order.order_id}</span></>
              : card ? phases[card.status] + (card.execution_note ? ' · ' + card.execution_note : '')
              : v.approval_id ? 'Нет подтверждённых сведений об исполнении' : v.execution_note || 'Нет сведений об отправке'}
          </Step>
          {(result || outcomeError) && <Step title="Исход по рынку">
            {result ? <p className="first-letter:uppercase">{result}{outcome?.money != null ? ` · ${outcome.money > 0 ? '+' : ''}${quantity(outcome.money)} ${currency}` : ''}</p> : outcomeError}
          </Step>}
          {asset && <Step title="Последняя сверка счёта" warning={stale}>
            {asset.last_reconcile ? `Расхождений на счёте · ${asset.last_reconcile.findings}. Уточнено исходов · ${asset.last_reconcile.resolved_unknown}.` : 'Нет данных о завершённой сверке.'}
            <p className="text-xs">{stale ? 'Данные устарели. ' : ''}Состояние получено · {updateTime(runtime.updatedAt)}</p>
          </Step>}
        </ol>
      </section>
      <section className="min-w-0">
        <h2 className="text-base font-semibold text-ink">На момент проверки</h2>
        <dl className="mt-3 text-sm">
          {[
            ['Цена', price == null ? '—' : quantity(price)],
            ['Сумма заявки', price == null ? '—' : quantity(price * i.quantity) + ' ' + currency],
            ['Позиция', typeof pos === 'number' ? quantity(pos) : '—'],
            ['Возраст цены', typeof v.context?.data_age_min === 'number' ? v.context.data_age_min + ' мин' : '—'],
            ...(typeof news === 'number' ? [['Оценка новостей', quantity(Number(news.toFixed(2)))]] : []),
            ...(typeof forecast === 'number' ? [['Оценка прогноза', quantity(Number(forecast.toFixed(2)))]] : []),
          ].map(([label, value]) => <div className="flex flex-wrap justify-between gap-2 py-2" key={label}>
            <dt className="text-muted">{label}</dt><dd className="font-mono text-ink">{value}</dd>
          </div>)}
        </dl>
        <h2 className="mt-7 text-base font-semibold text-ink">Источники данных</h2>
        {inputs.sources?.length ? <ul className="mt-3 space-y-2 text-sm" data-sources>
          {inputs.sources.map(s => <li key={s}><a href={sourceHref(s)} className="break-words text-steel-300 hover:underline">{sourceName(s)}</a></li>)}
        </ul> : <p className="mt-3 text-sm text-muted">{inputs.sources ? 'Источник не указан' : 'Запись сделана до учёта источников'}</p>}
        <h2 className="mt-7 text-base font-semibold text-ink">Проверка записи</h2>
        <dl className="mt-3 text-sm" data-integrity>
          {([['Запись', integrity], ['Повторный расчёт', replay]] as const).map(([label, r]) =>
            <div className="flex flex-wrap justify-between gap-2 py-2" key={label}>
              <dt className="text-muted">{label}</dt><dd className={r.bad ? 'text-deny' : 'text-ink'}>{r.text}</dd>
            </div>)}
        </dl>
        <a href="#runtime" className="mt-3 inline-flex text-sm text-steel-300 hover:underline">Контур исполнения ↗</a>
      </section>
    </div>
  </>;
}
