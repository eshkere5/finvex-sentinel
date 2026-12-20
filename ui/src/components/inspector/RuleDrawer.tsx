import { useEffect, useState } from 'react';
import { api, useApi } from '../../lib/api';
import { fmt, MONO } from './tokens';
import { Section, Status } from './shared';
import type { RulesResp } from './types';

export function RuleDrawer({ id }: { id: string }) {
  const { data, error, loading, reload } = useApi<RulesResp>('/api/rules');
  const meta = data?.meta.find(m => m.id === id), cur = data?.rules[id];
  const [enabled, setEnabled] = useState(false), [raw, setRaw] = useState(''), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (cur && meta) { setEnabled(!!cur.enabled); setRaw(meta.kind === 'list' ? ((cur.value as string[]) ?? []).join(', ') : String(cur.value ?? '')); setMsg(null); } }, [cur, meta]);
  if (!data || !meta || !cur) return <Status loading={loading} error={error ?? (data ? `Правило «${id}» не найдено.` : null)} />;
  const parse = (): { ok: true; value: unknown } | { ok: false; text: string } => {
    if (meta.kind === 'flag') return { ok: true, value: cur.value };
    if (meta.kind === 'list') return { ok: true, value: raw.split(',').map(s => s.trim().toUpperCase()).filter(Boolean) };
    const n = Number(raw.replace(',', '.'));
    return raw.trim() !== '' && Number.isFinite(n) && n >= 0 ? { ok: true, value: n } : { ok: false, text: 'Введите неотрицательное число.' };
  };
  const dirty = enabled !== !!cur.enabled || (meta.kind !== 'flag' && raw !== (meta.kind === 'list' ? ((cur.value as string[]) ?? []).join(', ') : String(cur.value ?? '')));
  const save = async () => {
    const p = parse(); if (!p.ok) { setMsg({ ok: false, text: p.text }); return; }
    setBusy(true);
    try { await api('/api/rules', { method: 'PUT', body: { rules: { ...data.rules, [id]: { ...cur, enabled, value: p.value } } } }); setMsg({ ok: true, text: 'Сохранено. Новое правило действует на следующие намерения.' }); reload(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-1">
      <Section title={meta.title}>
        <p className="text-sm text-ink">{meta.desc}</p>
        <label className="flex items-center justify-between rounded-lg border border-line bg-card px-3 py-2 text-sm">Правило включено
          <input type="checkbox" role="switch" checked={enabled} onChange={e => setEnabled(e.target.checked)} className="h-4 w-4 accent-allow" /></label>
        {meta.kind === 'flag'
          ? <p className="text-sm text-muted">Это переключатель без порога.</p>
          : <label className="block text-sm text-ink">{meta.kind === 'list' ? 'Значения через запятую' : 'Порог'}{meta.unit && <span className="text-muted"> · {meta.unit}</span>}
              <input value={raw} onChange={e => setRaw(e.target.value)} inputMode={meta.kind === 'number' ? 'decimal' : 'text'} disabled={!enabled}
                className={`mt-1 w-full rounded-lg border border-control bg-canvas px-3 py-2 text-ink outline-none focus-visible:border-steel focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel focus-visible:outline-offset-1 disabled:opacity-50 ${MONO}`} /></label>}
        <p className="text-xs text-muted">Значение по умолчанию: <span className={MONO}>{JSON.stringify(meta.default)}</span>. Эффект нарушения (отказ, доработка или предупреждение) задан кодом шлюза и здесь не меняется.</p>
        <div className="flex items-center gap-3 pt-1">
          <button disabled={!dirty || busy} onClick={save} className="rounded-lg bg-steel px-4 py-1.5 text-sm font-medium text-canvas hover:bg-steel-300 disabled:opacity-40">{busy ? 'Сохраняю…' : 'Сохранить'}</button>
          {msg && <span role="status" className={`text-sm ${msg.ok ? 'text-allow' : 'text-deny'}`}>{msg.text}</span>}
        </div>
      </Section>
    </div>);
}
