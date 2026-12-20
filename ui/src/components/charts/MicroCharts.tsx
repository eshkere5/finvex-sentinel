import { useState } from 'react';
import { DECISION_COLOR, DECISION_TEXT_COLOR, THEME } from '../../lib/theme';
import { DecisionIcon } from '../ui/DecisionMark';
import { CHART } from './chartTokens';
import { ChartTooltip } from './ChartTooltip';
import { DecisionLegend } from './ChartLegend';

const MONO = 'font-mono tabular-nums';

export interface TimelineBucket {
  minKey: number;
  label: string;
  allow: number;
  revise: number;
  deny: number;
  needs: number;
  singleVerdictId?: string;
}

function CountTriplet({ allow, revise, deny }: { allow: number; revise: number; deny: number }) {
  const items = [
    ['allow', allow],
    ['revise', revise],
    ['deny', deny],
  ] as const;
  return (
    <span className={`inline-flex gap-3 ${MONO}`}>
      {items.map(([k, v]) => (
        <span key={k} className="inline-flex items-center gap-1" style={{ color: DECISION_COLOR[k] }}>
          <DecisionIcon d={k} size={12} />
          {v}
        </span>
      ))}
    </span>
  );
}

/** Decisions by interval. Bars are stacked by verdict, unit is verdicts per interval. */
export function DecisionTimelineChart({
  buckets,
  activeMinKey,
  onSelectMinute,
  onOpenVerdict,
  emptyText,
  height = 240,
}: {
  buckets: TimelineBucket[];
  activeMinKey: number | null;
  onSelectMinute: (minKey: number | null) => void;
  onOpenVerdict: (verdictId: string) => void;
  emptyText: string;
  height?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [focusIdx, setFocusIdx] = useState<number | null>(null);
  const W = 900;
  const H = height;
  const PL = 32;
  const PR = 8;
  const PT = 12;
  const PB = 30;
  const plotW = W - PL - PR;
  const plotH = H - PT - PB;

  const totals = buckets.map(b => b.allow + b.revise + b.deny + b.needs);
  const sumAll = totals.reduce((a, b) => a + b, 0);
  const dataMax = Math.max(1, ...totals);
  const maxVal = dataMax + (dataMax >= 4 ? Math.ceil(dataMax * 0.2) : 1);
  const stepX = plotW / Math.max(1, buckets.length);
  const cx = (i: number) => PL + (i + 0.5) * stepX;
  const every = Math.max(1, Math.ceil(buckets.length / 8));
  const barW = Math.max(3, Math.min(18, stepX * 0.56));
  const yBase = PT + plotH;
  const yOf = (v: number) => PT + plotH * (1 - v / maxVal);
  const hovered = hoverIdx !== null ? buckets[hoverIdx] : null;
  const windowText = buckets.length ? `${buckets[0].label}–${buckets[buckets.length - 1].label}` : 'окно пусто';

  const activate = (i: number) => {
    const b = buckets[i];
    if (totals[i] === 1 && b.singleVerdictId) onOpenVerdict(b.singleVerdictId);
    else onSelectMinute(activeMinKey === b.minKey ? null : b.minKey);
  };

  return (
    <div className="relative select-none" onMouseLeave={() => setHoverIdx(null)}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full overflow-visible"
        role="group"
        aria-label={`Столбцы вердиктов, шт., по ${buckets.length} интервалам. ${windowText}.`}
      >
        <line x1={PL} x2={W - PR} y1={yBase} y2={yBase} stroke={CHART.baseline} />
        {sumAll > 0 ? (
          <>
            <line x1={PL} x2={W - PR} y1={yOf(maxVal)} y2={yOf(maxVal)} stroke={CHART.gridFaint} strokeDasharray="2 4" />
            <text x={PL - 7} y={yOf(maxVal) + 3.5} textAnchor="end" fill={CHART.axis} fontSize={CHART.tick} fontFamily={CHART.font}>
              {maxVal}
            </text>
          </>
        ) : null}
        <text x={PL - 7} y={yBase + 3.5} textAnchor="end" fill={CHART.axis} fontSize={CHART.tick} fontFamily={CHART.font}>
          0
        </text>

        {buckets.map((b, i) => {
          const x = cx(i);
          const total = totals[i];
          const active = activeMinKey === b.minKey;
          const hover = hoverIdx === i;
          const focused = focusIdx === i;
          const hA = (b.allow / maxVal) * plotH;
          const hR = (b.revise / maxVal) * plotH;
          const hD = (b.deny / maxVal) * plotH;
          return (
            <g
              key={b.minKey}
              className="cursor-pointer"
              tabIndex={total ? 0 : -1}
              role="button"
              aria-pressed={active}
              aria-label={`${b.label}: разрешено ${b.allow}, доработать ${b.revise}, отклонено ${b.deny}`}
              onMouseEnter={() => setHoverIdx(i)}
              onFocus={() => { setHoverIdx(i); setFocusIdx(i); }}
              onBlur={() => { setHoverIdx(null); setFocusIdx(null); }}
              onClick={() => activate(i)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  activate(i);
                }
              }}
            >
              <rect
                x={x - stepX / 2}
                y={PT}
                width={stepX}
                height={plotH + PB}
                fill={active ? CHART.band : hover ? CHART.hover : 'transparent'}
              />
              {focused ? (
                <rect x={x - stepX / 2 + 1} y={PT + 1} width={stepX - 2} height={plotH + PB - 2} fill="none" stroke={CHART.focus} strokeWidth={1.25} />
              ) : null}
              <g className="fx-bar-rise" style={{ animationDelay: `${Math.min(i, 24) * 28}ms` }}>
                {b.allow > 0 ? <rect x={x - barW / 2} y={yBase - hA} width={barW} height={Math.max(2, hA)} fill={DECISION_COLOR.allow} /> : null}
                {b.revise > 0 ? <rect x={x - barW / 2} y={yBase - hA - hR} width={barW} height={Math.max(2, hR)} fill={DECISION_COLOR.revise} /> : null}
                {b.deny > 0 ? <rect x={x - barW / 2} y={yBase - hA - hR - hD} width={barW} height={Math.max(2, hD)} fill={DECISION_COLOR.deny} /> : null}
              </g>
              {active ? <rect x={x - stepX / 2 + 0.5} y={yBase + 2} width={stepX - 1} height={2} fill={CHART.focus} /> : null}
              {i % every === 0 || active || hover || focused ? (
                <text x={x} y={H - 8} textAnchor="middle" fill={active || hover || focused ? CHART.series : CHART.axis} fontSize={CHART.tick} fontFamily={CHART.font}>
                  {b.label}
                </text>
              ) : null}
            </g>
          );
        })}

        {sumAll === 0 ? (
          <text x={PL + plotW / 2} y={PT + plotH / 2} textAnchor="middle" fill={CHART.axis} fontSize={CHART.label} fontFamily={CHART.fontSans}>
            {emptyText}
          </text>
        ) : null}
      </svg>

      {hovered && hoverIdx !== null && totals[hoverIdx] > 0 ? (
        <ChartTooltip xPct={((cx(hoverIdx) / W) * 100)}>
          <span className={`mr-3 text-faint ${MONO}`}>{hovered.label}</span>
          <CountTriplet allow={hovered.allow} revise={hovered.revise} deny={hovered.deny} />
          <span className="ml-1 text-faint">шт.</span>
        </ChartTooltip>
      ) : null}

      <DecisionLegend className="mt-2" />
    </div>
  );
}

