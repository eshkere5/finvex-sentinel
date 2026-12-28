import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import { GUIDE } from './guideText';
import './guide.css';

const KEY = 'finvex-stand-guide';
const REPO = 'https://github.com/eshkere5/finvex-sentinel';

const fromHash = () => {
  const section = location.hash.slice(1).split('/')[0];
  const id = ({ module: 'modules', verdicts: 'journal', audit: 'journal' } as Record<string, string>)[section] ?? (section || 'terminal');
  return Math.max(0, GUIDE.findIndex(g => g.id === id));
};

/** Панель пояснений: следует за разделом, при первом входе рассказывает о самом стенде. */
export function Guide() {
  const first = localStorage.getItem(KEY) === null;
  const [open, setOpen] = useState(first && window.innerWidth >= 1024);
  const [index, setIndex] = useState(first && !location.hash ? 0 : fromHash);
  const button = useRef<HTMLButtonElement>(null);
  const entry = GUIDE[index];

  useEffect(() => {
    const follow = () => setIndex(fromHash());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  const close = () => {
    localStorage.setItem(KEY, 'seen');
    setOpen(false);
    window.setTimeout(() => button.current?.focus(), 0);
  };
  const go = (step: number) => {
    const next = GUIDE[(index + step + GUIDE.length) % GUIDE.length];
    if (next.id === 'about') setIndex(0);
    else if (location.hash === `#${next.id}`) setIndex(fromHash());
    else location.hash = next.id;
  };

  if (!open) {
    return (
      <Button ref={button} className="stand-guide-button" onClick={() => setOpen(true)} aria-expanded={false}>
        <Icon name="info" size={14} />Пояснение
      </Button>
    );
  }
  return (
    <aside className="stand-guide" aria-label="Пояснение к разделу" onKeyDown={e => { if (e.key === 'Escape') close(); }}>
      <header>
        <h2>{entry.title}</h2>
        <Button variant="ghost" size="icon" aria-label="Закрыть пояснение" onClick={close}><Icon name="close" size={14} /></Button>
      </header>
      <dl>
        <dt>Что это</dt><dd>{entry.what}</dd>
        <dt>Как работает</dt><dd>{entry.how}</dd>
        <dt>Зачем</dt><dd>{entry.why}</dd>
        <dt>Попробуйте</dt><dd>{entry.try}</dd>
      </dl>
      <footer>
        <a href={REPO} target="_blank" rel="noreferrer">Код интерфейса<Icon name="external" size={12} /></a>
        <span>{index + 1} из {GUIDE.length}</span>
        <Button variant="ghost" size="icon" aria-label="Предыдущий раздел" onClick={() => go(-1)}><Icon name="arrow-right" size={14} className="rotate-180" /></Button>
        <Button size="icon" aria-label="Следующий раздел" onClick={() => go(1)}><Icon name="arrow-right" size={14} /></Button>
      </footer>
    </aside>
  );
}
