import { useEffect, useState } from 'react';
import { api, useApi } from '../../lib/api';
import { getTiming } from '../../lib/timingCache';
import { useInspectorDrawer } from '../../store/useInspectorStore';
import { CHART, sourceLabel } from '../charts/chartTokens';

import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';
import { getCachedVerdict, cacheVerdicts } from './verdictCache';
import { fmt, MONO, Pill, quantity } from './tokens';
import { LinkBtn, Pre, Section, Status, Tabs } from './shared';
import type { AssetResp, RulesResp, Verdict } from './types';
import type { ReplayResp } from '../../types/gateway';
import { dealText, type DealsView } from '../../lib/deals';
import { priceDigits } from '../../lib/theme';

function useVerdict(id: string) {
  const [v, setV] = useState<Verdict | null>(getCachedVerdict(id) ?? null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const hit = getCachedVerdict(id);
    if (hit) { setV(hit); return; }
    let alive = true;
    setV(null); setErr(null);
    api<{ items: Verdict[] }>('/api/verdicts?limit=200')
      .then(r => {
        cacheVerdicts(r.items);
        if (!alive) return;
        const found = getCachedVerdict(id);
        found ? setV(found) : setErr('Вердикт не найден среди последних 200 записей.');
      })
      .catch(e => { if (alive) setErr((e as Error).message); });
    return () => { alive = false; };
  }, [id]);
  return { v, err };
}