const SERIES = [
  { key: 'allow' as const, label: 'Разрешено' },
  { key: 'revise' as const, label: 'Доработать' },
  { key: 'deny' as const, label: 'Отклонено' },
];

/** Three verdict series over time. Hovering the plot brings one series forward. */
/** Verdicts by interval as grouped bars; a bar rises whenever its value changes. */
export function VerdictSeriesChart({
  buckets, activeMinKey, onSelectMinute, onOpenVerdict, emptyText, height = 280,
}: {
  buckets: TimelineBucket[];
  activeMinKey: number | null;
  onSelectMinute: (minKey: number | null) => void;
  onOpenVerdict: (verdictId: string) => void;
  emptyText: string;
  height?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverSeries, setHoverSeries] = useState<'allow' | 'revise' | 'deny' | null>(null);
  const W = 1100, H = height, PL = 36, PR = 14, PT = 26, PB = 28;
  const plotW = W - PL - PR;
  const plotH = H - PT - PB;
  const totals = buckets.map(b => b.allow + b.revise + b.deny + b.needs);
  const dataMax = Math.max(1, ...buckets.map(b => Math.max(b.allow, b.revise, b.deny)));
  const scaleMax = dataMax + (dataMax >= 4 ? Math.ceil(dataMax * 0.2) : 1);
  const stepX = plotW / Math.max(1, buckets.length);
  const cx = (i: number) => PL + (i + 0.5) * stepX;
  const yOf = (v: number) => PT + plotH * (1 - v / scaleMax);
  const yBase = PT + plotH;
  const tick = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  const every = Math.max(1, Math.ceil(buckets.length / 8));
  const groupW = Math.max(4, Math.min(stepX * 0.72, 30));
  const barW = Math.max(3, (groupW - 2.4) / 3);
  const hovered = hoverIdx !== null ? buckets[hoverIdx] : null;
  const activate = (i: number) => {
    const b = buckets[i];
    if (totals[i] === 1 && b.singleVerdictId) onOpenVerdict(b.singleVerdictId);
    else onSelectMinute(activeMinKey === b.minKey ? null : b.minKey);
  };

  return (
    <div className="relative select-none">
      <div className="mb-2 flex flex-wrap gap-2" role="group" aria-label="Серии решений">
        {SERIES.map(s => (
          <button key={s.key} type="button" aria-pressed={hoverSeries === s.key}
            onMouseEnter={() => setHoverSeries(s.key)} onMouseLeave={() => setHoverSeries(null)}
            onFocus={() => setHoverSeries(s.key)} onBlur={() => setHoverSeries(null)}
            className={`inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-xs transition-opacity ${hoverSeries && hoverSeries !== s.key ? 'opacity-35' : ''}`}
            style={{ color: DECISION_COLOR[s.key], borderColor: hoverSeries === s.key ? DECISION_COLOR[s.key] : 'var(--border-subtle)' }}>
            <DecisionIcon d={s.key} size={9} />{s.label}
          </button>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="group"
        aria-label={`Столбцы решений по ${buckets.length} интервалам: разрешено ${buckets.reduce((n, b) => n + b.allow, 0)}, доработать ${buckets.reduce((n, b) => n + b.revise, 0)}, отклонено ${buckets.reduce((n, b) => n + b.deny, 0)}.`}
        onPointerMove={e => {
          if (!buckets.length) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - rect.left) / rect.width) * W;
          const i = Math.max(0, Math.min(buckets.length - 1, Math.floor((px - PL) / stepX)));
          setHoverIdx(i);
          const local = px - (cx(i) - groupW / 2);
          setHoverSeries(local >= 0 && local <= groupW
            ? SERIES[Math.min(2, Math.floor(local / (groupW / 3)))].key
            : null);
        }}
        onPointerLeave={() => { setHoverIdx(null); setHoverSeries(null); }}>
        {[0, scaleMax / 2, scaleMax].map(v => (
          <g key={v}>
            <line x1={PL} x2={W - PR} y1={yOf(v)} y2={yOf(v)} stroke={v === 0 ? CHART.baseline : CHART.gridFaint} strokeDasharray={v === 0 ? undefined : '2 4'} />
            <text x={PL - 7} y={yOf(v) + 3.5} textAnchor="end" fill={CHART.axis} fontSize={CHART.tick} fontFamily={CHART.font}>{tick(v)}</text>
          </g>
        ))}
        {buckets.map((b, i) => (
          <rect key={`band-${b.minKey}`} x={cx(i) - stepX / 2} y={PT} width={stepX} height={plotH}
            fill={activeMinKey === b.minKey ? CHART.band : hoverIdx === i ? CHART.hover : 'transparent'} />
        ))}
        {SERIES.map((s, si) => (
          <g key={s.key}>
            {buckets.map((b, i) => {
              const value = b[s.key];
              if (!value) return null;
              const h = Math.max(1.5, (value / scaleMax) * plotH);
              const x = cx(i) - groupW / 2 + si * (barW + 1.2);
              return (
                <rect key={`${b.minKey}-${s.key}-${value}`} className="fx-bar-rise"
                  style={{ animationDelay: `${Math.min(i * 14 + si * 40, 640)}ms` }}
                  x={x} y={yBase - h} width={barW} height={h} rx={1.2}
                  fill={DECISION_COLOR[s.key]}
                  opacity={hoverSeries ? (hoverSeries === s.key ? 1 : 0.28) : 0.9} />
              );
            })}
          </g>
        ))}
        {buckets.map((b, i) => (
          <g key={b.minKey} tabIndex={totals[i] ? 0 : -1} role="button" aria-pressed={activeMinKey === b.minKey}
            aria-label={`${b.label}: разрешено ${b.allow}, доработать ${b.revise}, отклонено ${b.deny}`}
            onFocus={() => setHoverIdx(i)} onBlur={() => setHoverIdx(null)}
            onClick={() => activate(i)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(i); } }}>
            <rect x={cx(i) - stepX / 2} y={PT} width={stepX} height={plotH + PB - 2} fill="transparent" />
          </g>
        ))}
        {buckets.map((b, i) => i % every === 0 || i === hoverIdx ? (
          <text key={`t-${b.minKey}`} x={cx(i)} y={H - 8} textAnchor="middle" fill={i === hoverIdx ? CHART.series : CHART.axis} fontSize={CHART.tick} fontFamily={CHART.font}>{b.label}</text>
        ) : null)}
        {!totals.some(Boolean) ? <text x={PL + plotW / 2} y={PT + plotH / 2} textAnchor="middle" fill={CHART.axis} fontSize={CHART.label} fontFamily={CHART.fontSans}>{emptyText}</text> : null}
      </svg>
      {hovered && hoverIdx !== null && totals[hoverIdx] > 0 ? (
        <ChartTooltip xPct={(cx(hoverIdx) / W) * 100}>
          <span className={`mr-3 text-faint ${MONO}`}>{hovered.label}</span>
          <CountTriplet allow={hovered.allow} revise={hovered.revise} deny={hovered.deny} />
          <span className="ml-1 text-faint">шт.</span>
        </ChartTooltip>
      ) : null}
    </div>
  );
}

