import { chat } from './chat';
import { charts, reviews, type Answers, type Json } from './records';
import { emit } from './stream';

/**
 * Сервер стенда. Чтение отдаёт записанные ответы, действия меняют их копию в памяти страницы.
 * Решения здесь не считаются: правил, проверок и связи с биржей в этом репозитории нет.
 */
interface Call { path: string; query: URLSearchParams; body: Json }
type Handler = (call: Call, match: RegExpExecArray) => Json | Promise<Json>;

class Refusal extends Error {
  constructor(public status: number, message: string, public code = 'stand') { super(message); }
}
const refuse = (message: string, status = 409): never => { throw new Refusal(status, message); };

const NO_CORE = 'Это считает сервер Finvex. В стенде его нет, здесь показаны записанные результаты.';
const NO_KEYS = 'Стенд не принимает ключи и никуда их не отправляет. Оставьте поле пустым.';
const NO_NET = 'Стенд не выходит в сеть.';
const NOT_COUNTED = 'Учебный ответ стенда: правила не считались, заявка принята, чтобы показать её путь.';

let db: Answers = {};
let serial = 100;

const at = (shiftMs = 0) => new Date(Date.now() + shiftMs).toISOString().replace(/\.\d+Z$/, '+00:00');
const uid = (prefix: string) => `${prefix}_${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, '0')}`;
const round = (n: number, digits = 8) => Number(n.toFixed(digits));

async function hash(value: Json): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

const find = (items: Json[], key: string, value: unknown): Json => items.find(x => x[key] === value) ?? refuse('Запись не найдена.', 404);
const agents = () => db['/api/agents'].items as Json[];
const verdicts = () => db['/api/verdicts?limit=300'].items as Json[];
const approvals = () => db['/api/approvals?limit=500'].items as Json[];
const external = () => db['/api/runtime'].external;
const priceOf = (symbol: string): number => db[`/api/terminal?symbol=${symbol}`]?.tick.price ?? refuse('Этого инструмента нет в записи стенда.', 404);

/* Решения и заявки */

async function record(agent: Json, intent: Json, decision: string, extra: Json): Promise<Json> {
  const ledger = db['/api/ledger'];
  const market = db[`/api/market-context?symbol=${intent.symbol}`];
  const verdict = {
    id: uid('vd'), ts: at(), agent_id: agent.id, agent_name: agent.name, mode: agent.mode, decision,
    intent: { client_id: '', rationale: 'Ручная заявка', confidence: null, sources: [], task_id: '', action_id: uid('act'), mandate_id: '', idempotency_key: '', claims: [], action: 'place_order', ...intent },
    checks: [{ rule_id: 'stand', name: 'Стенд', status: 'skip', message: NOT_COUNTED, severity: 'info', suggested_quantity: null, retry_after: null }],
    reasons: [], suggested_quantity: null, executed: false, execution_note: '', codes: [], retry_after: null,
    context: { price: market.price, price_time: market.price_time, data_age_min: 0, regime: market.regime, adx: market.adx, currency: market.currency, sources: ['price:DEMO'] },
    agent_message: '', policy_version: '', policy_hash: '', mandate_structure_hash: '', directive_hash: '', data_snapshot_id: '', approval_id: '', task_id: '', reservation_id: '',
    ...extra,
  };
  const head = await hash([ledger.head, verdict]);
  const seq = ledger.count + 1;
  const line = { seq, ts: verdict.ts, kind: 'verdict', agent: agent.name, decision, symbol: intent.symbol, side: intent.side, hash: head.slice(0, 16) };
  Object.assign(ledger, { count: seq, head, last_ts: verdict.ts, chain: { ok: true, checked: seq, head } });
  ledger.entries.unshift(line);
  ledger.blocks.push({ seq, kind: 'verdict', decision, bad: false });
  const row = { ...verdict, ledger_hash: head };
  verdicts().unshift(row);

  const { stats } = db['/api/state'];
  stats.total += 1; stats.all_time += 1; stats[decision] += 1; stats.ledger = ledger.chain;

  const text = `${agent.name}: ${intent.side === 'buy' ? 'покупка' : 'продажа'} ${intent.symbol} ${intent.quantity}, ${verdict.agent_message || 'записано'}`;
  const lines = [{ level: decision === 'deny' ? 'WARNING' : 'DEFAULT', module: 'guard', tag: 'VERDICT', text }];
  const event = emit('verdict', { id: row.id, ts: row.ts, symbol: intent.symbol, side: intent.side, quantity: intent.quantity, decision,
    agent_name: agent.name, price: market.price, limit_price: intent.limit_price, confidence: null, lines });
  const snap = db[`/api/terminal?symbol=${intent.symbol}`];
  snap.markers.push({ id: row.id, ts: row.ts, side: intent.side, price: intent.limit_price ?? market.price, decision, quantity: intent.quantity, agent: agent.name });
  snap.logs.push({ ...lines[0], id: event.id, ts: event.ts });
  snap.intents.push([row.ts, decision, intent.symbol]);
  snap.last_id = event.id;
  return row;
}

