import { useState } from 'react';
import { DECISION_COLOR, DECISION_TEXT_COLOR, THEME } from '../../lib/theme';
import { DecisionIcon } from '../ui/DecisionMark';
import { CHART } from './chartTokens';
import { ChartTooltip } from './ChartTooltip';
import { DecisionLegend } from './ChartLegend';

const MONO = 'font-mono tabular-nums';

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
