import { useState, type ReactNode, type RefObject } from 'react';
import { Card, GhostButton } from '../ui/form';

export type BadgeTone = 'ok' | 'warn' | 'bad' | 'neutral';
export interface TimingRow { label: string; ms: number }
export interface RuleRow { key: string; title: string; status: 'fail' | 'warn' | 'ok'; message: string }
export interface ResultView {
  badge: { label: string; tone: BadgeTone } | null;
  summary: ReactNode;
  timings: TimingRow[];
  timingNote: string | null;
  rulesTitle: string;
  rules: RuleRow[];
  json: unknown;
  extra?: ReactNode;
}

const TONE: Record<BadgeTone, string> = {
  ok: 'border-allow/40 bg-allow/10 text-allow',
  warn: 'border-revise/40 bg-revise/10 text-revise',
  bad: 'border-deny bg-deny/10 text-deny',
  neutral: 'border-line-strong bg-raised text-muted',
};
const TONE_GLYPH: Record<BadgeTone, string> = { ok: '✓', warn: '▲', bad: '✕', neutral: '○' };
const RULE_DOT: Record<RuleRow['status'], string> = { fail: 'text-deny', warn: 'text-revise', ok: 'text-allow' };
const RULE_WORD: Record<RuleRow['status'], string> = { fail: '✕ не пройдена', warn: '▲ предупреждение', ok: '✓ пройдена' };
const MONO = 'font-mono tabular-nums';
const fmtMs = (ms: number): string => `${ms.toFixed(ms < 10 ? 1 : 0)} мс`;

export function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).then(() => true, () => false);
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return Promise.resolve(ok);
}

function JsonBlock({ value }: { value: unknown }) {
  const [copied, setCopied] = useState(false);
  const text = JSON.stringify(value, null, 2);
  const shown = text.length > 20000 ? `${text.slice(0, 20000)}\n… обрезано` : text;
  const onCopy = () => { void copyText(text).then(ok => { setCopied(ok); window.setTimeout(() => setCopied(false), 1400); }); };
  return (
    <details className="border-t border-line pt-3">
      <summary className="cursor-pointer text-sm text-muted hover:text-ink">Сырой ответ шлюза (JSON)</summary>
      <div className="mt-2 flex justify-end"><GhostButton onClick={onCopy}>{copied ? 'Скопировано' : 'Копировать JSON'}</GhostButton></div>
      <pre className={`mt-2 max-h-[360px] overflow-auto border border-line bg-canvas p-3 text-xs leading-relaxed text-muted ${MONO}`}>{shown}</pre>
    </details>
  );
}

export function ResultPanel({ loading, error, view, emptyHint, title = 'Результат', errorRef }: { loading: boolean; error: string | null; view: ResultView | null; emptyHint: string; title?: string; errorRef?: RefObject<HTMLParagraphElement> }) {
  const maxMs = Math.max(1, ...(view?.timings.map(t => t.ms) ?? [1]));
  return (
    <Card title={title} className="min-h-[320px]">
      <div className="space-y-4" aria-live="polite" aria-busy={loading}>
        {loading ? <p role="status" className="flex items-center gap-2 text-sm text-ink"><span aria-hidden>○</span>Запрос выполняется…</p> : null}
        {error ? <p ref={errorRef} tabIndex={-1} role="alert" data-lab-error className="border border-deny bg-deny/10 p-3 text-sm text-deny outline-none">✕ {error}</p> : null}
        {!view && !loading && !error ? (
          <div className="border border-dashed border-line-strong p-4">
            <p className="text-sm font-medium text-ink">Результат появится здесь</p>
            <p className="mt-1 text-sm text-muted">{emptyHint}</p>
          </div>
        ) : null}
        {view ? (
          <div className={`space-y-4 ${loading ? 'opacity-50' : ''}`}>
            <div className="flex flex-wrap items-center gap-3">
              {view.badge ? <span className={`border px-3 py-1 text-sm font-semibold ${TONE[view.badge.tone]}`}><span aria-hidden>{TONE_GLYPH[view.badge.tone]} </span>{view.badge.label}</span> : null}
              <div className="min-w-0 flex-1 text-sm text-muted">{view.summary}</div>
            </div>
            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Время прохождения модулей, мс</h3>
              {view.timings.length ? (
                <ul className="space-y-1.5">
                  {view.timings.map(t => (
                    <li key={t.label} className="grid grid-cols-[160px_minmax(0,1fr)_96px] items-center gap-2 text-[12.5px]">
                      <span className="truncate text-muted">{t.label}</span>
                      <span className="h-2 bg-raised"><span className="block h-full bg-muted" style={{ width: `${Math.max(2, (t.ms / maxMs) * 100)}%` }} /></span>
                      <span className={`text-right ${MONO}`}>{fmtMs(t.ms)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-ink0">Нет данных о времени.</p>}
              {view.timingNote ? <p className="mt-2 text-[11px] text-ink0">{view.timingNote}</p> : null}
            </section>
            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">{view.rulesTitle} <span className={MONO}>({view.rules.length})</span></h3>
              {view.rules.length ? (
                <ul className="space-y-2">
                  {view.rules.map(r => (
                    <li key={r.key} className="text-sm"><span className="text-ink">{r.title}</span> <span className={`text-xs ${RULE_DOT[r.status]}`}>{RULE_WORD[r.status]}</span><span className="block text-xs text-muted">{r.message}</span></li>
                  ))}
                </ul>
              ) : <p className="text-sm text-ink0">Ничего не сработало.</p>}
            </section>
            {view.extra}
            <JsonBlock value={view.json} />
          </div>
        ) : null}
      </div>
    </Card>
  );
}
