import type { DrawingState, Tool } from './drawings';
import type { Placing } from './planLayer';

const TRADES: { id: Placing; label: string; path: string }[] = [
  { id: 'plan-level', label: 'Уровень с заявкой: купить, продать или сообщить', path: 'M2.5 10h9M14.5 7v6M11.5 10h6' },
  { id: 'plan-corridor', label: 'Коридор: купить внизу, продать наверху', path: 'M2.5 4.5h15M2.5 15.5h15M7 13V7M5 9l2-2 2 2M13 7v6M11 11l2 2 2-2' },
];

const ITEMS: { id: Tool; label: string; path: string }[] = [
  { id: 'trend', label: 'Линия тренда', path: 'M5 15 15 5M4 16h.01M16 4h.01' },
  { id: 'ray', label: 'Луч', path: 'M4 15 17 4M4 15h.01M10 9.9h.01' },
  { id: 'level', label: 'Горизонтальный уровень', path: 'M2.5 10h15M10 10h.01' },
  { id: 'rect', label: 'Прямоугольник', path: 'M4 5.5h12v9H4z' },
  { id: 'fib', label: 'Уровни Фибоначчи', path: 'M3 4h14M3 8h14M3 12h14M3 16h14' },
  { id: 'ruler', label: 'Линейка: изменение цены и число свечей', path: 'M10 3v14M7 6l3-3 3 3M7 14l3 3 3-3' },
];

const button = 'grid h-8 w-8 shrink-0 place-items-center rounded-sm text-muted hover:bg-raised hover:text-ink ' +
  'disabled:opacity-40 disabled:hover:bg-transparent aria-pressed:bg-steel/20 aria-pressed:text-steel-200';

function Glyph({ path }: { path: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
  );
}

export function DrawTools({ state, placing, onPlace, onPick, onUndo, onRemove, onClear }: {
  state: DrawingState; placing: Placing | null; onPlace: (mode: Placing | null) => void; onPick: (tool: Tool) => void; onUndo: () => void; onRemove: () => void; onClear: () => void;
}) {
  return (
    <div role="toolbar" aria-orientation="vertical" aria-label="Торговля и рисование на графике" data-drawings={state.count}
      className="flex w-10 shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-line bg-raised/40 py-1.5">
      {TRADES.map(({ id, label, path }) => (
        <button key={id} type="button" className={`${button} text-steel-200`} title={label} aria-label={label} data-tool={id}
          aria-pressed={placing === id} onClick={() => onPlace(placing === id ? null : id)}><Glyph path={path} /></button>
      ))}
      <span className="my-1 h-px w-6 shrink-0 bg-line-strong" aria-hidden="true" />
      {ITEMS.map(({ id, label, path }) => (
        <button key={id} type="button" className={button} title={label} aria-label={label} data-tool={id}
          aria-pressed={state.tool === id} onClick={() => onPick(id)}><Glyph path={path} /></button>
      ))}
      <span className="my-1 h-px w-6 shrink-0 bg-line-strong" aria-hidden="true" />
      <button type="button" className={button} title="Отменить (Ctrl+Z)" aria-label="Отменить последнее действие"
        disabled={!state.canUndo} onClick={onUndo}><Glyph path="M7 5 3.5 8.5 7 12M4 8.5h8a4 4 0 0 1 0 8H9" /></button>
      <button type="button" className={button} title="Удалить выбранное (Delete)" aria-label="Удалить выбранный рисунок"
        disabled={!state.selected} onClick={onRemove}><Glyph path="M6 6l8 8M14 6l-8 8" /></button>
      <button type="button" className={button} title="Стереть все рисунки" aria-label="Стереть все рисунки"
        disabled={!state.count} onClick={onClear}><Glyph path="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6" /></button>
    </div>
  );
}
