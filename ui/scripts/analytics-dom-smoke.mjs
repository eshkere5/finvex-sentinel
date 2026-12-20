import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const statusFixture = {
  settings: {
    enabled: true, interval_sec: 60, batch_size: 20, max_small_calls: 5, max_large_calls: 10,
    relevance_threshold: 0.75, max_age_hours: 24, small_model: 'fixture-gate', large_model: 'fixture-analyst',
    watchlist: [{ symbol: 'SBER', exchange: 'MOEX', names: ['Сбербанк'] }],
  },
  counts: { analyzed: 1, filtered: 113 },
  last_run: { new: 0, duplicates: 0, gated: 1, filtered: 113, analyzed: 1, pushed: 0, errors: [], notes: [], ms: 42, at: '2026-12-01T10:00:00+00:00' },
  llm: { has_key: true, model: 'fixture-model' },
  demo: false,
  db: { ok: true, schema: 1 },
};
const sourcesFixture = {
  items: [{
    id: 'rss1', title: 'Лента 1', url: 'https://example.test/rss', kind: 'rss', enabled: 1, poll_sec: 300, builtin: 1,
    last_fetch_at: '2026-12-01T09:59:00+00:00', last_status: 'ok', last_error: null, last_count: 114, total_items: 114,
  }],
};
const baseItem = {
  source_id: 'rss1', url: 'https://example.test/item', published_at: '2026-12-01T09:58:00+00:00',
  fetched_at: '2026-12-01T09:59:00+00:00', ticker: 'SBER', relevance: 0.91, event_type: 'company',
  sentiment: 0.4, facts: ['факт'], pushed: 0, error: null, gate_model: 'gate-fixture', analyst_model: 'analyst-fixture',
};
const boardItems = Array.from({ length: 114 }, (_, i) => ({
  ...baseItem,
  id: i + 1,
  title: `Новость ${i + 1}`,
  stage: i === 0 ? 'analyzed' : 'filtered',
  relevance: i === 0 ? 0.91 : 0.0,
  analyst: i === 0
    ? { sentiment: 0.4, materiality: 0.7, category: 'company', ttl_hours: 5, summary: 'тестовое резюме', suggested_action: 'watch' }
    : null,
}));
const boardFixture = { items: boardItems, counts: { analyzed: 1, filtered: 113 } };

const stack = await startDemoStack();
let browser = null;
let offFetch = null;