function book(intent: Json, agentId: string, verdictId: string, approvalId = ''): Json {
  const price = priceOf(intent.symbol);
  const filled = intent.order_type === 'market';
  const order = {
    book: 'BYBIT', client_order_id: verdictId, venue: 'BYBIT', symbol: intent.symbol, side: intent.side, order_type: intent.order_type,
    limit_price: intent.limit_price ?? null, quantity: intent.quantity, venue_order_id: `S-${++serial}`, status: filled ? 'filled' : 'accepted',
    filled_qty: filled ? intent.quantity : 0, filled_price: filled ? price : 0, agent_id: agentId, verdict_id: verdictId, approval_id: approvalId,
    ts: at(), note: '', updated_at: at(),
  };
  external().orders.unshift(order);
  const account = external().accounts[0];
  if (filled && account) {
    const signed = intent.side === 'buy' ? intent.quantity : -intent.quantity;
    account.cash = round(account.cash - signed * price, 2);
    const held = account.positions.find((p: Json) => p.symbol === intent.symbol);
    if (held) held.quantity = round(held.quantity + signed);
    else account.positions.push({ symbol: intent.symbol, quantity: round(signed) });
  }
  return order;
}

async function place({ body }: Call): Promise<Json> {
  const operator = find(agents(), 'kind', 'operator');
  const intent = { symbol: body.symbol, side: body.side, quantity: body.quantity, order_type: body.order_type, limit_price: body.limit_price ?? null };
  priceOf(intent.symbol);
  if (external().control.stopped) {
    const reason = 'Торговля остановлена оператором.';
    return record(operator, intent, 'deny', { reasons: [reason], codes: ['stopped'], execution_note: 'Не отправлено', agent_message: reason });
  }
  const market = intent.order_type === 'market';
  const row = await record(operator, intent, 'allow', { executed: market, execution_note: market ? 'Исполнено на учебном счёте' : 'Заявка стоит, ждёт цену', agent_message: 'Принято стендом' });
  book(intent, operator.id, row.id);
  return row;
}

/* Согласования */

function queue(query: URLSearchParams): Json {
  const all = db['/api/approvals?limit=500'];
  for (const a of approvals()) {
    if (a.status === 'awaiting_approval' && Date.parse(a.expires_at) <= Date.now()) settle(a, 'expired', 'Срок решения вышел', 'finvex');
  }
  const status = query.get('status');
  const by: Record<string, number> = Object.fromEntries(Object.keys(all.stats.by_status).map(k => [k, 0]));
  for (const a of approvals()) by[a.status] = (by[a.status] ?? 0) + 1;
  return { ...all, now: at(), stats: { total: approvals().length, by_status: by }, items: approvals().filter(a => !status || a.status === status) };
}

function settle(card: Json, to: string, reason: string, actor = 'оператор') {
  const step = to === 'executed' ? { approval: 'approved', execution: 'executed' } : { approval: to, execution: 'blocked' };
  card.log.push({ task_id: card.task_id, approval_id: card.approval_id, step: 'approval', from: card.status, to: step.approval, actor, ts: at(), reason });
  Object.assign(card, { status: to, steps: step, reason });
}

