import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { FlowView } from '../../types/flow';
import type { Deal } from '../../lib/deals';
import type { VenueDesk } from '../../hooks/useVenueDesk';
import { LEVELS, LIVE, movable, priceText, qtyText, reshape, roundPrice, type Level, type PlanDraft, type Role } from '../../lib/pricePlans';
import type { TerminalMarker } from '../../types/terminal';
import type { ExternalOrder, PricePlan } from '../../types/runtime';
import { Icon } from '../ui/Icon';
import type { Placing, PriceLevel, PriceZone } from './planLayer';
import { TerminalCanvas } from './TerminalCanvas';
import { useDeskAccess } from './deskAccess';

const PlanForm = lazy(() => import('./PlanForm').then(m => ({ default: m.PlanForm })));
const WAITING = ['accepted', 'partially_filled'];
const NEW = 'new';
/** События, которые вызвал сам пользователь: о них экран уже сказал. */
const OWN = /^(ждёт цену|перенесён|снят|снова ждёт|на паузе, уровни)/;
interface Tag { key: string; role: Role; text: string; plan?: PricePlan; order?: ExternalOrder; main?: boolean; draft?: boolean; dirty?: boolean; drag: boolean }

const roleOf = (kind: PlanDraft['kind'], level: Level): Role =>
  level === 'stop' ? 'stop' : level === 'take' ? 'sell' : kind === 'sell' ? 'sell' : kind === 'alert' ? 'alert' : 'buy';

function word(kind: PlanDraft['kind'], level: Level, quantity: number, again: boolean) {
  const size = quantity > 0 ? ` ${qtyText(quantity)}` : '';
  if (level === 'stop') return 'Стоп';
  if (level === 'take') return kind === 'protect' ? `Продать${size}` : 'Продать';
  if (kind === 'alert') return 'Сообщить';
  if (kind === 'sell') return `Продать${size}`;
  return `${again ? 'Купить снова' : 'Купить'}${size}`;
}

export interface OpenPlan { id: string; at: number }