const PIE_SERIES = [
  { key: 'allow' as const, label: 'Допуск' },
  { key: 'revise' as const, label: 'Правка' },
  { key: 'deny' as const, label: 'Отказ' },
];

/** Pie with a direct label and share for every slice; the centre keeps the total. */
export function VerdictPie({ allow, revise, deny }: { allow: number; revise: number; deny: number }) {
  const [hover, setHover] = useState<'allow' | 'revise' | 'deny' | null>(null);
  const total = allow + revise + deny;
  const W = 360;
  const H = 212;
  const CX = 172;
  const CY = 106;
  const R = 64;
  const IR = 40;
  const values = { allow, revise, deny };
  const data = PIE_SERIES.map(s => ({ ...s, value: values[s.key] }));
  const shown = data.filter(d => d.value > 0);
  const gap = shown.length > 1 ? 1.6 : 0;
  const polar = (radius: number, deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: CX + radius * Math.cos(rad), y: CY + radius * Math.sin(rad) };
  };
  let cursor = -90;
  const slices = data.map(d => {
    const sweep = total ? (d.value / total) * 360 : 0;
    const start = cursor;
    cursor += sweep;
    return { ...d, start, sweep, a0: start + gap / 2, a1: start + sweep - gap / 2, mid: start + sweep / 2 };
  });
  const labels = slices
    .filter(s => s.value > 0)
    .map(s => {
      const right = Math.cos((s.mid * Math.PI) / 180) >= 0;
      return {
        key: s.key,
        label: s.label,
        value: s.value,
        pct: (s.value / total) * 100,
        color: DECISION_TEXT_COLOR[s.key],
        right,
        anchor: polar(R + 3, s.mid),
        elbow: polar(R + 17, s.mid),
        x: right ? CX + R + 24 : CX - R - 24,
        labelY: polar(R + 17, s.mid).y,
      };
    });
  for (const right of [true, false]) {
    const group = labels.filter(l => l.right === right).sort((a, b) => a.labelY - b.labelY);
    let prev = -Infinity;
    for (const l of group) {
      l.labelY = Math.max(16, l.labelY, prev + 34);
      prev = l.labelY;
    }
    const overflow = (group[group.length - 1]?.labelY ?? 0) - (H - 18);
    if (overflow > 0) for (const l of group) l.labelY -= overflow;
  }
  const dim = (key: string) => hover !== null && hover !== key;
  const zeroNotes = [
    allow === 0 ? 'допусков' : null,
    revise === 0 ? 'правок' : null,
    deny === 0 ? 'отказов' : null,
  ].filter(Boolean);
  return (
    <div className="relative mx-auto w-full max-w-[340px] select-none" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img"
        aria-label={total
          ? `Всего ${total} решений: допуск ${allow}, правка ${revise}, отказ ${deny}.`
          : 'Решений пока нет.'}>
        <circle cx={CX} cy={CY} r={(R + IR) / 2} fill="none" stroke={CHART.track} strokeWidth={R - IR} />
        {slices.map(s => {
          if (!s.value || !total) return null;
          const active = hover === s.key;
          const color = DECISION_COLOR[s.key];
          if (s.value === total) {
            return (
              <circle key={s.key} cx={CX} cy={CY} r={(R + IR) / 2} fill="none" stroke={color}
                strokeWidth={R - IR} opacity={dim(s.key) ? 0.4 : 1}
                onMouseEnter={() => setHover(s.key)} />
            );
          }
          const p0 = polar(R, s.a0);
          const p1 = polar(R, s.a1);
          const p2 = polar(IR, s.a1);
          const p3 = polar(IR, s.a0);
          const large = s.sweep > 180 ? 1 : 0;
          return (
            <path key={s.key}
              d={`M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${R} ${R} 0 ${large} 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} L ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} A ${IR} ${IR} 0 ${large} 0 ${p3.x.toFixed(2)} ${p3.y.toFixed(2)} Z`}
              fill={color} opacity={dim(s.key) ? 0.4 : 1}
              stroke={active ? THEME.ink : 'transparent'} strokeWidth={active ? 1 : 0}
              className="cursor-default transition-opacity" onMouseEnter={() => setHover(s.key)} />
          );
        })}
        <text x={CX} y={CY - 2} textAnchor="middle" fill={THEME.ink} fontSize="23" fontWeight="600" fontFamily={CHART.font}>{total}</text>
        <text x={CX} y={CY + 17} textAnchor="middle" fill={THEME.ink3} fontSize="10" fontFamily={CHART.fontSans}>всего</text>
        {labels.map(l => (
          <g key={l.key} opacity={dim(l.key) ? 0.35 : 1} className="transition-opacity"
            onMouseEnter={() => setHover(l.key)}>
            <polyline
              points={`${l.anchor.x.toFixed(1)},${l.anchor.y.toFixed(1)} ${l.elbow.x.toFixed(1)},${l.elbow.y.toFixed(1)} ${(l.x + (l.right ? -6 : 6)).toFixed(1)},${l.labelY.toFixed(1)}`}
              fill="none" stroke={l.color} strokeOpacity="0.55" strokeWidth="1" />
            <text x={l.x} y={l.labelY - 2} textAnchor={l.right ? 'start' : 'end'} fill={l.color}
              fontSize="11" fontFamily={CHART.fontSans}>{l.label}</text>
            <text x={l.x} y={l.labelY + 12} textAnchor={l.right ? 'start' : 'end'} fontFamily={CHART.font} fontSize="11">
              <tspan fill={THEME.ink} fontWeight="600">{l.value}</tspan>
              <tspan fill={THEME.ink3}> · {l.pct.toFixed(0)}%</tspan>
            </text>
          </g>
        ))}
        {!total ? <text x={CX} y={CY + 38} textAnchor="middle" fill={THEME.ink3} fontSize="10" fontFamily={CHART.fontSans}>нет решений</text> : null}
      </svg>
      {total > 0 && zeroNotes.length ? (
        <p className="mt-1 text-center text-[11px] text-faint">Без {zeroNotes.join(' · ')}</p>
      ) : null}
    </div>
  );
}

