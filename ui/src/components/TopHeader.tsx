import { useApi } from '../lib/api';
import { useModuleRegistry } from '../core/moduleRegistry';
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
    return { tone: 'neutral', value: 'сессия закрыта', title: `Биржа закрыта${tick.next_open ? `; открытие ${new Date(tick.next_open).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}. Старая цена вне сессии — норма.` };
  }
  if (tick.price === null) return { tone: 'neutral', value: 'нет цены', title: 'Источник ответил без цены.' };
  const time = tick.price_time ? ` · ${tick.price_time}` : '';
  return { tone: 'ok', value: 'рыночные', title: `${tick.symbol}${time}` };
}

export function TopHeader({ title, description, terminal }: { title: string; description?: string; terminal?: boolean }) {
  const storeTick = useTerminalStore(s => s.tick);
  const assetStatus = useTerminalStore(s => s.assetStatus);
  const assetError = useTerminalStore(s => s.assetError);
  const enabled = useModuleRegistry(s => s.enabled);
  const manifests = useModuleRegistry(s => s.manifests);
  const total = Object.keys(manifests).length;

  const state = useApi<StateStatus>('/api/state', 15_000);
  const ledger = useApi<LedgerStatus>('/api/ledger', 10_000);
  const agents = useApi<AgentsResp>('/api/agents', 15_000);
  const tsfm = useApi<TsfmStatus>('/api/tsfm', 30_000);
  const tick = storeTick;

  const on = Object.values(enabled).filter(Boolean).length;
  const enforceN = agents.data ? agents.data.items.filter(a => a.mode === 'enforce' && !a.revoked).length : null;
  // Демо-флаг приходит в index.html до первого рендера: баннер не появляется позже и не сдвигает страницу.
  const demoMeta = typeof document !== 'undefined' && document.querySelector('meta[name="finvex-sentinel"]')?.getAttribute('content') === '1';
  const demo = Boolean(demoMeta || state.data?.demo || tick?.demo);
  const data = dataStatus(tick, assetStatus, assetError, Boolean(terminal), demo, Boolean(state.data));

  const ledgerTone: StatusTone = ledger.data ? (ledger.data.chain.ok ? 'ok' : 'bad') : ledger.error ? 'bad' : 'neutral';
  const ledgerValue = ledger.data
    ? ledger.data.chain.ok
      ? `цела · ${ledger.data.count}`
      : `нарушена · #${ledger.data.chain.broken_at ?? '?'}`
    : ledger.error
      ? 'нет связи'
      : 'проверка';

  const modulesTone: StatusTone = total === 0 ? 'neutral' : on === 0 ? 'warn' : 'neutral';
  const modulesValue = total === 0 ? 'не загружены' : `${on} из ${total}`;

  const tsfmReady = Boolean(tsfm.data?.active && tsfm.data?.state === 'ready');
  const tsfmUnavailable = Boolean(tsfm.data?.available === false || tsfm.data?.state === 'unavailable');
  const tsfmTone: StatusTone = tsfm.error && !tsfm.data ? 'bad' : tsfmReady ? 'ok' : tsfmUnavailable ? 'warn' : 'neutral';
  const tsfmValue = tsfm.data
    ? tsfmReady ? 'готова' : tsfm.data.enabled === false ? 'выключена' : tsfmUnavailable ? 'недоступна' : 'не загружена'
    : tsfm.error ? 'нет связи' : '—';

  const modeValue = demo ? 'демо' : agents.error && !agents.data ? 'неизвестно' : enforceN === null ? '—' : enforceN > 0 ? `${enforceN} · брокер` : 'проверка';
  const modeTone = demo ? 'border-revise/40 bg-revise/10 text-revise' : enforceN !== null && enforceN > 0 ? 'border-revise/40 bg-revise/10 text-revise' : 'border-line bg-raised text-muted';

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
            {description ? <p className="mt-1 max-w-[70ch] text-body text-muted">{description}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Tooltip side="bottom" align="end" label="Демо: реальный брокер не подключён. «Проверка» — решения только фиксируются в журнале; «Передача брокеру» в демо означает demo/real-fake адаптер.">
              <a
                href="#agents"
                className={`inline-flex min-h-7 items-center gap-1.5 rounded-sm border px-2 text-xs transition-colors duration-hover ease-out hover:border-line-strong hover:bg-raised ${modeTone}`}
              >
                <Icon name="shield" size={12} />
                <span>Режим</span>
                {enforceN !== null && enforceN > 0 ? <span aria-hidden className="text-revise">▲</span> : null}
                <span className="font-medium text-ink">{modeValue}</span>
              </a>
            </Tooltip>
            <Button variant="ghost" size="icon" loading={busy} onClick={refresh} aria-label="Обновить состояние" title="Обновить состояние">
              {busy ? null : <Icon name="refresh" size={14} />}
            </Button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" role="group" aria-label="Состояние системы">
          <StatusLine tone={data.tone} label="Данные" value={data.value} title={data.title} />
          <StatusLine tone={ledgerTone} label="Журнал" value={ledgerValue} title="Целостность хэш-цепочки журнала решений." />
          <StatusLine tone={modulesTone} label="Модули" value={modulesValue} title="Включённые модули из реестра; выключение модуля — не ошибка." />
          <StatusLine tone={tsfmTone} label="TSFM" value={tsfmValue} title={tsfmReady ? 'Модель Kronos/TSFM загружена и активна.' : 'Модель Kronos/TSFM не загружена: прогнозы не подставляются в оценки.'} />
        </div>
      </div>

      {demo ? (
        <div className="border-t border-revise/30 bg-revise/10">
          <div className="mx-auto flex w-full max-w-page items-start gap-2 px-4 py-2 text-xs leading-5 text-revise md:px-8">
            <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
            <p>
              Демо-режим: временная БД, синтетические данные, demo/real-fake адаптеры. Реальные заявки, брокеры и деньги не используются.
            </p>
          </div>
        </div>
      ) : null}
    </header>
  );
}