/** График, на котором ставят, двигают и снимают планы и заявки. */
export function ChartTrading({ desk, last, markers, deals, flow, open, onLimit }: {
  desk: VenueDesk; last: number | null; markers: TerminalMarker[]; deals: Deal[]; flow: FlowView | null; open: OpenPlan | null;
  onLimit: (side: 'buy' | 'sell', price: number) => void;
}) {
  const { symbol, exchange, held } = useDeskAccess(desk);
  const external = desk.runtime.data?.external;
  const [placing, setPlacing] = useState<Placing | null>(null);
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; price: number; room: number } | null>(null);
  const [confirm, setConfirm] = useState('');
  const [notice, setNotice] = useState<{ text: string; level: string } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const all = external?.plans;
  const plans = useMemo(() => (all ?? []).filter(p => p.symbol === symbol && p.venue === exchange && LIVE.includes(p.status)), [all, symbol, exchange]);
  const orders = useMemo(() => (external?.orders ?? []).filter(o => o.symbol === symbol && o.venue.toLowerCase() === exchange
    && WAITING.includes(o.status) && o.limit_price), [external?.orders, symbol, exchange]);
  const edited = draft?.id ? plans.find(p => p.id === draft.id) ?? null : null;

  useEffect(() => { setDraft(null); setMenu(null); setPlacing(null); setConfirm(''); }, [symbol, exchange]);
  // План сработал или снят, пока его двигали: черновик больше не к чему применять.
  useEffect(() => { if (draft?.id && (!edited || !movable(edited))) setDraft(null); }, [draft?.id, edited]);

  const edit = (plan: PricePlan, form: boolean): PlanDraft => ({ id: plan.id, kind: plan.kind, entry: plan.entry, take: plan.take, stop: plan.stop, form });
  useEffect(() => {
    const plan = open && plans.find(p => p.id === open.id);
    if (plan && movable(plan)) setDraft(edit(plan, true));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Сработавший план сообщает о себе один раз, старые события при открытии страницы не повторяются.
  const seen = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (!all) return;
    const before = seen.current;
    seen.current = new Map(all.map(p => [p.id, `${p.events.at(-1)?.ts}|${p.note}`]));
    if (!before) return;
    const fresh = all.find(p => before.has(p.id) && before.get(p.id) !== seen.current!.get(p.id) && !OWN.test(p.note));
    if (fresh) setNotice({ text: `${fresh.symbol}: ${fresh.note}`, level: fresh.events.at(-1)?.level ?? 'DEFAULT' });
  }, [all]);

  useEffect(() => {
    const busy = placing || menu || draft || confirm;
    if (!busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (placing) setPlacing(null); else if (menu) setMenu(null); else if (confirm) setConfirm(''); else setDraft(null);
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [placing, menu, draft, confirm]);
  useEffect(() => {
    if (!menu) return;
    boxRef.current?.querySelector<HTMLButtonElement>('.fx-menu button:enabled')?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest?.('.fx-menu')) setMenu(null); };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [menu]);

  const { levels, zones, tags } = useMemo(() => {
    const levels: PriceLevel[] = [];
    const zones: PriceZone[] = [];
    const tags: Tag[] = [];
    const add = (tag: Tag, price: number, dim = false) => {
      levels.push({ key: tag.key, price, role: tag.role, drag: tag.drag, dim, draft: tag.draft });
      tags.push(tag);
    };
    for (const plan of plans) {
      const mine = draft?.id === plan.id ? draft : null;
      const src = mine ?? plan;
      const hold = plan.phase === 'hold';
      const drag = movable(plan) && (!draft?.form || !!mine);
      const again = hold && plan.kind === 'corridor' && plan.repeat;
      let main = true;
      if (hold && plan.entry_price) add({ key: `${plan.id}:bought`, role: 'buy', text: `Куплено ${qtyText(plan.held ?? plan.quantity)}`, plan, drag: false }, plan.entry_price, true);
      for (const level of LEVELS) {
        const price = src[level];
        if (!price || (level === 'entry' && hold && !again)) continue;
        const dirty = !!mine && price !== plan[level];
        const paused = plan.status === 'paused';
        add({ key: `${plan.id}:${level}`, role: roleOf(plan.kind, level), plan, drag, dirty, draft: !!mine, main,
          text: word(plan.kind, level, plan.held ?? plan.quantity, again) + (paused && main ? ', пауза' : plan.phase === 'sent' || plan.phase === 'sending' ? ', отправлено' : '') }, price, paused);
        main = false;
      }
      if (src.entry && src.take && plan.kind === 'corridor') zones.push({ from: src.entry, to: src.take, role: 'buy', draft: !!mine });
    }
    if (draft && !draft.id) {
      for (const level of LEVELS) {
        const price = draft[level];
        if (price) add({ key: `${NEW}:${level}`, role: roleOf(draft.kind, level), text: word(draft.kind, level, 0, false), draft: true, drag: true }, price);
      }
      const from = draft.entry ?? draft.stop;
      if (from && draft.take) zones.push({ from, to: draft.take, role: 'buy', draft: true });
      if (draft.entry && draft.stop) zones.push({ from: draft.entry, to: draft.stop, role: 'stop', draft: true });
    }
    for (const o of orders) {
      add({ key: `order:${o.client_order_id}`, role: o.side, order: o, drag: false,
        text: `${o.side === 'buy' ? 'Лимит, купить' : 'Лимит, продать'} ${qtyText(o.quantity)}` }, o.limit_price!);
    }
    return { levels, zones, tags };
  }, [plans, orders, draft]);

  const start = (prices: number[]) => {
    const now = last ?? prices[0];
    const base: PlanDraft = { id: null, kind: 'buy', entry: null, take: null, stop: null, form: true };
    setPlacing(null);
    if (prices.length > 1) {
      setDraft({ ...base, kind: 'corridor', entry: Math.min(...prices), take: Math.max(...prices) });
    } else if (prices[0] > now && held > 0) setDraft({ ...base, kind: 'sell', entry: prices[0] });
    else setDraft({ ...base, entry: prices[0] });
  };
  const from = (kind: PlanDraft['kind'], price: number) => {
    setMenu(null);
    setDraft(reshape({ id: null, kind, entry: price, take: null, stop: null, form: true }, kind, last ?? price));
  };
  const drag = (key: string, price: number) => {
    const at = key.lastIndexOf(':');
    const id = key.slice(0, at);
    const level = key.slice(at + 1) as Level;
    setConfirm('');
    setDraft(prev => {
      if (id === NEW) return prev && { ...prev, [level]: price };
      const plan = plans.find(p => p.id === id);
      return plan ? { ...(prev?.id === id ? prev : edit(plan, false)), [level]: price } : prev;
    });
  };
  const save = async () => {
    if (!draft?.id) return;
    const done = await desk.run('План', '/api/plans/update', { id: draft.id, entry: draft.entry, take: draft.take, stop: draft.stop });
    if (done) setDraft(null);
  };
  const cancel = async (tag: Tag) => {
    const done = tag.order
      ? await desk.run('Снятие заявки', '/api/execution-orders/cancel', { client_order_id: tag.order.client_order_id })
      : await desk.run('План', '/api/plans/state', { id: tag.plan!.id, action: 'cancel' });
    setConfirm('');
    if (done && draft?.id === tag.plan?.id) setDraft(null);
  };

  const firstDirty = tags.find(t => t.dirty)?.key;
  const error = !draft?.form && /^(План|Снятие)/.test(desk.error) ? desk.error : '';
  const width = boxRef.current?.clientWidth ?? 800;
  const p = menu && priceText(menu.price);

  return (
    <div ref={boxRef} className="fx-chart-trade" data-plans={plans.length}>
      <TerminalCanvas markers={markers} deals={deals} flow={flow} trade={{
        levels, zones, placing, setPlacing: mode => { setMenu(null); setDraft(null); setPlacing(mode); }, onPlace: start, onDrag: drag,
        onMenu: at => { setPlacing(null); setMenu(at); },
        tags: grab => tags.map(t => (
          <div key={t.key} className="fx-level" data-line={t.key} data-role={t.role} data-draft={t.draft || undefined}>
            <button type="button" className="fx-level-text" data-drag={t.drag || undefined}
              title={t.drag ? 'Потяните, чтобы сменить цену. Щелчок откроет настройки' : undefined}
              disabled={!t.drag && !t.plan}
              onPointerDown={e => { if (t.drag && e.button === 0) { e.preventDefault(); grab(t.key, e.clientY); } }}
              onClick={() => { if (t.plan && movable(t.plan) && !t.dirty) setDraft(edit(t.plan, true)); }}>{t.text}</button>
            {t.key === firstDirty && !draft?.form ? <>
              <button type="button" data-line-save disabled={!!desk.busy} onClick={() => void save()}>Сохранить</button>
              <button type="button" onClick={() => setDraft(null)}>Вернуть</button>
            </> : confirm === t.key ? <>
              <button type="button" data-line-confirm disabled={!!desk.busy} onClick={() => void cancel(t)}>Снять</button>
              <button type="button" onClick={() => setConfirm('')}>Оставить</button>
            </> : (t.main || t.order) && !draft && (t.order || movable(t.plan!)) ? (
              <button type="button" className="fx-level-x" aria-label={`Снять: ${t.text}`} onClick={() => setConfirm(t.key)}><Icon name="x" size={12} /></button>
            ) : null}
          </div>
        )),
        overlay: <>
          {(notice || error) && (
            <div className="fx-chart-note" role={error ? 'alert' : 'status'} data-level={error ? 'ERROR' : notice!.level}>
              <span className="min-w-0 break-words">{error || notice!.text}</span>
              {!error && <button type="button" aria-label="Закрыть сообщение" onClick={() => setNotice(null)}><Icon name="x" size={13} /></button>}
            </div>
          )}
          {placing && <div className="fx-chart-note" role="status">{placing === 'plan-corridor' ? 'Отметьте нижнюю и верхнюю цену' : 'Отметьте цену на графике'}</div>}
          {menu && (
            <div className="fx-menu" role="menu" aria-label={`Действия по цене ${p}`} style={{ left: Math.max(6, Math.min(menu.x, width - 320)), top: Math.max(6, Math.min(menu.y - 90, menu.room - 226)) }}>
              <p className="font-mono text-xs text-muted">{p}</p>
              <button type="button" role="menuitem" onClick={() => from('buy', menu.price)}>Купить, когда дойдёт</button>
              <button type="button" role="menuitem" disabled={held <= 0} title={held <= 0 ? `Позиции ${symbol} нет` : undefined}
                onClick={() => from('sell', menu.price)}>Продать, когда дойдёт</button>
              <button type="button" role="menuitem" onClick={() => from('corridor', menu.price)}>Коридор от этой цены</button>
              <button type="button" role="menuitem" onClick={() => from('alert', menu.price)}>Сообщить о цене</button>
              <button type="button" role="menuitem" onClick={() => { const side = menu.price > (last ?? 0) && held > 0 ? 'sell' : 'buy'; setMenu(null); onLimit(side, roundPrice(menu.price)); }}>Лимитная заявка</button>
            </div>
          )}
        </>,
      }} />
      {draft?.form && (
        <Suspense fallback={null}>
          <PlanForm key={draft.id ?? NEW} draft={draft} plan={edited} desk={desk} last={last} onDraft={setDraft} onClose={() => setDraft(null)}
            onSaved={warnings => { setDraft(null); if (warnings.length) setNotice({ text: warnings.join('. '), level: 'WARNING' }); }} />
        </Suspense>
      )}
    </div>
  );
}
