import { useApi } from '../lib/api';
import { useModuleRegistry } from '../core/moduleRegistry';
import { chartOnly, publicMarket } from '../lib/marketVenues';
import { sourceLabel } from './charts/chartTokens';
import { useTerminalStore } from '../store/useTerminalStore';
import { STALE_AFTER_MIN, fmtAge } from '../lib/theme';
import type { AgentRow } from './inspector';
import type { AssetStatus, TerminalTick } from '../types/terminal';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { StatusLine, type StatusTone } from './ui/StatusChip';
import { Tooltip } from './ui/Tooltip';

interface LedgerStatus {
  chain: { ok: boolean; broken_at?: number };
  count: number;
}
interface TsfmStatus {
  enabled?: boolean;
  state?: string;
  active?: boolean;
  available?: boolean;
  loaded?: boolean;
  ready?: boolean;
}
interface StateStatus {
  demo?: boolean;
  sandbox?: boolean;
  replay?: { from: string; to: string; decisions: number; agents: number } | null;
}
interface AgentsResp {
  items: AgentRow[];
}

function dataStatus(
  tick: TerminalTick | null,
  assetStatus: AssetStatus,
  assetError: string | null,
  terminal: boolean,
  demo: boolean,
  stateKnown: boolean,
): { tone: StatusTone; value: string; title: string } {
  // On the terminal the visible chart is the source of truth while its request is in flight.
  if (terminal && assetStatus === 'loading') return { tone: 'neutral', value: 'загрузка', title: 'Ожидаем ответ источника данных.' };
  if (terminal && assetStatus === 'error') return { tone: 'bad', value: 'нет источника', title: assetError ?? 'Источник данных не ответил.' };
  if (terminal && assetError) return { tone: 'warn', value: 'нет обновления', title: 'Свечи не обновились. Показана предыдущая выборка.' };
  if (terminal && assetStatus === 'empty') return { tone: 'warn', value: 'пусто', title: 'Источник вернул пустой список свечей; это ответ источника.' };
  if (!tick) {
    if (!terminal) {
      if (demo) return { tone: 'warn', value: 'демо', title: 'Шлюз сообщает демонстрационный режим; синтетические данные.' };
      if (stateKnown) return { tone: 'neutral', value: 'рабочие', title: 'Шлюз доступен; состояние источника проверяется на «Терминале».' };
      return { tone: 'neutral', value: 'не проверялся', title: 'Состояние источника обновляется на экране «Терминал».' };
    }
    return { tone: 'neutral', value: 'нет среза', title: 'Срез рынка ещё не получен.' };
  }
  if (tick.error) return { tone: 'bad', value: 'нет источника', title: tick.error };
  if (tick.demo) return { tone: 'warn', value: 'демо', title: 'Срез собран из демонстрационного источника.' };
  if (tick.stale ?? (tick.data_age_min !== null && tick.data_age_min > STALE_AFTER_MIN)) {
    return { tone: 'warn', value: `устарели · ${fmtAge(tick.data_age_min)}`, title: 'Цена старше порога: она не подмешивается в график как живая.' };
  }
  if (tick.session === 'closed') {
    return { tone: 'neutral', value: 'сессия закрыта', title: `Биржа закрыта${tick.next_open ? `; открытие ${new Date(tick.next_open).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}. Старая цена вне сессии — норма.` };
  }
  if (tick.price === null) return { tone: 'neutral', value: 'нет цены', title: 'Источник ответил без цены.' };
  const time = tick.price_time ? ` · ${tick.price_time}` : '';
  return { tone: 'ok', value: 'рыночные', title: `${tick.symbol}${time}` };
}

export function TopHeader({ title, description, terminal }: { title: string; description?: string; terminal?: boolean }) {
  const storeTick = useTerminalStore(s => s.tick);
  const assetStatus = useTerminalStore(s => s.assetStatus);
  const assetError = useTerminalStore(s => s.assetError);
  const quoteSource = useTerminalStore(s => chartOnly(s.exchange) ? s.asset?.source : null);
  const enabled = useModuleRegistry(s => s.enabled);
  const manifests = useModuleRegistry(s => s.manifests);
  const total = Object.keys(manifests).length;

  const state = useApi<StateStatus>('/api/state', 15_000);
  const ledger = useApi<LedgerStatus>('/api/ledger', 10_000);
  const agents = useApi<AgentsResp>('/api/agents', 15_000);
  const tsfm = useApi<TsfmStatus>('/api/tsfm', 30_000);
  const tick = storeTick;

  const on = Object.values(enabled).filter(Boolean).length;
  const enforceN = agents.data ? agents.data.items.filter(a => a.mode === 'enforce' && !a.revoked && a.kind !== 'operator').length : null;
  // Демо-флаг приходит в index.html до первого рендера: баннер не появляется позже и не сдвигает страницу.
  const demoMeta = typeof document !== 'undefined' && document.querySelector('meta[name="finvex-demo"]')?.getAttribute('content') === '1';
  const demo = Boolean(demoMeta || state.data?.demo);
  const data = publicMarket && !terminal ? { tone: 'neutral' as const, value: 'публичные', title: 'Отдельная сессия без торгового счёта' }
    : terminal && quoteSource && assetStatus === 'ready' && !assetError
    ? { tone: 'neutral' as const, value: sourceLabel(quoteSource), title: 'Источник свечей на графике' }
    : dataStatus(tick, assetStatus, assetError, Boolean(terminal), demo, Boolean(state.data));

  const ledgerTone: StatusTone = ledger.data ? (ledger.data.chain.ok ? 'ok' : 'bad') : ledger.error ? 'bad' : 'neutral';
  const ledgerValue = ledger.data
    ? ledger.data.chain.ok
      ? `цел · ${ledger.data.count}`
      : `нарушен · #${ledger.data.chain.broken_at ?? '?'}`
    : ledger.error
      ? 'нет связи'
      : 'проверка';

  const modulesTone: StatusTone = total === 0 ? 'neutral' : on === 0 ? 'warn' : 'neutral';
  const modulesValue = total === 0 ? 'не загружены' : `${on} из ${total}`;

  const tsfmReady = Boolean(tsfm.data?.active && tsfm.data?.state === 'ready');
  const tsfmUnavailable = Boolean(tsfm.data?.available === false || tsfm.data?.state === 'unavailable');
  const tsfmTone: StatusTone = tsfm.error && !tsfm.data ? 'bad' : tsfmReady ? 'ok' : tsfmUnavailable ? 'warn' : 'neutral';
  const tsfmValue = tsfm.data
    ? tsfmReady ? 'готов' : tsfm.data.enabled === false ? 'выключен' : tsfmUnavailable ? 'недоступен' : 'не загружен'
    : tsfm.error ? 'нет связи' : '—';

  const modeValue = agents.error && !agents.data ? 'неизвестно' : enforceN === null ? '—' : enforceN > 0 ? (demo ? 'демо' : `${enforceN} · исполнение`) : 'проверка';
  const modeTone = enforceN !== null && enforceN > 0 ? 'bg-revise/10 text-revise' : 'bg-raised text-muted';

  const busy = state.loading || ledger.loading || agents.loading || tsfm.loading;
  const refresh = () => {
    state.reload();
    ledger.reload();
    agents.reload();
    tsfm.reload();
  };

  return (
    <header className="sticky top-12 z-sticky border-b border-line bg-canvas md:top-0">
      <div className="mx-auto w-full max-w-page px-4 pb-3 pt-4 md:px-8 md:pt-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] leading-tight text-ink sm:text-page">{title}</h1>
            {description && !terminal ? <p className="sr-only">{description}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {state.data?.replay ? <span className="inline-flex min-h-7 items-center gap-1.5 rounded-full bg-raised px-3 text-xs text-revise"
              title={`Тестовые агенты решали по закрытым биржевым свечам с ${new Date(state.data.replay.from).toLocaleString('ru-RU')}. Заявки не отправлялись.`}><Icon name="play" size={12} />Тестовый прогон</span> : null}
            {state.data?.sandbox ? <span className="inline-flex min-h-7 items-center rounded-full bg-raised px-3 text-xs text-steel-200" title="Заявки уходят только на тестовые биржи">Песочница</span> : null}
            {publicMarket ? <span className="inline-flex min-h-7 items-center gap-1.5 rounded-full bg-raised px-3 text-xs text-steel-200" title="Изолированная сессия. Счета и торговля отключены."><Icon name="shield" size={13} />Только просмотр</span> :
            <Tooltip side="bottom" align="end" label="В режиме проверки агент только получает решение. Отправка зависит от подключения счёта и разрешений.">
              <a
                href="#agents"
                className={`inline-flex min-h-7 items-center gap-1.5 rounded-full px-3 text-xs transition-colors duration-hover ease-out hover:bg-raised ${modeTone}`}
              >
                <Icon name="shield" size={12} />
                <span>Режим</span>
                {enforceN !== null && enforceN > 0 ? <span aria-hidden className="text-revise">▲</span> : null}
                <span className="font-medium text-ink">{modeValue}</span>
              </a>
            </Tooltip>}
            {!publicMarket && !demo && enabled.mandates && (
              <a href="#runtime/stop" className="inline-flex min-h-8 items-center rounded-full bg-deny/15 px-3.5 text-xs font-medium text-deny hover:bg-deny/25">
                Остановка
              </a>
            )}
            <Button variant="ghost" size="icon" loading={busy} onClick={refresh} aria-label="Обновить состояние" title="Обновить состояние">
              {busy ? null : <Icon name="refresh" size={14} />}
            </Button>
          </div>
        </div>

        <div className="mt-3 hidden flex-wrap items-center gap-x-4 md:flex gap-y-1 text-xs" role="group" aria-label="Состояние системы">
          <StatusLine tone={data.tone} label="Данные" value={data.value} title={data.title} />
          <StatusLine tone={ledgerTone} label="Журнал" value={ledgerValue} title="Целостность хэш-цепочки журнала решений." />
          <StatusLine tone={modulesTone} label="Модули" value={modulesValue} title="Включённые модули из реестра; выключение модуля — не ошибка." />
          <StatusLine tone={tsfmTone} label="Прогноз" value={tsfmValue} title={tsfmReady ? 'Прогноз цены считается.' : 'Прогноза цены сейчас нет.'} />
        </div>
      </div>

      {demo ? (
        <div className="border-t border-revise/30 bg-revise/10">
          <div className="mx-auto flex w-full max-w-page items-start gap-2 px-4 py-2 text-xs leading-5 text-revise md:px-8">
            <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
            <p>
              Демо-режим · {terminal ? 'Источник цен указан на графике.' : 'Учебные данные.'} Заявки не уходят брокеру.
            </p>
          </div>
        </div>
      ) : null}
    </header>
  );
}
