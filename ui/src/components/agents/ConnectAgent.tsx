import { useState } from 'react';
import { useApi } from '../../lib/api';
import { publicMarket } from '../../lib/marketVenues';
import { verdictDateTime } from '../../pages/journalUtils';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { SegmentedControl } from '../ui/SegmentedControl';
import { CreateAgentDialog } from './CreateAgentDialog';

type Way = 'mcp' | 'api';
interface ExternalAgent { id: string; name: string; kind: string; revoked: boolean; archived?: boolean; mode: string; last_seen?: string; calls_today?: number }

/** Что агент читает до заявки и после неё. Имена инструментов MCP и адреса API ведут к одним данным. */
const EXCHANGE = [
  { title: 'Мандаты и указания', mcp: 'get_mandates', api: 'GET /gateway/v1/mandates' },
  { title: 'Правила и остаток на день', mcp: 'get_limits', api: 'GET /gateway/v1/limits' },
  { title: 'Рынок по тикеру', mcp: 'get_context', api: 'GET /gateway/v1/context?symbol=BTCUSDT' },
  { title: 'Отправить заявку', mcp: 'propose_order', api: 'POST /gateway/v1/propose' },
  { title: 'Свои решения и исход заявок', mcp: 'get_history', api: 'GET /gateway/v1/history?limit=20' },
];
const KEY_STUB = 'fvx_ключ_агента';

function mcpConfig(url: string, key: string, write: boolean): string {
  return JSON.stringify({ mcpServers: { finvex: {
    command: 'python',
    args: ['-m', 'finvex.gateway.mcp', '--url', url, '--key', key, ...(write ? ['--allow-write'] : [])],
    env: { PYTHONPATH: 'путь/к/finvex/backend' },
  } } }, null, 2);
}

function apiExample(url: string, key: string, write: boolean): string {
  return [
    'import requests',
    '',
    `url = "${url}/gateway/v1"`,
    `auth = {"Authorization": "Bearer ${key}"}`,
    '',
    'mandates = requests.get(f"{url}/mandates", headers=auth).json()["items"]',
    'history = requests.get(f"{url}/history?limit=20", headers=auth).json()["items"]',
    ...(write ? [
      '',
      'order = {"symbol": "BTCUSDT", "side": "buy", "quantity": 0.001,',
      '         "order_type": "market", "confidence": 0.7,',
      '         "rationale": "пробой суточного максимума",',
      '         "mandate_id": mandates[0]["id"] if mandates else ""}',
      'verdict = requests.post(f"{url}/propose", json=order, headers=auth).json()',
      'print(verdict["decision"], verdict["reasons"])',
    ] : []),
  ].join('\n');
}

export function ConnectAgent() {
  const agents = useApi<{ items: ExternalAgent[] }>('/api/agents', 5000);
  const [way, setWay] = useState<Way>('mcp');
  const [write, setWrite] = useState(true);
  const [key, setKey] = useState('');
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState('');
  const code = (way === 'mcp' ? mcpConfig : apiExample)(location.origin, key || KEY_STUB, write);
  const external = (agents.data?.items ?? []).filter(a => a.kind === 'external' && !a.archived);
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied('Скопировано'); }
    catch { setCopied('Выделите текст вручную'); }
    window.setTimeout(() => setCopied(''), 1800);
  };

  return (
    <div className="fx-split" data-connect-agent>
      <section aria-labelledby="connect-h" className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 id="connect-h" className="text-[15px] font-semibold text-ink">Подключить своего агента</h2>
          <Button variant="primary" disabled={publicMarket} onClick={() => setOpen(true)}>Создать ключ</Button>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <SegmentedControl<Way> label="Способ подключения" value={way} onChange={setWay}
            options={[{ value: 'mcp', label: 'MCP' }, { value: 'api', label: 'API' }]} />
          <button type="button" className="fx-choice" aria-pressed={write} onClick={() => setWrite(!write)}>Может отправлять заявки</button>
        </div>
        <div className="overflow-hidden rounded-xl bg-raised">
          <div className="flex items-center justify-between gap-3 px-4 pt-3 text-xs text-muted">
            <span>{way === 'mcp' ? 'Настройки MCP-клиента' : 'Python'}{key ? ' · ключ подставлен' : ''}</span>
            <button type="button" className="fx-btn" onClick={() => void copy()}>{copied || 'Копировать'}</button>
          </div>
          <pre data-connect-code className="overflow-x-auto px-4 pb-4 pt-2 font-mono text-xs leading-relaxed text-ink">{code}</pre>
        </div>
        <h3 className="mb-1 mt-7 !text-sm !font-medium text-ink">Обмен с агентом</h3>
        <ul className="fx-list">
          {EXCHANGE.map(row => (
            <li key={row.mcp} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3 py-2.5 text-[13px]">
              <span className="text-ink">{row.title}</span>
              <code className="break-all font-mono text-xs text-muted">{row[way]}</code>
            </li>
          ))}
        </ul>
      </section>

      <aside aria-labelledby="linked-h">
        <h2 id="linked-h" className="mb-2 text-[15px] font-semibold text-ink">Внешние агенты</h2>
        {agents.error && !agents.data ? <p className="text-[13px] text-deny">Список не загружен: {agents.error}</p>
          : !external.length ? <p className="text-[13px] text-muted">{agents.data ? 'Пока никто не подключён.' : 'Загрузка…'}</p> : (
          <ul className="fx-list">
            {external.map(a => (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
                <span className="fx-mod-icon" data-state={a.revoked ? 'off' : undefined}><Icon name="agents" size={15} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-ink">{a.name}</span>
                  <span className="mt-0.5 block text-xs text-muted">{a.last_seen ? `Был на связи ${verdictDateTime(a.last_seen).full}` : 'Ещё не подключался'}</span>
                </span>
                <span className="font-mono text-xs tabular-nums text-muted" title="Вызовов за сегодня">{a.calls_today ?? 0}</span>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <CreateAgentDialog open={open} onClose={() => setOpen(false)} onCreated={created => { if (created) setKey(created); agents.reload(); }} />
    </div>
  );
}
