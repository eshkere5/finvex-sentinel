import { useEffect, useState, type PointerEvent } from 'react';
import { useTerminalStore } from '../../store/useTerminalStore';
import { CHART } from '../charts/chartTokens';

import { EmptyState } from '../ui/StateBlock';

const MAX = 60;
const W = 360;
const H = 64;
const PL = 26;
const PR = 4;
const PT = 8;
const PB = 14;
const PW = W - PL - PR;
const PH = H - PT - PB;
const MONO = 'font-mono tabular-nums';

interface Sample {
  t: number;
  /** null — ни один включённый модуль не прислал avg_ms: это «нет данных», а не 0 мс. */
  lat: number | null;
  thr: number;
}

const clock = (t: number): string => new Date(t).toLocaleTimeString('ru-RU', { hour12: false });

function Spark({ samples, pick, unit, label, hover }: { samples: Sample[]; pick: (s: Sample) => number | null; unit: string; label: string; hover: number | null }) {
  const vals = samples.map(pick);
  const nums = vals.filter((v): v is number => v !== null);
  const max = Math.max(1, ...nums);
  const n = samples.length;
  const x = (i: number) => PL + (n <= 1 ? 0 : (i / (n - 1)) * PW);
  const y = (v: number) => PT + PH * (1 - v / max);
  let d = '';
  let pen = false;
  vals.forEach((v, i) => {
    if (v === null) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'} ${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
    pen = true;
  });
  const hv = hover !== null ? vals[hover] : null;
  const maxLabel = max.toLocaleString('ru-RU', { maximumFractionDigits: max < 10 ? 1 : 0 });
  return (
    <div className="relative">
      <span className={`pointer-events-none absolute left-0 top-0 text-xs text-faint ${MONO}`}>{maxLabel}</span>
      <span className={`pointer-events-none absolute bottom-0 left-0 text-xs text-faint ${MONO}`}>0</span>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full" role="img" aria-label={label} preserveAspectRatio="none">
        <line x1={PL} x2={W - PR} y1={PT + PH} y2={PT + PH} stroke={CHART.baseline} />
        <line x1={PL} x2={W - PR} y1={PT} y2={PT} stroke={CHART.gridFaint} strokeDasharray="2 4" />
        {d ? <path d={d} fill="none" stroke={CHART.series} strokeWidth="1.5" vectorEffect="non-scaling-stroke" /> : null}
        {n === 1 && nums.length ? <circle cx={x(0)} cy={y(nums[0])} r="3" fill={CHART.series} stroke={CHART.surface} strokeWidth="1.5" /> : null}
        {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1={PT} y2={PT + PH} stroke={CHART.crosshair} strokeDasharray="2 2" /> : null}
        {hover !== null && hv !== null ? <circle cx={x(hover)} cy={y(hv)} r="3" fill={CHART.series} stroke={CHART.surface} strokeWidth="1.5" /> : null}
        <title>{`${unit}. Точек: ${n}, максимум по шкале: ${maxLabel}.`}</title>
      </svg>
    </div>
  );
}

export function GatewayPulse() {
  const snapAt = useTerminalStore(s => s.snapAt);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const mods = useTerminalStore.getState().modules.filter(m => m.enabled);
    if (!mods.length) return;
    const lats = mods.map(m => m.avg_ms).filter((v): v is number => typeof v === 'number');
    const lat = lats.length ? lats.reduce((a, b) => a + b, 0) / lats.length : null;
    const thr = mods.reduce((a, m) => a + m.per_min, 0);
    setSamples(prev => [...prev, { t: snapAt, lat, thr }].slice(-MAX));
  }, [snapAt]);

  const n = samples.length;
  const last = n ? samples[n - 1] : null;
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (n < 2) return;
    const r = e.currentTarget.getBoundingClientRect();
    const idx = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
    setHover(idx >= 0 && idx < n ? idx : null);
  };
  const shown = hover !== null && hover < n ? samples[hover] : last;
  const latNums = samples.map(s => s.lat).filter((v): v is number => v !== null);
  const latLast = latNums.length ? latNums[latNums.length - 1] : null;
  const latMin = latNums.length ? Math.min(...latNums) : null;
  const latMax = latNums.length ? Math.max(...latNums) : null;
  const thrNums = samples.map(s => s.thr);
  const thrLast = thrNums.length ? thrNums[thrNums.length - 1] : null;
  const thrMax = thrNums.length ? Math.max(...thrNums) : null;

  return (
    <section aria-labelledby="pulse-h">
      <div className="mb-1 flex items-baseline justify-between">
        <h2 id="pulse-h" className="text-[15px] font-semibold text-ink">Работа шлюза</h2>
        <span className={`text-xs text-muted ${MONO}`}>{shown ? clock(shown.t) : ''}</span>
      </div>
      {n === 0 ? (
        <EmptyState
          compact
          icon="activity"
          title="Сбор замеров"
          description="Значения появятся после первого обновления."
        />
      ) : (
        <div onPointerMove={onMove} onPointerLeave={() => setHover(null)} className="border-y border-line py-2">
          <div className="flex items-baseline justify-between text-xs">
            <span className="text-muted">Средняя задержка модулей, мс</span>
            <span className={`text-ink ${MONO}`}>{shown?.lat != null ? `${shown.lat.toFixed(0)} мс` : 'нет замеров'}</span>
          </div>
          <Spark
            samples={samples}
            pick={s => s.lat}
            unit="средняя задержка модулей, мс"
            label={`Средняя задержка модулей, мс. Последнее ${latLast ?? '—'}, минимум ${latMin ?? '—'}, максимум ${latMax ?? '—'}.`}
            hover={hover}
          />
          <div className="mt-1 flex items-baseline justify-between text-xs">
            <span className="text-muted">Вызовы модулей, шт/мин</span>
            <span className={`text-ink ${MONO}`}>{shown ? shown.thr.toFixed(0) : '—'}</span>
          </div>
          <Spark
            samples={samples}
            pick={s => s.thr}
            unit="вызовы модулей в минуту"
            label={`Вызовы модулей в минуту. Последнее ${thrLast ?? '—'}, максимум ${thrMax ?? '—'}.`}
            hover={hover}
          />
          {n === 1 ? <p className="mt-1 text-xs text-faint">Первый замер; следующая точка — через несколько секунд.</p> : null}
        </div>
      )}
    </section>
  );
}
