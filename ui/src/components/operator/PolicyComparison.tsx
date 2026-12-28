import { useState } from 'react';
import { DecisionBadge } from '../ui/DecisionMark';
import type { DecisionKind } from '../../types/terminal';
import profiles from './policies.json';

type Row = (typeof profiles)[number]['rows'][number];

function Result({ row }: { row: Row }) {
  return <div className="min-w-0">
    <DecisionBadge d={row.decision as DecisionKind} />
    {row.reasons.map((reason, index) => <p key={index} className="mt-1 text-xs leading-relaxed text-muted">{reason}</p>)}
  </div>;
}

export function PolicyComparison() {
  const [left, setLeft] = useState(0);
  const [right, setRight] = useState(1);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const rows = profiles[left].rows.map((a, i) => {
    const b = profiles[right].rows[i];
    return { a, b, changed: a.decision !== b.decision || a.codes.join() !== b.codes.join() };
  });
  const count = rows.filter(r => r.changed).length;
  return <details className="fx-note min-w-0" data-policy-report>
    <summary className="cursor-pointer text-sm font-medium text-ink">
      Сравнить правила <span className="ml-2 text-xs font-normal text-muted">{rows.length} учебных сценариев</span>
    </summary>
    <div className="pt-4">
      <p className="mb-4 text-xs leading-relaxed text-muted">
        Учебный портфель: 1 000 000 ₽ и 300 акций SBER. Действующие правила не меняются.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {[left, right].map((value, index) => <label className="min-w-0 text-xs text-muted" key={index}>
          {index ? 'Вариант Б' : 'Вариант А'}
          <select className="fx-field mt-1 block w-full min-w-0" value={value}
            onChange={e => (index ? setRight : setLeft)(Number(e.target.value))}>
            {profiles.map((p, n) => <option key={p.name} value={n}>{p.name}</option>)}
          </select>
        </label>)}
      </div>
      <div className="my-4 flex flex-wrap items-center justify-between gap-2 text-sm">
        <p role="status" className="font-medium text-ink" data-policy-count>Изменились решения или причины · {count} из {rows.length}</p>
        <label className="flex min-h-9 items-center gap-2 text-xs text-muted">
          <input type="checkbox" checked={onlyChanged} onChange={e => setOnlyChanged(e.target.checked)} />Только отличия
        </label>
      </div>
      {onlyChanged && !count && <p className="text-sm text-muted">На этих сценариях различий нет.</p>}
      {rows.filter(row => !onlyChanged || row.changed).map(({ a, b, changed }) => (
        <div key={a.name} className="grid grid-cols-2 gap-3 py-3 lg:grid-cols-[1fr_1.5fr_1.5fr]">
          <h3 className="col-span-2 text-sm text-ink lg:col-span-1">{a.name}
            {changed && <span className="ml-2 text-xs text-revise lg:ml-0 lg:block">Изменение</span>}</h3>
          <Result row={a} /><Result row={b} />
        </div>
      ))}
    </div>
  </details>;
}