/** One 100% verdict strip plus labelled numbers. */
export function VerdictSplit({ allow, revise, deny }: { allow: number; revise: number; deny: number }) {
  const total = allow + revise + deny;
  const items = [
    ['allow', allow, 'Разрешено'],
    ['revise', revise, 'Доработать'],
    ['deny', deny, 'Отклонено'],
  ] as const;
  return (
    <div>
      <div className="flex h-3 bg-raised" role="img" aria-label={`Разрешено ${allow}, доработать ${revise}, отклонено ${deny}`}>
        {total > 0 ? items.map(([k, v]) => <i key={k} style={{ width: `${(v / total) * 100}%`, background: DECISION_COLOR[k] }} />) : null}
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-3">
        {items.map(([k, v, label]) => (
          <div key={k}>
            <dt className="flex items-center gap-1.5 text-xs" style={{ color: DECISION_TEXT_COLOR[k] }}>
              <DecisionIcon d={k} size={12} />
              {label}
            </dt>
            <dd className={`text-base text-ink ${MONO}`}>
              {v}
              <span className="ml-1.5 text-xs text-faint">{total ? `${Math.round((v / total) * 100)}%` : ''}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export interface SparkBucket {
  label: string;
  allow: number;
  revise: number;
  deny: number;
}

/** Stacked activity bars for the selected agent. CSS-sized so labels stay legible at any width. */
export function ActivitySparkline({ buckets }: { buckets: SparkBucket[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const totals = buckets.map(b => b.allow + b.revise + b.deny);
  const max = Math.max(1, ...totals);
  const total = totals.reduce((sum, n) => sum + n, 0);
  const hb = hover !== null ? buckets[hover] : null;
  const aria = `История вердиктов по ${buckets.length} интервалам: всего ${total}, разрешено ${buckets.reduce((s, b) => s + b.allow, 0)}, доработать ${buckets.reduce((s, b) => s + b.revise, 0)}, отклонено ${buckets.reduce((s, b) => s + b.deny, 0)}.`;
  return (
    <div className="relative select-none" onMouseLeave={() => setHover(null)}>
      <div className="flex h-[132px] items-end gap-1.5 border-b border-line" role="img" aria-label={aria}>
        {buckets.map((b, i) => {
          const sum = totals[i];
          const dimmed = hover !== null && hover !== i;
          return (
            <div key={`${b.label}-${i}`} className="relative flex h-full flex-1 items-end justify-center"
              onMouseEnter={() => setHover(i)}>
              {hover === i ? <span className="pointer-events-none absolute inset-0" style={{ background: CHART.hover }} aria-hidden /> : null}
              {sum > 0 ? (
                <div className="relative flex w-full max-w-[44px] flex-col-reverse overflow-hidden rounded-t-[2px] transition-opacity duration-150"
                  style={{ height: `${Math.max(4, (sum / max) * 100)}%`, opacity: dimmed ? 0.45 : 1 }}>
                  {b.allow > 0 ? <i style={{ height: `${(b.allow / sum) * 100}%`, background: DECISION_COLOR.allow }} /> : null}
                  {b.revise > 0 ? <i style={{ height: `${(b.revise / sum) * 100}%`, background: DECISION_COLOR.revise }} /> : null}
                  {b.deny > 0 ? <i style={{ height: `${(b.deny / sum) * 100}%`, background: DECISION_COLOR.deny }} /> : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex gap-1.5">
        {buckets.map((b, i) => (
          <span key={`t-${b.label}-${i}`}
            className={`flex-1 text-center text-[10px] tabular-nums ${hover === i ? 'text-ink' : 'text-faint'}`}>
            {b.label}
          </span>
        ))}
      </div>
      {hb && hover !== null ? (
        <ChartTooltip xPct={((hover + 0.5) / buckets.length) * 100}>
          <span className={`mr-2 text-faint ${MONO}`}>{hb.label}</span>
          <CountTriplet allow={hb.allow} revise={hb.revise} deny={hb.deny} />
          <span className="ml-1 text-faint">шт.</span>
        </ChartTooltip>
      ) : null}
      <DecisionLegend className="mt-2" compact />
    </div>
  );
}
