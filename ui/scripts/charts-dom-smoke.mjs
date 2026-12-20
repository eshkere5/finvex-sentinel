import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

/**
 * DOM-смоук графиков на ECharts: SVG внутри role="img", aria-label, таблица данных,
 * отсутствие ошибок в консоли, отсутствие горизонтального переполнения на 390 px
 * и отключение анимации при prefers-reduced-motion.
 */
const stack = await startDemoStack();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = async (path, method = 'GET', body) => {
  const r = await fetch(`${stack.backendUrl}${path}`, {
    method,
    headers: { 'X-Token': stack.token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  assert.ok(r.ok, `${method} ${path}: ${r.status} ${JSON.stringify(data)}`);
  return data;
};

const errors = [];
const browser = await launchBrowser('about:blank', { width: 1440, height: 900 });
browser.on('Runtime.exceptionThrown', p => errors.push(`exception: ${p.exceptionDetails?.text ?? ''} ${p.exceptionDetails?.exception?.description ?? ''}`));
browser.on('Runtime.consoleAPICalled', p => {
  if (p.type === 'error') errors.push(`console.error: ${(p.args ?? []).map(a => a.value ?? a.description ?? '').join(' ')}`);
});

const tableRows = chart => browser.evaluate(`document.querySelectorAll('[data-chart="${chart}"] [data-chart-table] tbody tr').length`);
const chartPoints = chart => browser.evaluate(`Number(document.querySelector('[data-chart="${chart}"]')?.getAttribute('data-chart-points'))`);

async function page(width, hash) {
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${stack.url}/${hash}` });
}

async function checkChart(chart, hash, label) {
  await page(1440, hash);
  const selector = `[data-chart="${chart}"] [role="img"] svg`;
  await browser.waitFor(`document.querySelector('${selector}') !== null`, Boolean, 120, 250);
  const aria = await browser.evaluate(`document.querySelector('[data-chart="${chart}"] [role="img"]')?.getAttribute('aria-label') ?? ''`);
  assert.ok(aria.length > 20, `${label}: aria-label`);
  const points = await chartPoints(chart);
  assert.ok(points >= 2, `${label}: точек ${points}`);
  const rows = await tableRows(chart);
  assert.equal(rows, points, `${label}: строк таблицы ${rows} != точек ${points}`);
  console.log(`${label}: svg, aria-label, ${rows} строк таблицы — ok`);
}

try {
  // Демо-стек сеет вердикты; один needs_approval добавляем сами, чтобы проверить 4-ю серию.
  const mandate = await api('/api/mandates', 'POST', {
    owner: 'оператор',
    text: 'Смоук согласований для графиков',
    structure: {
      symbols: ['SBER'], sides: ['buy'], allowed_actions: ['place_order'], max_quantity: 10,
      max_notional: null, max_orders_per_day: 5, valid_from: '2026-01-01T00:00:00+03:00',
      valid_until: '2027-12-31T23:59:00+03:00', agents: [], require_approval: true,
      approval_mode: 'operator', windows: [], conditions: [],
    },
  });
  await api('/api/mandates', 'PATCH', { id: mandate.item.id, action: 'activate', actor: 'оператор' });
  const verdict = await api('/api/intent', 'POST', {
    symbol: 'SBER', side: 'buy', quantity: 3, rationale: 'Проверка графика согласований', confidence: 0.6,
  });
  assert.equal(verdict.decision, 'needs_approval');

  await checkChart('agent-balance', '#agents', 'Баланс агентов');
  await checkChart('verdict-timeline', '#journal', 'Решения во времени');
  await checkChart('verdict-balance', '#journal', 'Допуск и барьеры');

  const journal = await browser.evaluate(`document.body.innerText`);
  assert.match(journal, /Согласование/, 'в легенде журнала есть «Согласование»');

  // Таблица — доступная альтернатива: фильтр по интервалу работает с клавиатуры.
  const clicked = await browser.evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-chart="verdict-timeline"] [data-chart-table] tbody tr')];
    const row = rows.find(tr => Number(tr.lastElementChild?.textContent) > 1);
    if (!row) return false;
    row.querySelector('button')?.click();
    return true;
  })()`);
  assert.equal(clicked, true, 'нашелся интервал с двумя вердиктами');
  await sleep(300);
  assert.equal(await browser.evaluate(`[...document.querySelectorAll('[data-chart="verdict-timeline"] [data-chart-table] tbody button')].filter(b => b.getAttribute('aria-pressed') === 'true').length`), 1);
  console.log('Таблица журнала: фильтр по интервалу — ok');

  // 390 px: графики и таблицы не дают горизонтального переполнения страницы.
  for (const [hash, chart, label] of [
    ['#agents', 'agent-balance', 'Агенты 390'],
    ['#journal', 'verdict-timeline', 'Журнал 390'],
    ['#journal', 'verdict-balance', 'Допуск и барьеры 390'],
  ]) {
    await page(390, hash);
    await browser.waitFor(`document.querySelector('[data-chart="${chart}"] [role="img"] svg') !== null`, Boolean, 120, 250);
    const overflow = await browser.evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.ok(overflow <= 1, `${label}: горизонтальное переполнение ${overflow}px`);
    console.log(`${label}: без горизонтального переполнения — ok`);
  }

  // prefers-reduced-motion выключает анимацию графика.
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${stack.url}/#agents` });
  await browser.waitFor(`document.querySelector('[data-chart="agent-balance"] [role="img"] svg') !== null`, Boolean, 120, 250);
  assert.equal(await browser.evaluate(`document.querySelector('[data-chart="agent-balance"] [role="img"]')?.getAttribute('data-chart-animation')`), 'off');
  await browser.send('Page.navigate', { url: `${stack.url}/#journal` });
  await browser.waitFor(`document.querySelector('[data-chart="verdict-balance"] [role="img"] svg') !== null`, Boolean, 120, 250);
  assert.equal(await browser.evaluate(`document.querySelector('[data-chart="verdict-balance"] [role="img"]')?.getAttribute('data-chart-animation')`), 'off');
  console.log('prefers-reduced-motion: анимация выключена — ok');

  assert.deepEqual(errors, [], `ошибки в консоли: ${errors.join(' | ')}`);
  console.log('Charts DOM smoke: три графика, aria, таблицы, 390 px, reduced motion, консоль — ok');
} finally {
  await browser.close();
  await stack.stop();
}
