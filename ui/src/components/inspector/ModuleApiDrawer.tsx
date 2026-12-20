import { useCallback, useEffect, useMemo, useState } from 'react';
import { useModuleRegistry, type ServerModule } from '../../core/moduleRegistry';
import { fmt, MONO } from './tokens';
import { Section, Tabs } from './shared';

const SAMPLES: Record<string, unknown> = {
  '/gateway/v1/propose': { client_id: 'demo-1', symbol: 'SBER', side: 'buy', quantity: 10, order_type: 'market', confidence: 0.7, rationale: 'Пробой SMA50 на росте объёма' },
  '/gateway/v1/verify': { text: 'SBER торгуется около 300 руб.' },
  '/api/verify': { text: 'SBER торгуется около 300 руб.' },
};

function snippets(m: ServerModule | undefined, base: string) {
  const e = m?.api.find(x => x.includes('/gateway/v1/')) ?? m?.api[0], mt = e?.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)/);
  if (!mt) return null;
  const method = mt[1]; let path = mt[2]; const gw = path.startsWith('/gateway/v1/'); if (/[?&]\w+=$/.test(path)) path += 'SBER';
  const body = method === 'GET' ? null : (SAMPLES[path.split('?')[0]] ?? {});
  const url = base + path, hc = gw ? '-H "Authorization: Bearer $FINVEX_KEY"' : '-H "X-Token: $FINVEX_UI_TOKEN"', hp = gw ? '{"Authorization": f"Bearer {os.environ[\'FINVEX_KEY\']}"}' : '{"X-Token": os.environ["FINVEX_UI_TOKEN"]}';
  return {
    gw,
    curl: `curl -sS -X ${method} '${url}' \\\n  ${hc}` + (body ? ` \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(body)}'` : ''),
    py: `import os, requests\n\nr = requests.${method.toLowerCase()}(\n    "${url}",\n    headers=${hp},` + (body ? `\n    json=${JSON.stringify(body)},` : '') + '\n    timeout=10,\n)\nprint(r.status_code, r.json())',
  };
}

export function ModuleApiDrawer({ id, showStats = true }: { id: string; showStats?: boolean }) {
  const man = useModuleRegistry(s => s.manifests[id]), srv = useModuleRegistry(s => s.server[id]), on = useModuleRegistry(s => !!s.enabled[id]);
  const load = useModuleRegistry(s => s.load);
  useEffect(() => { void load(); const t = window.setInterval(load, 5000); return () => window.clearInterval(t); }, [load]);
  const [lang, setLang] = useState<'curl' | 'py'>('curl'), [copied, setCopied] = useState(false);
  const sn = useMemo(() => snippets(srv, location.origin), [srv]);
  const copy = useCallback(() => { if (sn) { void navigator.clipboard?.writeText(lang === 'curl' ? sn.curl : sn.py); setCopied(true); window.setTimeout(() => setCopied(false), 1200); } }, [sn, lang]);
  if (!man) return <p className="m-4 text-sm text-muted">Модуль не найден.</p>;
  const s = srv?.stats;
  const latency = (v: number | null | undefined) => (v == null ? '—' : `${fmt(v, 1)} мс`);
  return (
    <>
      {showStats ? (
        <Section title={man.title}>
          <p className="text-xs text-muted">{man.category} · {on ? <span className="text-allow">включён</span> : <span className="text-ink">выключен</span>}</p>
          <div className="grid grid-cols-4 gap-2">{([['Задержка, среднее', latency(s?.avg_ms)], ['Задержка, p95', latency(s?.p95_ms)], ['Вызовов за час', String(s?.calls_1h ?? 0)], ['Последний', s?.last_ago_s != null ? `${Math.round(s.last_ago_s)} с` : 'не было']] as const).map(([k, v]) => <div key={k} className="rounded-lg border border-line bg-card p-2"><div className="text-xs text-muted">{k}</div><div className={`text-base ${MONO}`}>{v}</div></div>)}</div>
        </Section>
      ) : null}
      <Section title="Эндпоинты"><ul className={`space-y-1 text-[13px] text-ink ${MONO}`}>{(srv?.api ?? man.apiEndpoints).map(e => <li key={e}>{e}</li>)}</ul></Section>
      <Section title="Подключить внешний агент">
        {sn ? <>
          <div className="flex items-center gap-2"><Tabs tabs={[{ id: 'curl', label: 'cURL' }, { id: 'py', label: 'Python' }]} value={lang} onChange={setLang} /><button onClick={copy} className="ml-auto rounded-lg border border-line-strong px-3 py-1 text-xs text-ink hover:bg-raised">{copied ? 'Скопировано' : 'Копировать'}</button></div>
          <pre className={`max-h-72 overflow-auto rounded-lg border border-line bg-canvas p-3 text-xs leading-relaxed text-ink ${MONO}`}>{lang === 'curl' ? sn.curl : sn.py}</pre>
          {!sn.gw && <p className="text-xs text-muted">Это эндпоинт интерфейса: нужен токен интерфейса, а не ключ агента.</p>}
        </> : <p className="text-sm text-muted">У модуля нет публичных эндпоинтов.</p>}
      </Section>
    </>);
}
