import { useState, type FormEvent } from 'react';
import { useModuleRegistry, type ModuleService } from '../core/moduleRegistry';
import { apiMessage } from '../lib/api';
import { Field, GhostButton, PrimaryButton, TextInput } from './ui/form';
import { Icon } from './ui/Icon';

const STATE: Record<ModuleService['state'], [string, string]> = {
  ok: ['Работает', 'bg-allow'], checking: ['Проверяется', 'bg-steel'], off: ['Выключен', 'bg-faint'], error: ['Не отвечает', 'bg-deny'],
};

function Row({ m, onError }: { m: ModuleService; onError: (text: string) => void }) {
  const unlink = useModuleRegistry(s => s.unlink);
  const [ask, setAsk] = useState(false);
  const [text, dot] = STATE[m.state];
  const remove = () => {
    if (!ask) { setAsk(true); return; }
    unlink(m.id).catch(e => onError(apiMessage(e, true)));
  };
  return (
    <li className="fx-row flex min-h-14 flex-wrap items-center gap-x-3.5 gap-y-2 px-3 py-2" data-module-link={m.id}>
      <span className="fx-mod-icon"><Icon name="modules" size={16} /></span>
      <a href={`#module/${m.id}`} className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{m.title}</span>
        <span className="block truncate text-xs text-muted">{m.url}</span>
      </a>
      <span className="inline-flex items-center gap-2 text-xs text-muted" title={m.error || undefined}>
        <i className={`h-1.5 w-1.5 rounded-full ${dot}`} aria-hidden />{text}
      </span>
      <GhostButton type="button" onClick={remove} onBlur={() => setAsk(false)} aria-label={`Отключить ${m.title}`}>{ask ? 'Точно отключить' : 'Отключить'}</GhostButton>
    </li>
  );
}

export function ModuleLinks() {
  const services = useModuleRegistry(s => s.services), canLink = useModuleRegistry(s => s.canLink), link = useModuleRegistry(s => s.link);
  const [url, setUrl] = useState(''), [key, setKey] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  if (!canLink) return null;
  const remote = services.filter(m => m.place === 'remote');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await link(url.trim(), key.trim()); setUrl(''); setKey(''); }
    catch (err) { setError(apiMessage(err)); }
    finally { setBusy(false); }
  };
  return (
    <section aria-label="Подключённые" className="fx-mod-group">
      <h2>Подключённые</h2>
      {remote.length ? <ul>{remote.map(m => <Row key={m.id} m={m} onError={setError} />)}</ul> : null}
      <form onSubmit={submit} className="grid items-end gap-3 px-3 pt-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <Field label="Адрес модуля"><TextInput value={url} onChange={e => setUrl(e.target.value)} placeholder="http://127.0.0.1:8792" spellCheck={false} required /></Field>
        <Field label="Ключ"><TextInput type="password" value={key} onChange={e => setKey(e.target.value)} autoComplete="off" spellCheck={false} /></Field>
        <PrimaryButton type="submit" busy={busy} disabled={!url.trim()}>Подключить</PrimaryButton>
      </form>
      {error ? <p role="alert" className="px-3 text-sm text-deny">{error}</p> : null}
    </section>
  );
}