function decide({ body }: Call, match: RegExpExecArray): Json {
  const card = find(approvals(), 'approval_id', decodeURIComponent(match[1]));
  const action = match[2];
  if (action === 'reconcile') return refuse(NO_CORE);
  if (card.status !== 'awaiting_approval') return refuse('Решение по этой задаче уже принято.');
  if (action === 'deny') settle(card, 'denied', body?.reason ?? '');
  if (action === 'cancel') settle(card, 'cancelled', 'Отменено оператором');
  if (action !== 'approve') return card;
  if (external().control.stopped) return refuse('Торговля остановлена. Сначала возобновите её.');
  const order = book(card.intent, card.agent_id, card.verdict_id, card.approval_id);
  Object.assign(card, { approved_by: 'оператор', approved_at: at(), consumed_at: at(), broker_ref: order.venue_order_id });
  settle(card, 'executed', `Исполнено ${card.intent.quantity} на учебном счёте`);
  const verdict = verdicts().find(v => v.id === card.verdict_id);
  if (verdict) Object.assign(verdict, { executed: true, execution_note: 'Исполнено после согласования' });
  return card;
}

/* Остановка торговли */

function stop({ body }: Call): Json {
  Object.assign(external().control, { stopped: true, reason: body?.reason ?? '', actor: body?.actor ?? 'оператор', at: at() });
  for (const a of approvals()) if (a.status === 'awaiting_approval') settle(a, 'cancelled', 'Торговля остановлена');
  for (const o of external().orders) if (o.status === 'accepted') o.status = 'cancelled';
  return { reports: [{ gate_stopped_after: true, failed_orders: [], failed_approvals: [] }] };
}

function resume(): Json {
  Object.assign(external().control, { stopped: false, reason: '', actor: '', at: null });
  return { ok: true };
}

/* Планы по цене */

function savePlan({ body }: Call): Json {
  const plans = external().plans as Json[];
  const { hours, ...fields } = body;
  if (body.id) {
    const plan = find(plans, 'id', body.id);
    Object.assign(plan, fields);
    return { plan: note(plan, 'уровни изменены'), warnings: [] };
  }
  const plan = {
    id: uid('pl'), cross: body.kind === 'buy' || body.kind === 'corridor' ? 'down' : 'up', phase: 'wait', status: 'active', leg: '', approval_id: '', retry_at: null,
    held: null, entry_price: null, cycles: 0, result: 0, created_at: at(), expires_at: hours ? at(hours * 3_600_000) : null, note: '', events: [],
    price: priceOf(body.symbol), price_at: at(), ...fields,
  };
  plans.unshift(note(plan, 'план стоит, в стенде он не срабатывает'));
  return { plan, warnings: [] };
}

function note(plan: Json, text: string): Json {
  plan.note = text;
  plan.events.push({ ts: at(), level: 'DEFAULT', text });
  return plan;
}

function planState({ body }: Call): Json {
  const plan = find(external().plans, 'id', body.id);
  const [status, text] = ({ pause: ['paused', 'поставлен на паузу'], resume: ['active', 'продолжен'], cancel: ['cancelled', 'снят'] } as Record<string, string[]>)[body.action] ?? refuse('Неизвестное действие.', 400);
  plan.status = status;
  return { plan: note(plan, text) };
}

/* Агенты */

function addAgent({ body }: Call): Json {
  if (body.api_key) return refuse(NO_KEYS, 400);
  if (!body.name) return refuse('Укажите название агента.', 400);
  const sample = agents()[0];
  const agent = {
    ...sample, id: uid('ag'), name: body.name, kind: body.kind, mode: body.mode ?? 'shadow', context_profile: body.context_profile ?? 'full', call_quota: body.call_quota ?? 500,
    created: at(), overrides: {}, config: body.config ?? {}, last_seen: '', calls: 0, calls_today: 0, archived: false, revoked: false, owner: '', valid_until: '',
    revoked_at: '', revoked_by: '', verdicts: 0, has_key: false, admission: 'none', call_quota_left: body.call_quota ?? 500,
  };
  agents().splice(agents().length - 1, 0, agent);
  return { agent, key: body.kind === 'external' ? standKey() : '' };
}