function EntryChart({ v }: { v: Verdict }) {
  const sym = v.intent.symbol;
  const asset = useApi<AssetResp>(`/api/asset?symbol=${encodeURIComponent(sym)}&range=1d`);
  const rules = useApi<RulesResp>('/api/rules');
  const pts = asset.data?.points ?? [];
  if (asset.error) return <ErrorState compact title="Не удалось загрузить мини-график" description={asset.error} />;
  if (asset.loading) return <LoadingState compact title="Загрузка графика…" />;
  if (pts.length < 2) return <EmptyState compact icon="database" title="Нет данных для мини-графика" description="Источник не вернул точки за день." />;
  const entry = v.intent.limit_price ?? v.context?.price ?? null, base = v.context?.price ?? entry;
  const dev = rules.data?.rules?.price_deviation, pct = dev?.enabled ? Number(dev.value) : 0;
  const ys = pts.map(p => p[1]), t0 = Date.parse(pts[0][0]), t1 = Date.parse(pts[pts.length - 1][0]), tv = Date.parse(v.ts);
  const band = base && pct > 0 ? [base * (1 - pct / 100), base * (1 + pct / 100)] : null;
  const all = [...ys, ...(entry ? [entry] : []), ...(band ?? [])];
  const lo = Math.min(...all), hi = Math.max(...all), W = 512, H = 168, P = 6;
  const Y = (y: number) => P + (1 - (y - lo) / (hi - lo || 1)) * (H - 2 * P);
  const X = (t: number) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const inWin = tv >= t0 && tv <= t1, mx = X(Math.min(t1, Math.max(t0, tv)));
  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full rounded-lg bg-canvas"
        role="img"
        aria-label={`${sym}: цена входа ${fmt(entry, 4)}; ${pts.length} точек; источник ${sourceLabel(asset.data?.source)}.`}
      >
        {band && <><rect x={P} width={W - 2 * P} y={Y(band[1])} height={Math.max(1, Y(band[0]) - Y(band[1]))} fill={CHART.band} />{band.map(b => <line key={b} x1={P} x2={W - P} y1={Y(b)} y2={Y(b)} stroke={CHART.bandLine} strokeDasharray="6 4" strokeWidth="1.4" />)}</>}
        <polyline fill="none" stroke={CHART.series} strokeWidth="2" strokeLinejoin="round" points={pts.map(p => `${X(Date.parse(p[0])).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ')} />
        {entry && <line x1={P} x2={W - P} y1={Y(entry)} y2={Y(entry)} stroke={CHART.seriesMuted} strokeDasharray="2 3" />}
        <line x1={mx} x2={mx} y1={P} y2={H - P} stroke={v.decision === 'allow' ? 'var(--verdict-allow)' : v.decision === 'deny' ? 'var(--verdict-deny)' : 'var(--verdict-revise)'} strokeWidth="1.5" />
        {entry && <circle cx={mx} cy={Y(entry)} r="4.5" fill={CHART.surface} stroke={CHART.seriesMuted} strokeWidth="1.8" />}
      </svg>
      <p className="mt-1 text-xs text-muted">Цена входа <span className={MONO}>{fmt(entry, 4)}</span>{band ? <> · коридор <span className={MONO}>{fmt(band[0], 2)} – {fmt(band[1], 2)}</span> (±{pct}%)</> : null}{inWin ? '' : ' · момент вне окна графика'}</p>

    </div>
  );
}

/** План выхода агента и чем он кончился. */
function ExitPlan({ v }: { v: Verdict }) {
  const { stop, take, hold_hours: hours, symbol } = v.intent;
  const deal = useApi<DealsView>(`/api/deals?symbol=${encodeURIComponent(symbol)}`).data?.items.find(d => d.id === v.id);
  const rows: [string, string][] = [];
  if (stop) rows.push(['Стоп', fmt(stop, priceDigits(stop))]);
  if (take) rows.push(['Цель', fmt(take, priceDigits(take))]);
  if (hours) rows.push(['Держать', `${hours.toLocaleString('ru-RU')} ч`]);
  if (deal && dealText(deal)) rows.push(['Итог', dealText(deal)]);
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm" data-exit-plan>
      {rows.map(([label, value]) => <div key={label} className="flex gap-1.5"><dt className="text-muted">{label}</dt><dd className={`text-ink ${MONO}`}>{value}</dd></div>)}
    </dl>
  );
}

const STAGES: [string, string][] = [['data', 'Контекст'], ['guard', 'Защитный слой'], ['ledger', 'Журнал']];
function Pipeline({ id }: { id: string }) {
  const timings = getTiming(id);
  if (!timings) return <p className="text-sm text-muted">Тайминги этого вердикта не сохранены: шлюз отдаёт их только в момент решения.</p>;
  const steps = STAGES.filter(([key]) => timings[key] != null);
  return <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">{steps.map(([key, label], i) => <span key={key} className="flex items-center gap-2">{i > 0 && <span className="text-faint">→</span>}<span className="rounded-md border border-line-strong bg-raised px-2 py-0.5"><span className="text-muted">{label}</span> <span className={MONO}>{fmt(timings[key], timings[key] < 10 ? 1 : 0)} мс</span></span></span>)}</p>;
}

export function VerdictDrawer({ id }: { id: string }) {
  const { v, err } = useVerdict(id), { openAgent, openRule, close } = useInspectorDrawer();
  const [tab, setTab] = useState<'overview' | 'payload'>('overview');
  const [replay, setReplay] = useState<ReplayResp | null>(null);
  const [replayErr, setReplayErr] = useState<string | null>(null);
  const [replayBusy, setReplayBusy] = useState(false);
  useEffect(() => { setReplay(null); setReplayErr(null); }, [id]);
  if (!v) return <Status loading={!err} error={err} />;
  const i = v.intent, bad = (v.checks ?? []).filter(c => c.status === 'fail' || c.status === 'warn');
  const runReplay = async () => {
    setReplayBusy(true);
    setReplayErr(null);
    try {
      setReplay(await api<ReplayResp>(`/api/replay?id=${encodeURIComponent(v.id)}`));
    } catch (e) {
      setReplayErr((e as Error).message);
    } finally {
      setReplayBusy(false);
    }
  };
  return (
    <>
      <Tabs tabs={[{ id: 'overview', label: 'Обзор' }, { id: 'payload', label: 'JSON' }]} value={tab} onChange={setTab} />
      {tab === 'overview' ? (
        <>
          <a href={`#journal/operation/${encodeURIComponent(v.id)}`} className="fx-btn" onClick={() => close()}>История операции ↗</a>
          <Section title="Намерение">
            <div className="flex flex-wrap items-center gap-3 text-sm"><Pill d={v.decision} /><span>{i.side === 'buy' ? 'Покупка' : 'Продажа'} <span className={MONO}>{i.symbol} × {quantity(i.quantity)}</span></span>
              <LinkBtn onClick={() => openAgent(v.agent_id)}>{v.agent_name}</LinkBtn><span className={`text-xs text-muted ${MONO}`}>{v.ts.replace('T', ' ').slice(0, 19)}</span></div>
            {i.stop || i.take ? <ExitPlan v={v} /> : null}
            {i.rationale && <p className="fx-note text-sm text-ink">{i.rationale}</p>}
          </Section>
          <Section title="Актив в момент намерения"><EntryChart v={v} /></Section>
          <Section title="Путь через модули"><Pipeline id={v.id} /></Section>
          <Section title="Доказательства">
            {v.policy_hash || v.data_snapshot_id ? (
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between gap-3"><dt className="text-muted">Версия политики</dt><dd className="text-right text-ink">{v.policy_version ?? '—'}</dd></div>
                {v.policy_hash ? <div><dt className="text-muted">policy_hash</dt><dd className={`break-all text-ink ${MONO}`}>{v.policy_hash}</dd></div> : null}
                {v.mandate_structure_hash ? <div><dt className="text-muted">mandate_structure_hash</dt><dd className={`break-all text-ink ${MONO}`}>{v.mandate_structure_hash}</dd></div> : null}
                {v.directive_hash ? <div><dt className="text-muted">directive_hash</dt><dd className={`break-all text-ink ${MONO}`}>{v.directive_hash}</dd></div> : null}
                {v.data_snapshot_id ? <div><dt className="text-muted">data_snapshot_id</dt><dd className={`break-all text-ink ${MONO}`}>{v.data_snapshot_id}</dd></div> : null}
                {v.approval_id ? <div><dt className="text-muted">approval_id</dt><dd className={`break-all text-ink ${MONO}`}>{v.approval_id}</dd></div> : null}
              </dl>
            ) : <p className="text-sm text-muted">Для этого вердикта снимок доказательств не сохранён.</p>}
            <button type="button" disabled={replayBusy || !v.data_snapshot_id} onClick={() => void runReplay()}
              className="fx-btn mt-1 inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-40">
              {replayBusy ? 'Пересчитываю…' : 'Пересчитать по снимку'}
            </button>
            {replayErr ? <p role="alert" className="text-xs text-deny">✕ {replayErr}</p> : null}
            {replay ? (
              <div className={`fx-note text-xs ${replay.ok && replay.matches ? 'border-allow/30 bg-allow/10 text-allow' : replay.ok ? 'border-revise/30 bg-revise/10 text-revise' : 'border-line text-muted'}`}>
                {replay.ok
                  ? `Пересчёт: ${replay.replay_decision ?? '—'}${replay.matches ? ' · совпадает' : ' · не совпадает'}${replay.engine_version_match === false ? ' · версия движка отличается' : ''}`
                  : `Статус: ${replay.status}${replay.reason ? ` · ${replay.reason}` : ''}`}
              </div>
            ) : null}
          </Section>
          <Section title="Почему так">
            {bad.length ? <ul className="space-y-2">{bad.map((c, k) => <li key={k} className="flex gap-2 text-sm"><span className={c.status === 'fail' ? 'text-deny' : 'text-revise'}>●</span>
              <span>{c.rule_id ? <LinkBtn onClick={() => openRule(c.rule_id!, v.id)}>{c.name ?? c.rule_id}</LinkBtn> : c.name}<span className="block text-muted">{c.message}</span></span></li>)}</ul>
              : <p className="text-sm text-ink">{v.reasons[0] ?? 'Все проверки пройдены.'}</p>}
            {v.ledger_hash && <p className={`break-all text-xs text-muted ${MONO}`}>sha256 {v.ledger_hash}</p>}
          </Section>
        </>
      ) : <Section title="Запрос и ответ шлюза"><Pre value={{ request: { intent: v.intent, context: v.context }, response: { id: v.id, decision: v.decision, reasons: v.reasons, checks: v.checks, agent_message: v.agent_message, ledger_hash: v.ledger_hash, policy_hash: v.policy_hash, policy_version: v.policy_version, mandate_structure_hash: v.mandate_structure_hash, directive_hash: v.directive_hash, data_snapshot_id: v.data_snapshot_id, approval_id: v.approval_id, timing_ms: getTiming(v.id) ?? null } }} /></Section>}
    </>);
}
