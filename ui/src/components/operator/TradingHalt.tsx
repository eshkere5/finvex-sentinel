import { useState } from 'react';
import type { VenueControl } from '../../types/runtime';
import { verdictDateTime } from '../../pages/journalUtils';
import { Button } from '../ui/Button';

/** Общая остановка торговли на тестовых биржах и возврат к работе. */
export function TradingHalt({ control, busy, onRun, reasonId = 'halt-reason' }: {
  control: VenueControl; busy: string; reasonId?: string;
  onRun: (name: string, path: string, body?: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const latched = control.autostop.filter(a => a.latched);
  const halted = control.stopped || control.kill_switch || latched.length > 0;
  const act = halted ? 'Возобновление торговли' : 'Остановка торговли';
  const send = () => {
    onRun(act, halted ? '/api/runtime/resume' : '/api/runtime/stop-all', { reason: reason.trim(), actor: 'оператор', confirm: true });
    setOpen(false); setReason('');
  };
  return (
    <div id="emergency-stop" data-halted={halted} className={halted ? 'fx-note bg-deny/10' : ''}>
      {halted && <p className="mb-2 text-sm text-deny">
        <span className="font-semibold">Торговля остановлена</span>
        {control.at ? ` · ${verdictDateTime(control.at).full}` : ''}
        <span className="block text-[13px] text-ink">{control.reason || latched.map(a => `${a.venue}: ${a.reason}`).join('; ') || 'Аварийная остановка включена в правилах.'}</span>
      </p>}
      {!open ? (
        <Button variant={halted ? 'secondary' : 'danger'} onClick={() => setOpen(true)} loading={busy === act} disabled={!!busy}>
          {halted ? 'Возобновить торговлю' : 'Остановить торговлю'}
        </Button>
      ) : (
        <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (reason.trim()) send(); }}>
          <input id={reasonId} autoFocus className="fx-field min-w-0 flex-1 basis-52" value={reason} maxLength={120}
            onChange={e => setReason(e.target.value)} aria-label={halted ? 'Причина возобновления' : 'Причина остановки'}
            placeholder={halted ? 'Что проверено перед возвратом' : 'Причина остановки'} />
          <Button type="submit" variant={halted ? 'primary' : 'danger'} disabled={!reason.trim() || !!busy}>
            {halted ? 'Возобновить' : 'Остановить и снять заявки'}
          </Button>
          <Button variant="ghost" onClick={() => setOpen(false)}>Назад</Button>
        </form>
      )}
    </div>
  );
}