const standKey = () => `stand_${crypto.randomUUID().replaceAll('-', '')}`;

function editAgent({ body }: Call): Json {
  const { id, rotate_key: rotate, emergency, ...fields } = body;
  const agent = find(agents(), 'id', id);
  if (fields.archived) fields.revoked = true;
  if (fields.revoked !== undefined) Object.assign(fields, fields.revoked ? { revoked_at: at(), revoked_by: 'оператор' } : { revoked_at: '', revoked_by: '' });
  Object.assign(agent, fields);
  if (emergency) for (const a of approvals()) if (a.agent_id === id && a.status === 'awaiting_approval') settle(a, 'cancelled', 'Агент остановлен');
  return { agent, ...(rotate ? { key: standKey() } : {}) };
}

function dropAgent({ query }: Call): Json {
  const id = query.get('id');
  db['/api/agents'].items = agents().filter(a => a.id !== id);
  db['/api/verdicts?limit=300'].items = verdicts().filter(v => v.agent_id !== id);
  return { ok: true };
}

function checkPassport({ body }: Call): Json {
  const papers = Object.entries(db).filter(([k]) => k.startsWith('/api/agents/passport')).map(([, v]) => v);
  const mine = papers.find(p => p.attestation?.sig && p.attestation.sig === body?.attestation?.sig);
  if (!mine) return refuse('Стенд узнаёт только паспорта, скачанные в нём самом. Чужую подпись проверяет сервер Finvex.', 400);
  const { agent, owner, valid_until, issuer } = body;
  const same = JSON.stringify(mine) === JSON.stringify(body);
  return { valid: same, reason: same ? '' : 'содержимое изменено после подписи', own: true, key_id: issuer?.key_id, agent: agent?.name, owner, valid_until };
}

/* Мандаты, правила, модули, деньги */

async function addMandate({ body }: Call): Promise<Json> {
  const { owner, text, directive, structure } = body;
  const item = {
    ...structure, id: uid('man'), owner, text, directive, status: 'draft', version: 1, created_at: at(), updated_at: at(), approved_by: null, approved_at: null,
    revoked_at: null, directive_hash: await hash(directive), structure_hash: await hash(structure),
  };
  db['/api/mandates'].items.unshift(item);
  return { item };
}

async function editMandate({ body }: Call): Promise<Json> {
  const item = find(db['/api/mandates'].items, 'id', body.id);
  if (body.action === 'activate') Object.assign(item, { status: 'active', approved_by: 'оператор', approved_at: at() });
  if (body.action === 'revoke') Object.assign(item, { status: 'revoked', revoked_at: at() });
  if (body.action === 'update') Object.assign(item, { directive: body.directive, directive_hash: await hash(body.directive), version: item.version + 1, status: 'draft', approved_by: null, approved_at: null });
  item.updated_at = at();
  return { item };
}

async function saveRules({ body }: Call): Promise<Json> {
  const rules = db['/api/rules'];
  for (const [id, next] of Object.entries(body.rules as Json)) {
    if (JSON.stringify(rules.rules[id]) === JSON.stringify(next)) continue;
    rules.rules[id] = next;
    const meta = rules.meta.find((m: Json) => m.id === id);
    if (meta) meta.enabled = (next as Json).enabled;
    const row = { rule: id, actor: 'оператор', fingerprint: '', ts: at(), reason: 'изменено на стенде', seq: rules.audit.length + 1 };
    rules.audit.push({ ...row, hash: await hash([rules.audit.at(-1)?.hash, row]) });
    Object.assign(rules.audit_verify, { checked: rules.audit.length, head: rules.audit.at(-1).hash });
  }
  return rules;
}

function toggleModule({ body }: Call): Json {
  const items = db['/api/modules'].items as Json[];
  const module = find(items, 'id', body.id);
  if (!body.enabled) {
    if (!module.can_disable) return refuse('Этот модуль выключить нельзя.');
    const user = items.find(m => m.enabled && m.requires.includes(module.id));
    if (user) return refuse(`Сначала выключите «${user.title}»: он работает поверх этого модуля.`);
  } else {
    const missing = module.requires.map((id: string) => find(items, 'id', id)).find((m: Json) => !m.enabled);
    if (missing) return refuse(`Сначала включите «${missing.title}».`);
  }
  module.enabled = body.enabled;
  emit('module', { id: module.id, enabled: module.enabled, action: 'toggle' }, { module: module.id });
  return { items };
}