try {
  browser = await launchBrowser('about:blank');
  let mode = 'missing';
  let nonGet = 0;
  let forwarded = 0;
  let heldRequest = null;
  let heldResolve = null;
  const errorBody = (code, message) => Buffer.from(JSON.stringify({ error: { code, message } })).toString('base64');
  const waitForMutation = () => new Promise(resolve => {
    if (heldRequest) resolve();
    else heldResolve = resolve;
  });
  const failMutation = async () => {
    assert.ok(heldRequest, 'non-GET must be held');
    await browser.send('Fetch.fulfillRequest', {
      requestId: heldRequest,
      responseCode: 500,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
      body: errorBody('news_action_test', 'Тестовый сбой новостного действия'),
    });
    heldRequest = null;
  };

  offFetch = browser.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const pathname = new URL(request.url).pathname;
    if (!pathname.startsWith('/api/news/')) {
      await browser.send('Fetch.continueRequest', { requestId }).catch(() => {});
      return;
    }
    if (request.method !== 'GET') {
      nonGet += 1;
      heldRequest = requestId;
      heldResolve?.();
      heldResolve = null;
      return;
    }
    if (mode === 'missing') {
      await browser.send('Fetch.fulfillRequest', {
        requestId, responseCode: 404,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: errorBody('not_found', 'неизвестный маршрут'),
      }).catch(() => {});
      return;
    }
    if (mode === 'error') {
      await browser.send('Fetch.fulfillRequest', {
        requestId, responseCode: 503,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: errorBody('news_unavailable', 'Тестовый новостной контур недоступен'),
      }).catch(() => {});
      return;
    }
    const body = pathname === '/api/news/status' ? statusFixture
      : pathname === '/api/news/sources' ? sourcesFixture
        : pathname === '/api/news/board' ? boardFixture
          : { items: [] };
    await browser.send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
      body: Buffer.from(JSON.stringify(body)).toString('base64'),
    }).catch(() => {});
  });
  await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*api/news/*', requestStage: 'Request' }] });
  await browser.send('Page.navigate', { url: `${stack.url}/#analytics` });
  await browser.waitFor(`document.body.innerText.includes('Тон новостей во времени')`, value => Boolean(value));
  await browser.waitFor(`document.body.innerText.includes('Цена · 1 день')`, value => Boolean(value));
  await browser.waitFor(`document.querySelector('section[aria-labelledby="leader-h"] svg polyline, section[aria-labelledby="leader-h"] svg circle') !== null`, value => Boolean(value));
  assert.match(await browser.evaluate(`document.querySelector('section[aria-labelledby="leader-h"]')?.innerText ?? ''`), /%/);
  assert.ok(await browser.evaluate(`document.querySelector('[data-analytics-tab="overview"]')?.getAttribute('aria-pressed') === 'true'`));
  await browser.evaluate(`document.querySelector('[data-analytics-tab="board"]')?.click()`);

  await browser.waitFor(`document.querySelector('[data-news-state="outdated"]') !== null`, value => Boolean(value));
  assert.match(await browser.evaluate(`document.querySelector('[data-news-state="outdated"]')?.innerText ?? ''`), /Новостной API недоступен/);

  mode = 'error';
  await browser.send('Page.reload', { ignoreCache: true });
  await browser.waitFor(`document.querySelector('[data-analytics-tab="board"]') !== null`, value => Boolean(value));
  await browser.evaluate(`document.querySelector('[data-analytics-tab="board"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-news-state="unavailable"]') !== null`, value => Boolean(value));
  assert.match(await browser.evaluate(`document.querySelector('[data-news-state="unavailable"]')?.innerText ?? ''`), /Источник недоступен/);

  mode = 'data';
  await browser.send('Page.reload', { ignoreCache: true });
  await browser.waitFor(`document.querySelector('[data-analytics-tab="board"]') !== null`, value => Boolean(value));
  await browser.evaluate(`document.querySelector('[data-analytics-tab="board"]')?.click()`);
  const rowCount = await browser.waitFor(
    `document.querySelectorAll('section[aria-label="Борд заголовков"] tbody tr[data-board-title], section[aria-label="Борд заголовков"] tbody tr').length`,
    value => value >= 114,
  );
  assert.equal(await browser.evaluate(`[...document.querySelectorAll('[data-board-title]')].filter(b => b.tabIndex === 0).length`), 1);

  await browser.evaluate(`document.querySelector('[data-board-title]')?.focus()`);
  await browser.press('ArrowDown', 'ArrowDown', 40);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('aria-expanded') ?? null`), 'false');
  assert.match(await browser.evaluate(`document.activeElement?.innerText ?? ''`), /Новость 2/);
  await browser.press('End', 'End', 35);
  assert.match(await browser.evaluate(`document.activeElement?.innerText ?? ''`), /Новость 114/);
  assert.ok(await browser.evaluate(`document.querySelector('section[aria-label="Борд заголовков"] table')?.parentElement?.scrollTop > 0`));
  await browser.press(' ', 'Space', 32);
  await browser.waitFor(`document.querySelector('section[aria-label="Борд заголовков"]')?.innerText.includes('Основная модель: analyst-fixture') ?? false`, value => Boolean(value));
  assert.match(await browser.evaluate(`document.querySelector('section[aria-label="Борд заголовков"]')?.innerText ?? ''`), /Источник: Лента 1/);

  await browser.evaluate(`document.querySelector('[data-analytics-tab="sources"]')?.focus()`);
  await browser.press(' ', 'Space', 32);
  await browser.waitFor(`document.querySelector('section[aria-label="Источники новостей"] table') !== null`, value => Boolean(value));
  const testButton = `document.querySelector('[data-network-action="news-source-test"]')`;
  await browser.evaluate(`${testButton}?.focus()`);
  await browser.press(' ', 'Space', 32);
  const sourceDialog = await browser.waitFor(
    `document.querySelector('[data-news-confirm="source-test"]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(sourceDialog, /Проверить ленту «Лента 1»/);
  assert.match(sourceDialog, /Стоимость/);
  assert.match(sourceDialog, /LLM не вызывается/);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-news-confirm-action') ?? null`), 'cancel');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-news-confirm="source-test"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-source-id') ?? null`), 'rss1');

  await browser.evaluate(`${testButton}?.click()`);
  await browser.waitFor(`document.querySelector('[data-news-confirm="source-test"]') !== null`, value => Boolean(value));
  await browser.evaluate(`document.querySelector('[data-news-confirm="source-test"] [data-news-confirm-action="confirm"]')?.click()`);
  await waitForMutation();
  assert.equal(await browser.evaluate(`document.querySelector('[data-news-confirm="source-test"] [data-news-confirm-action="confirm"]')?.disabled ?? false`), true);
  assert.equal(await browser.evaluate(`document.querySelector('[data-news-confirm="source-test"] [data-news-confirm-action="confirm"]')?.innerText.trim() ?? null`), 'Проверяю…');
  await failMutation();
  await browser.waitFor(`document.querySelector('[data-news-error="source-test"]') !== null`, value => Boolean(value));
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('role') ?? null`), 'alert');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-news-confirm="source-test"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-source-id') ?? null`), 'rss1');

  await browser.evaluate(`document.querySelector('[data-analytics-tab="pipeline"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-network-action="run-news"]') !== null`, value => Boolean(value));
  const runButton = `document.querySelector('[data-network-action="run-news"]')`;
  await browser.evaluate(`${runButton}?.focus()`);
  await browser.press(' ', 'Space', 32);
  const runDialog = await browser.waitFor(
    `document.querySelector('[data-news-confirm="run"]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(runDialog, /Стоимость/);
  assert.match(runDialog, /вызовов малой модели/);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-news-confirm-action') ?? null`), 'cancel');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-news-confirm="run"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-network-action') ?? null`), 'run-news');

  await browser.evaluate(`${runButton}?.click()`);
  await browser.waitFor(`document.querySelector('[data-news-confirm="run"]') !== null`, value => Boolean(value));
  await browser.evaluate(`document.querySelector('[data-news-confirm="run"] [data-news-confirm-action="confirm"]')?.click()`);
  await waitForMutation();
  assert.equal(await browser.evaluate(`document.querySelector('[data-news-confirm="run"] [data-news-confirm-action="confirm"]')?.disabled ?? false`), true);
  assert.equal(await browser.evaluate(`document.querySelector('[data-news-confirm="run"] [data-news-confirm-action="confirm"]')?.innerText.trim() ?? null`), 'Выполняю…');
  await failMutation();
  await browser.waitFor(`document.querySelector('[data-news-error="run"]') !== null`, value => Boolean(value));
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('role') ?? null`), 'alert');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-news-confirm="run"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-network-action') ?? null`), 'run-news');

  assert.equal(nonGet, 2, 'source test and run must be intercepted');
  assert.equal(forwarded, 0, 'no non-GET may reach the backend');
  await browser.send('Fetch.disable').catch(() => {});
  offFetch();
  offFetch = null;

  console.log(`Analytics DOM smoke: ${rowCount} rows, 404/503 states, keyboard scroll/expand, source/run confirmations, ${nonGet} intercepted / ${forwarded} forwarded — ok`);
} finally {
  offFetch?.();
  await browser?.close();
  await stack.stop();
}
