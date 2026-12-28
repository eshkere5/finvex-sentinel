import { useState, type ChangeEvent } from 'react';
import { api, useApi } from '../../lib/api';
import { errMsg } from '../../lib/timedApi';
import { Card, Field, GhostButton, TextInput } from '../ui/form';

interface Notice { enabled: boolean; host: string; last: { at: string; ok: boolean; error: string } | null }
interface PassportCheck { valid: boolean; reason: string; own?: boolean; key_id?: string; agent?: string; owner?: string; valid_until?: string }

const when = (iso: string): string => new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Куда Finvex сообщает о заявках, которые ждут согласия. */
export function NoticeCard() {
  const notice = useApi<Notice>('/api/notice');
  const [url, setUrl] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const run = async (path: string, body: unknown) => {
    setBusy(true); setErr(null);
    try {
      await api(path, { method: 'POST', body });
      setUrl('');
      notice.reload();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const d = notice.data;
  return (
    <Card title="Уведомления о согласиях">
      <div className="space-y-3" data-card="notice">
        <Field label="Адрес" hint={d?.enabled ? `Включено: ${d.host}. Пустое поле адрес не меняет.` : 'n8n, ntfy или свой сервис. Ответить из уведомления нельзя, согласие даётся в Finvex.'}>
          <TextInput value={url} onChange={e => setUrl(e.target.value)} placeholder="https://" spellCheck={false} autoComplete="off" />
        </Field>
        <div className="flex flex-wrap gap-2">
          <GhostButton type="button" disabled={busy || !url.trim()} onClick={() => { void run('/api/notice', { url }); }}>Сохранить</GhostButton>
          {d?.enabled ? <GhostButton type="button" disabled={busy} onClick={() => { void run('/api/notice/test', {}); }}>Проверить</GhostButton> : null}
          {d?.enabled ? <GhostButton type="button" disabled={busy} onClick={() => { void run('/api/notice', { url: '' }); }}>Выключить</GhostButton> : null}
        </div>
        {d?.last ? <p className={`text-sm ${d.last.ok ? 'text-allow' : 'text-deny'}`}>{when(d.last.at)}: {d.last.ok ? 'доставлено' : `не доставлено, ${d.last.error}`}</p> : null}
        {err || notice.error ? <p role="alert" className="text-sm text-deny">{err ?? notice.error}</p> : null}
      </div>
    </Card>
  );
}

/** Проверка паспорта агента, который прислала другая сторона. */
export function PassportCard() {
  const [got, setGot] = useState<PassportCheck | null>(null), [err, setErr] = useState<string | null>(null);
  const read = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr(null); setGot(null);
    try {
      const paper: unknown = JSON.parse(await file.text());
      setGot(await api<PassportCheck>('/api/agents/passport/check', { method: 'POST', body: paper }));
    } catch (e2) {
      setErr(e2 instanceof SyntaxError ? 'Это не файл паспорта.' : errMsg(e2));
    }
  };
  return (
    <Card title="Паспорт агента">
      <div className="space-y-3" data-card="passport">
        <label className="fx-btn inline-flex cursor-pointer items-center focus-within:shadow-focus">
          Проверить файл<input type="file" accept="application/json,.json" className="sr-only" onChange={e => { void read(e); }} />
        </label>
        {got ? (
          <dl className="fx-facts" role="status">
            <div><dt className="text-muted">Паспорт</dt><dd className={got.valid ? 'text-allow' : 'text-deny'}>{got.valid ? 'действует' : got.reason}</dd></div>
            {got.agent ? <div><dt className="text-muted">Агент</dt><dd className="text-ink">{got.agent}</dd></div> : null}
            {got.owner ? <div><dt className="text-muted">Владелец</dt><dd className="text-ink">{got.owner}</dd></div> : null}
            {got.valid_until ? <div><dt className="text-muted">До</dt><dd className="font-mono tabular-nums text-ink">{when(got.valid_until)}</dd></div> : null}
            {got.key_id ? <div><dt className="text-muted">Подписал</dt><dd className="text-ink">{got.own ? 'этот Finvex' : <>другой Finvex, ключ <span className="font-mono">{got.key_id}</span></>}</dd></div> : null}
          </dl>
        ) : null}
        {err ? <p role="alert" className="text-sm text-deny">{err}</p> : null}
      </div>
    </Card>
  );
}