function money({ body }: Call, match: RegExpExecArray): Json {
  const { wallets, accounts } = db['/api/balance'];
  if (match[1] === 'mode') wallets.mode = body.mode;
  if (match[1] === 'accept') for (const row of [...wallets.venues, ...accounts]) if (row.id === body.book) row.jump = null;
  if (match[1] === 'amount') {
    const wallet = find(wallets.agents, 'agent_id', body.agent_id);
    const change = (body.amount ?? 0) - (wallet.start ?? 0);
    const venue = wallets.venues.find((v: Json) => v.id === wallet.book);
    if (venue && change > venue.spare) return refuse(`Свободно только ${venue.spare.toFixed(0)} ${venue.currency}.`);
    Object.assign(wallet, { start: body.amount, cash: wallet.cash + change, free: wallet.free + change, equity: wallet.equity + change });
    wallet.result_pct = wallet.start ? wallet.result / wallet.start * 100 : null;
    if (venue) venue.spare -= change;
  }
  return wallets;
}

/* Новости, подключения, поток */

function addSource({ body }: Call): Json {
  if (!/^https:\/\//.test(body.url)) return refuse('Нужен адрес, который начинается с https.', 400);
  const item = { id: uid('src'), title: body.title, url: body.url, kind: 'rss', enabled: 1, poll_sec: body.poll_sec ?? 300, builtin: 0, last_fetch_at: null,
    last_status: null, last_error: null, last_count: 0, total_items: 0, license: '', terms_url: '' };
  db['/api/news/sources'].items.push(item);
  return { item };
}

function editSource({ body }: Call): Json {
  const item = find(db['/api/news/sources'].items, 'id', body.id);
  return { item: Object.assign(item, body.enabled === undefined ? {} : { enabled: Number(body.enabled) }, body.poll_sec ? { poll_sec: body.poll_sec } : {}) };
}

function dropSource({ query }: Call): Json {
  const store = db['/api/news/sources'];
  store.items = store.items.filter((s: Json) => s.id !== query.get('id') || s.builtin);
  return { ok: true };
}

function connection({ body }: Call): Json {
  if (body.enabled === undefined || Object.values(body).some(v => typeof v === 'object' && v)) return refuse(NO_KEYS, 400);
  const row = find(db['/api/execution-connections'].items, 'provider', body.provider);
  if (row.mode !== 'paper') return refuse('Тестовую биржу подключает сервер Finvex по вашему ключу. В стенде доступен учебный счёт.');
  Object.assign(row, { enabled: body.enabled, configured: body.enabled, updated_at: at() });
  return db['/api/execution-connections'];
}

function flowView({ query }: Call): Json {
  const symbol = query.get('symbol') ?? '';
  const view = db[`/api/flow?symbol=${symbol}`];
  const now = Date.now();
  return view ? { ...view, now, last_t: now - 2000, book_t: now - 1000 } : { venue: query.get('exchange') || 'moex', symbol, state: 'unsupported', tracked: db['/api/flow?symbol=BTCUSDT'].tracked };
}

/* Маршруты */

const READ: [RegExp, Handler][] = [
  [/^\/api\/verdicts$/, ({ query }) => {
    const agent = query.get('agent');
    return { items: verdicts().filter(v => !agent || v.agent_id === agent).slice(0, Number(query.get('limit')) || 100) };
  }],
  [/^\/api\/approvals$/, ({ query }) => queue(query)],
  [/^\/api\/flow$/, flowView],
  [/^\/api\/asset$/, async ({ query }) => {
    const venue = query.get('exchange');
    if (venue && venue !== 'bybit' && venue !== 'moex') return refuse('В стенде записаны свечи Bybit и MOEX. Другие биржи работают в полном Finvex.', 404);
    return (await charts())[`/api/asset?symbol=${query.get('symbol')}&range=${query.get('range')}`] ?? refuse(`Этого инструмента нет в записи. Есть ${db['/api/assets'].items.map((a: Json) => a.symbol).join(', ')}.`, 404);
  }],
  [/^\/api\/(decision|replay)$/, async ({ path, query }) => (await reviews())[`${path}?id=${query.get('id')}`]
    ?? refuse('Разбор есть у решений из записи. Для заявок, сделанных на стенде, его некому считать.', 404)],
  [/^\/api\/decision\/source$/, async ({ path, query }) => (await reviews())[`${path}?name=${query.get('name')}`]
    ?? { source: query.get('name'), total: 0, unmarked: 0, decisions: {}, items: [] }],
  [/^\/api\/news\/board$/, ({ query }) => {
    const board = db[`/api/news/board?view=${query.get('view') ?? 'all'}`];
    const symbol = query.get('symbol');
    return symbol ? { ...board, items: board.items.filter((n: Json) => n.ticker === symbol) } : board;
  }],
  [/^\/api\/agents\/exam$/, ({ query }) => db[`/api/agents/exam?id=${query.get('id')}`] ?? { state: 'none', text: 'экзамен не пройден', report: null, running: null, error: '', calls: 14 }],
  [/^\/api\/agents\/passport$/, ({ query }) => db[`/api/agents/passport?id=${query.get('id')}`] ?? refuse('Паспорт подписывает сервер Finvex. В стенде он есть у агентов из записи.', 404)],
];

const WRITE: Record<string, [RegExp, Handler][]> = {
  POST: [
    [/^\/api\/orders\/place$/, place],
    [/^\/api\/approvals\/deferred$/, () => ({ executed: [], cancelled: [], errors: [] })],
    [/^\/api\/approvals\/([^/]+)\/(approve|deny|cancel|reconcile)$/, decide],
    [/^\/api\/runtime\/stop-all$/, stop],
    [/^\/api\/runtime\/resume$/, resume],
    [/^\/api\/runtime\//, () => ({ ok: true })],
    [/^\/api\/execution-orders\/cancel$/, ({ body }) => Object.assign(find(external().orders, 'client_order_id', body.client_order_id), { status: 'cancelled', updated_at: at() })],
    [/^\/api\/execution-orders\/reconcile$/, () => ({ ok: true })],
    [/^\/api\/plans(\/update)?$/, savePlan],
    [/^\/api\/plans\/state$/, planState],
    [/^\/api\/agents$/, addAgent],
    [/^\/api\/agents\/passport\/check$/, checkPassport],
    [/^\/api\/mandates$/, addMandate],
    [/^\/api\/balance\/(mode|amount|accept)$/, money],
    [/^\/api\/news\/sources$/, addSource],
    [/^\/api\/news\/sources\/test$/, () => ({ ok: false, error: NO_NET })],
    [/^\/api\/news\/run$/, () => ({ skipped: `${NO_NET} Показана записанная лента.` })],
    [/^\/api\/flow\/threshold$/, ({ body }) => {
      const view = db[`/api/flow?symbol=${body.symbol}`] ?? refuse('Нет данных по инструменту.', 404);
      return Object.assign(view, { threshold_user: body.value, threshold: body.value ?? view.threshold_auto });
    }],
    [/^\/api\/flow\/forget$/, ({ body }) => {
      for (const [k, view] of Object.entries(db)) if (k.startsWith('/api/flow?')) view.tracked = view.tracked.filter((t: Json) => t.symbol !== body.symbol);
      return { ok: true };
    }],
    [/^\/api\/notice$/, ({ body }) => {
      if (body.url && !/^https:\/\/[^/]+/.test(body.url)) return refuse('Нужен адрес, который начинается с https.', 400);
      return Object.assign(db['/api/notice'], { enabled: !!body.url, host: body.url ? new URL(body.url).host : '', last: null });
    }],
    [/^\/api\/notice\/telegram$/, ({ body }) => body.token ? refuse('Стенд не выходит в сеть и не принимает ключи.', 400) : db['/api/notice']],
    [/^\/api\/notice\/test$/, () => Object.assign(db['/api/notice'], { last: { at: at(), ok: false, error: 'стенд не выходит в сеть' } })],
    [/^\/api\/(settings|adapters)\/check$/, () => ({ ok: false, message: NO_NET })],
    [/^\/api\/execution-connections\/test$/, () => ({ ok: false, message: NO_NET })],
    [/^\/api\/module-links$/, () => refuse('Модуль по сети подключает сервер Finvex. Стенд показывает модули из записи.')],
    [/^\/api\/chat$/, ({ body }) => chat(String(body.text ?? ''), db)],
  ],
  PUT: [
    [/^\/api\/rules$/, saveRules],
    [/^\/api\/news\/settings$/, ({ body }) => ({ settings: Object.assign(db['/api/news/status'].settings, body) })],
    [/^\/api\/settings$/, ({ body }) => {
      if (body.api_key) return refuse(NO_KEYS, 400);
      return Object.assign(db['/api/settings'], { provider: body.provider, base_url: body.base_url, model: body.model });
    }],
    [/^\/api\/execution-connections$/, connection],
  ],
  PATCH: [
    [/^\/api\/agents$/, editAgent],
    [/^\/api\/mandates$/, editMandate],
    [/^\/api\/modules$/, toggleModule],
    [/^\/api\/news\/sources$/, editSource],
  ],
  DELETE: [
    [/^\/api\/agents$/, dropAgent],
    [/^\/api\/news\/sources$/, dropSource],
  ],
};

const KEYS = ['view', 'id', 'name', 'symbol', 'range', 'tf'];

function recorded({ path, query }: Call): Json {
  const params = KEYS.filter(k => query.has(k)).map(k => `${k}=${query.get(k)}`).join('&');
  return db[params ? `${path}?${params}` : path] ?? refuse('Этого ответа нет в записи стенда.', 404);
}

async function answer(method: string, call: Call): Promise<Json> {
  const routes = method === 'GET' ? READ : WRITE[method] ?? [];
  for (const [pattern, handler] of routes) {
    const match = pattern.exec(call.path);
    if (match) return handler(call, match);
  }
  return method === 'GET' ? recorded(call) : refuse(NO_CORE);
}

const reply = (body: Json, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Выгрузка журнала: ссылка скачивает файл, собранный из записей на странице. */
function exportJournal(url: URL, name: string) {
  const since = Date.now() - Number(url.searchParams.get('days') || 7) * 86_400_000;
  const agent = url.searchParams.get('agent');
  const rows = verdicts().filter(v => Date.parse(v.ts) >= since && (!agent || v.agent_id === agent)).map(v => ({
    ts: v.ts, agent: v.agent_name, symbol: v.intent.symbol, side: v.intent.side, quantity: v.intent.quantity, decision: v.decision, reasons: v.reasons.join('; '), hash: v.ledger_hash,
  }));
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const text = url.pathname.endsWith('.csv')
    ? `\uFEFF${['ts', 'agent', 'symbol', 'side', 'quantity', 'decision', 'reasons', 'hash'].join(',')}\n${rows.map(r => Object.values(r).map(cell).join(',')).join('\n')}\n`
    : JSON.stringify({ source: 'учебные данные стенда', items: rows }, null, 2);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text]));
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function startServer(answers: Answers) {
  db = answers;
  const network = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin || !/^\/(api|gateway)\//.test(url.pathname)) return network(input, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    if (method !== 'GET') await new Promise(done => window.setTimeout(done, 180));
    try {
      const data = await answer(method, { path: url.pathname, query: url.searchParams, body });
      if (init?.signal?.aborted) throw new DOMException('Запрос отменён', 'AbortError');
      return reply(data);
    } catch (e) {
      if (e instanceof Refusal) return reply({ error: { code: e.code, message: e.message } }, e.status);
      throw e;
    }
  };
  document.addEventListener('click', event => {
    const link = (event.target as Element | null)?.closest?.('a[href*="/api/comply/export"]') as HTMLAnchorElement | null;
    if (!link) return;
    event.preventDefault();
    exportJournal(new URL(link.href), link.download);
  });
}
