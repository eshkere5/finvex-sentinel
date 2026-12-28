import { useState, type FormEvent } from 'react';
import { api, apiMessage } from '../../lib/api';
import { exact, money, percent, signed, tone } from '../../lib/money';
import type { AgentWallet, WalletVenue, Wallets } from '../../types/balance';
import { MONO } from '../inspector';
import { parseNum } from '../ui/form';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../ui/Table';
import { useMediaQuery } from '../../hooks/useMediaQuery';

const plain = (v: number) => String(Math.round(v * 100) / 100);

/** Одно действие за раз: ошибка сервера остаётся на экране до следующей попытки. */
function useCommand(reload: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (e) {
      setError(apiMessage(e, true));
      return false;
    } finally {
      setBusy(false);
      reload();
    }
  };
  return { busy, error, run };
}

export function JumpNotice({ venue, reload }: { venue: WalletVenue; reload: () => void }) {
  const { busy, error, run } = useCommand(reload);
  const { jump } = venue;
  if (!jump) return null;
  const up = jump.pct > 0;
  return (
    <div role="alert" className="fx-note flex flex-wrap items-center gap-x-4 gap-y-3 bg-revise/10" data-account-jump>
      <p className="min-w-0 flex-1 basis-72 text-sm text-ink">
        {up ? 'Счёт вырос без сделок' : 'Счёт уменьшился без сделок'}: {money(jump.was, jump.currency)} → {money(jump.now, jump.currency)}.
        {up ? ' Покупки остановлены.' : ''}
        {error ? <span className="mt-1 block text-xs text-deny">{error}</span> : null}
      </p>
      <button type="button" className="fx-btn" disabled={busy}
        onClick={() => void run(() => api('/api/balance/accept', { method: 'POST', body: { book: venue.id, actor: 'оператор' } }))}>
        {up ? 'Это я пополнил' : 'Это я вывел'}
      </button>
    </div>
  );
}

function Amount({ a, busy, save }: { a: AgentWallet; busy: boolean; save: (amount: number | null) => Promise<boolean> }) {
  const [text, setText] = useState<string | null>(null);
  const value = parseNum((text ?? '').replace(/\s/g, ''));
  const changed = text !== null && (text.trim() === '' ? a.start !== null : value !== null && value !== a.start);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (changed) void save(text.trim() === '' ? null : value).then(ok => { if (ok) setText(null); });
  };
  return (
    <form onSubmit={submit} className="flex items-center justify-end gap-2">
      {changed ? <button type="submit" className="fx-btn shrink-0" disabled={busy}>{text.trim() === '' ? 'Убрать' : 'Сохранить'}</button> : null}
      <input inputMode="decimal" autoComplete="off" className={`fx-field w-28 text-right ${MONO}`} aria-label={`Сумма для «${a.name}», ${a.currency}`}
        data-amount={a.agent_id} placeholder="нет" value={text ?? (a.start === null ? '' : plain(a.start))}
        onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setText(null); }} disabled={busy} />
    </form>
  );
}

