import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { entryKey, useInspectorStore, type InspectorEntry } from '../../store/useInspectorStore';
import { MONO } from './tokens';
import { VerdictDrawer } from './VerdictDrawer';
import { AgentDrawer } from './AgentDrawer';
import { RuleDrawer } from './RuleDrawer';
import { ModuleApiDrawer } from './ModuleApiDrawer';

const WIDTH = 560;
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable);

export function InspectorDrawer() {
  const stack = useInspectorStore(s => s.stack), mode = useInspectorStore(s => s.mode);
  const { close, back, step, setMode } = useInspectorStore.getState();
  const top = stack[stack.length - 1] as InspectorEntry | undefined;
  const [present, setPresent] = useState(false), [shown, setShown] = useState(false);
  const panel = useRef<HTMLElement>(null), lastFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (top) { lastFocus.current ??= document.activeElement as HTMLElement | null; setPresent(true); const r = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(r); }
    setShown(false); const t = window.setTimeout(() => setPresent(false), 200); lastFocus.current?.focus?.(); lastFocus.current = null; return () => window.clearTimeout(t);
  }, [!!top]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.documentElement.style.setProperty('--inspector-w', top && mode === 'push' ? `${WIDTH}px` : '0px');
    return () => document.documentElement.style.setProperty('--inspector-w', '0px');
  }, [top, mode]);

  useEffect(() => {
    if (present && shown) panel.current?.focus({ preventScroll: true });
  }, [present, shown]);

  useEffect(() => {
    if (!top) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (typing(e.target)) (e.target as HTMLElement).blur(); else close(); return; }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !typing(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); }
      if (e.key === 'Tab' && panel.current && mode === 'overlay') {
        const f = panel.current.querySelectorAll<HTMLElement>('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])');
        if (f.length) { const a = f[0], z = f[f.length - 1]; if (e.shiftKey && (document.activeElement === a || document.activeElement === panel.current)) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [top, mode, close, step]);

  if (!present || !top) return null;
  const title = { verdict: 'Вердикт', agent: 'Агент', rule: 'Правило', module: 'Модуль и API' }[top.type];
  return createPortal(
    <>
      {mode === 'overlay' && <div className={`fixed inset-0 z-40 bg-overlay transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`} onClick={close} aria-hidden />}
      <aside ref={panel} tabIndex={-1} role="dialog" aria-modal={mode === 'overlay'} aria-label={title}
        className={`fixed inset-y-0 right-0 z-50 flex w-[min(560px,100vw)] flex-col overscroll-contain border-l border-line bg-card text-ink shadow-drawer transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${shown ? 'translate-x-0' : 'translate-x-full'}`}>
        <header className="flex items-center gap-2 border-b border-line px-4 py-3">
          {stack.length > 1 && <button onClick={back} className="rounded-lg border border-control px-2 py-1 text-xs text-ink hover:bg-raised" aria-label="Назад">← Назад</button>}
          <h2 className="flex-1 truncate text-sm font-semibold">{title}<span className={`ml-2 text-xs font-normal text-muted ${MONO}`}>{top.id}</span></h2>
          <button onClick={() => setMode(mode === 'overlay' ? 'push' : 'overlay')} className="rounded-lg border border-control px-2 py-1 text-xs text-muted hover:bg-raised" title="Затемнение или сдвиг страницы">{mode === 'overlay' ? 'Затемнение' : 'Сдвиг'}</button>
          <button onClick={close} className="rounded-lg border border-control px-2 py-1 text-xs text-ink hover:bg-raised" aria-label="Закрыть (Esc)">Esc</button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" key={entryKey(top)}>
          {top.type === 'verdict' && <VerdictDrawer id={top.id} />}
          {top.type === 'agent' && <AgentDrawer id={top.id} />}
          {top.type === 'rule' && <RuleDrawer id={top.id} />}
          {top.type === 'module' && <ModuleApiDrawer id={top.id} />}
        </div>
      </aside>
    </>, document.body);
}
