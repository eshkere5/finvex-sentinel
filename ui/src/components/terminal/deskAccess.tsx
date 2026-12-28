import type { ReactNode } from 'react';
import { tradingHalted, type VenueDesk } from '../../hooks/useVenueDesk';
import { guessExchange, publicMarket, symbolOnVenue, VENUES } from '../../lib/marketVenues';
import { useTerminalStore } from '../../store/useTerminalStore';
import { Button } from '../ui/Button';

const TRADED = ['bybit', 'moex'];
export const venueName = (id: string) => VENUES.find(v => v.id === id)?.name ?? id.toUpperCase();

/** Счёт по открытому инструменту и причина, по которой заявку сейчас не отправить. */
export function useDeskAccess(desk: VenueDesk) {
  const symbol = useTerminalStore(s => s.symbol);
  const exchange = useTerminalStore(s => s.exchange) || guessExchange(symbol);
  const setSymbol = useTerminalStore(s => s.setSymbol);
  const status = desk.runtime.data;
  const control = status?.external?.control;
  const account = status?.external?.accounts.find(a => a.venue.toLowerCase() === exchange);
  const halted = tradingHalted(status);
  const connected = !!control?.can_trade && !!account && !account.error;
  const canTrade = !publicMarket && TRADED.includes(exchange) && !halted && (!!status?.enabled || connected);
  const held = account?.positions?.find(p => p.symbol === symbol)?.quantity ?? 0;
  const link = 'text-steel-300 underline underline-offset-4';

  const block: ReactNode = publicMarket ? 'Это просмотр рынка, заявки здесь отключены.'
    : !TRADED.includes(exchange) ? <>{venueName(exchange)} подключена только для котировок.{' '}
        <button type="button" className={link} onClick={() => setSymbol(symbolOnVenue(symbol, 'bybit'), 'bybit')}>Перейти на Bybit</button></>
    : !status ? desk.runtime.error || 'Проверяем подключение к бирже…'
    : halted ? 'Торговля остановлена. Возобновить можно под графиком.'
    : account?.error ? account.error
    : canTrade ? null
    : exchange === 'bybit' ? <span className="block space-y-2">
        <span className="block">Счёт не подключён.</span>
        <span className="flex flex-wrap items-center gap-3">
          <Button loading={desk.busy === 'Учебный счёт'} disabled={!!desk.busy} data-paper-on
            onClick={() => void desk.run('Учебный счёт', '/api/execution-connections', { provider: 'paper', enabled: true }, 'PUT')}>Включить учебный счёт</Button>
          <a href="#settings" className={link}>Ключ Bybit Testnet</a>
        </span></span>
    : <>Нет ключа {venueName(exchange)}. <a href="#settings" className={link}>Подключить</a></>;
  return { symbol, exchange, status, account, held, canTrade, halted, connected, block };
}