/** Чьи деньги на общем счёте: суммы агентов, остаток, результат. */
export function AgentMoney({ wallets, venue, reload }: { wallets: Wallets; venue: WalletVenue; reload: () => void }) {
  const narrow = useMediaQuery('(max-width: 767px)');
  const { busy, error, run } = useCommand(reload);
  const separate = wallets.mode === 'separate';
  const agents = wallets.agents.filter(a => a.book === venue.id).sort((a, b) => b.result - a.result);
  const empty = agents.filter(a => a.start === null);
  const cur = venue.currency;
  const post = (path: string, body: object) => api(`/api/balance/${path}`, { method: 'POST', body: { ...body, actor: 'оператор' } });
  const setMode = (mode: Wallets['mode']) => void run(() => post('mode', { mode }));
  const save = (id: string) => (amount: number | null) => run(() => post('amount', { agent_id: id, book: venue.id, amount }));
  const part = Math.floor(((venue.spare ?? 0) / Math.max(empty.length, 1)) * 100) / 100;
  const divide = () => void run(async () => {
    for (const a of empty) await post('amount', { agent_id: a.agent_id, book: venue.id, amount: Math.floor((part + a.value) * 100) / 100 });
  });
  const result = (a: AgentWallet) => (
    <span className={tone(a.result)} title={a.priced ? undefined : 'Нет текущей цены, взята цена покупки'}>
      {signed(a.result, cur)}{a.result_pct !== null && separate ? <span className="ml-2 text-xs">{percent.format(a.result_pct)}%</span> : null}
    </span>
  );
  return (
    <section aria-labelledby="money-h" className="fx-panel" data-agent-money={wallets.mode}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h2 id="money-h" className="text-ink">Деньги агентов</h2>
        <div className="fx-seg" role="group" aria-label="Чьи деньги тратят агенты">
          <button type="button" aria-pressed={!separate} disabled={busy} onClick={() => setMode('shared')}>Общий счёт</button>
          <button type="button" aria-pressed={separate} disabled={busy} onClick={() => setMode('separate')}>У каждого свой</button>
        </div>
      </div>
      {separate && venue.spare !== null ? (
        <div className="mb-3 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
          <span>Не выделено <span className="tabular-nums text-ink" data-spare>{money(venue.spare, cur)}</span></span>
          {empty.length && part > 0 ? <button type="button" className="fx-btn" disabled={busy} onClick={divide}>{empty.length === 1 ? 'Отдать агенту без суммы' : `Поровну между ${empty.length} без суммы`}</button> : null}
          {empty.length ? <span className="text-revise">Без суммы агент не покупает</span> : null}
        </div>
      ) : null}
      {error ? <p role="alert" className="mb-3 text-sm text-deny">{error}</p> : null}
      {separate && venue.short > 0 ? <p role="alert" className="mb-3 text-sm text-revise">Агентам выделено больше, чем есть на счёте, на {money(venue.short, cur)}</p> : null}
      {venue.mismatch.length ? <p className="mb-3 text-sm text-revise">На бирже меньше, чем купили агенты: {venue.mismatch.join(', ')}</p> : null}
      {!agents.length ? <p className="text-sm text-muted">Агентов с доступом к бирже нет.</p> : narrow ? (
        <ul className="fx-list">
          {agents.map(a => (
            <li key={a.agent_id} className="px-3 py-3" data-wallet={a.agent_id}>
              <span className="flex items-baseline justify-between gap-3 text-sm"><span className="truncate font-medium text-ink">{a.name}</span><span className={`shrink-0 ${MONO}`}>{a.trades ? result(a) : <span className="text-muted">сделок нет</span>}</span></span>
              {a.trades || a.free !== null ? <span className="mt-1.5 block text-xs tabular-nums text-muted">{a.free !== null && separate ? `Свободно ${money(a.free, cur)}, в позициях ` : 'В позициях '}{money(a.value, cur)}</span> : null}
              {separate ? <span className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">Сумма, {cur}<Amount a={a} busy={busy} save={save(a.agent_id)} /></span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <Table minWidth={separate ? 820 : 620} ariaLabel="Деньги агентов">
          <TableHead>
            <TableRow>
              <TableHeaderCell>Агент</TableHeaderCell>
              {separate ? <TableHeaderCell className="text-right">Сумма, {cur}</TableHeaderCell> : null}
              {separate ? <TableHeaderCell className="text-right">Свободно</TableHeaderCell> : null}
              <TableHeaderCell className="text-right">В позициях</TableHeaderCell>
              <TableHeaderCell className="text-right">Комиссия</TableHeaderCell>
              <TableHeaderCell className="text-right">Продажи в плюс</TableHeaderCell>
              {separate ? <TableHeaderCell className="text-right">Просадка</TableHeaderCell> : null}
              <TableHeaderCell className="text-right">Результат</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {agents.map(a => (
              <TableRow key={a.agent_id} data-wallet={a.agent_id}>
                <TableCell className="font-medium text-ink"><span className="block max-w-56 truncate">{a.name}</span></TableCell>
                {separate ? <TableCell className="text-right"><Amount a={a} busy={busy} save={save(a.agent_id)} /></TableCell> : null}
                {separate ? <TableCell className="whitespace-nowrap text-right text-muted" title={a.reserved > 0 ? `В заявках ${money(a.reserved, cur)}` : undefined}>{a.free === null ? '—' : money(a.free, cur)}</TableCell> : null}
                <TableCell className="whitespace-nowrap text-right text-muted" title={a.positions.map(p => p.symbol).join(', ') || undefined}>{a.value > 0 ? money(a.value, cur) : '—'}</TableCell>
                <TableCell className="whitespace-nowrap text-right text-muted">{a.trades ? money(a.fees, cur) : '—'}</TableCell>
                <TableCell className="text-right text-muted">{a.closed ? `${a.wins} из ${a.closed}` : '—'}</TableCell>
                {separate ? <TableCell className="text-right text-muted">{a.drawdown_pct === null ? '—' : `${exact.format(a.drawdown_pct)}%`}</TableCell> : null}
                <TableCell className="whitespace-nowrap text-right">{a.trades ? result(a) : <span className="text-muted">сделок нет</span>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
