import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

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
const structure = (symbols, maxQuantity, maxOrders, extra = {}) => ({
  symbols, sides: ['buy'], allowed_actions: ['place_order'], max_quantity: maxQuantity,
  max_notional: null, max_orders_per_day: maxOrders, valid_from: '2026-01-01T00:00:00+03:00',
  valid_until: '2027-12-31T23:59:00+03:00', agents: [], require_approval: false, windows: [], conditions: [],
  ...extra,
});
const browser = await launchBrowser('about:blank', { width: 1440, height: 900 });

try {
  const seed = await api('/api/mandates', 'POST', { owner: 'оператор', text: 'Основной мандат demo',
    directive: 'Покупай только SBER и предпочитай откаты.', structure: structure(['SBER'], 5, 2, {
      windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '10:00', to: '18:00' }],
      conditions: [{ kind: 'price', op: 'between', value: 100, value2: 1000 }, { kind: 'rsi14', op: 'lte', value: 100 }],
    }) });
  await api('/api/mandates', 'PATCH', { id: seed.item.id, action: 'activate', actor: 'оператор' });
  await api('/api/mandates', 'POST', { owner: 'оператор', text: 'Черновик для проверки',
    directive: 'Не более одной идеи в день.', structure: structure(['GAZP'], 2, 1) });
  const verdicts = await api('/api/verdicts?limit=50');
  const verdict = verdicts.items.find(v => v.data_snapshot_id);
  assert.ok(verdict, 'demo must contain a verdict with evidence');

  await browser.send('Page.navigate', { url: `${stack.url}/#mandates` });
  await browser.waitFor(`document.body.innerText.includes('Основной мандат demo')`, Boolean, 100, 150);
  await sleep(500);
  const text = await browser.evaluate(`document.body.innerText`);
  assert.match(text, /Черновик/);
  assert.match(text, /Активен/);
  assert.match(text, /Структура заполняется вручную|не разбирается/);
  assert.match(text, /Просмотр структуры/);
  assert.match(text, /Не проверяется платформой/);
  assert.match(text, /Покупай только SBER и предпочитай откаты/);
  assert.match(text, /Окна времени/);
  assert.match(text, /Пн–Пт 10:00–18:00/);
  assert.match(text, /Условия входа/);
  assert.match(text, /для любой стороны: Цена между 100–1000/);
  assert.match(text, /3 действия\/день/);
  assert.doesNotMatch(text, /require_approval|runtime|advisory/);
  assert.equal(await browser.evaluate(`document.querySelectorAll('[data-mandate-id]').length >= 2`), true);
  await browser.evaluate(`[...document.querySelectorAll('summary')].find(s => s.innerText.includes('Хэши и версия'))?.click()`);
  await browser.waitFor(`[...document.querySelectorAll('section[aria-labelledby="mandate-detail-h"] details p')].some(p => /structure_hash [0-9a-f]{64}/.test(p.innerText))`, Boolean, 100, 150);
  const today = await browser.evaluate(`(() => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); })()`);
  assert.equal(await browser.evaluate(`document.querySelectorAll('#mandate-form input[type="datetime-local"]')[0]?.value.startsWith(${JSON.stringify(today)})`), true);

  // «Как это работает» сворачивается и помнит состояние после перезагрузки.
  assert.equal(await browser.evaluate(`document.querySelector('[data-how-it-works]')?.open`), true);
  await browser.evaluate(`document.querySelector('[data-how-it-works] summary')?.click()`);
  await sleep(150);
  assert.equal(await browser.evaluate(`document.querySelector('[data-how-it-works]')?.open`), false);
  await browser.send('Page.reload', { ignoreCache: true });
  await browser.waitFor(`document.querySelector('[data-how-it-works]') !== null`, Boolean, 100, 150);
  assert.equal(await browser.evaluate(`document.querySelector('[data-how-it-works]')?.open`), false);
  await browser.evaluate(`document.querySelector('[data-how-it-works] summary')?.click()`);

  // Create through the form, including a directive.
  await browser.evaluate(`(() => {
    const areas = document.querySelectorAll('#mandate-form textarea');
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(areas[0], 'DOM smoke draft');
    areas[0].dispatchEvent(new Event('input', { bubbles: true }));
    set.call(areas[1], 'Держи риск минимальным; не расширяй лимиты.');
    areas[1].dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await browser.evaluate(`document.querySelector('#mandate-form button[type=submit]')?.click()`);
  await browser.waitFor(`document.body.innerText.includes('Черновик создан')`, Boolean, 100, 150);
  await browser.waitFor(`[...document.querySelectorAll('[data-mandate-id]')].some(b => b.innerText.includes('DOM smoke draft'))`, Boolean, 100, 150);

  await browser.evaluate(`[...document.querySelectorAll('[data-mandate-id]')].find(b => b.innerText.includes('DOM smoke draft'))?.click()`);
  await browser.waitFor(`document.body.innerText.includes('Держи риск минимальным')`, Boolean, 100, 150);
  await browser.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Активировать')?.click()`);
  await browser.waitFor(`document.querySelector('[data-lab-confirm="mandate-activate"]') !== null`, Boolean);
  assert.match(await browser.evaluate(`document.querySelector('[data-lab-confirm="mandate-activate"]')?.innerText ?? ''`), /Демо-режим/);
  await browser.evaluate(`document.querySelector('[data-lab-confirm="mandate-activate"] [data-lab-confirm-action="confirm"]')?.click()`);
  await browser.waitFor(`document.body.innerText.includes('Мандат активирован')`, Boolean, 100, 150);
  await browser.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Отозвать')?.click()`);
  await browser.waitFor(`document.querySelector('[data-lab-confirm="mandate-revoke"]') !== null`, Boolean);
  await browser.evaluate(`document.querySelector('[data-lab-confirm="mandate-revoke"] [data-lab-confirm-action="confirm"]')?.click()`);
  await browser.waitFor(`document.body.innerText.includes('Мандат отозван')`, Boolean, 100, 150);

  // Mandate is visible in the agent card.
  await browser.send('Page.navigate', { url: `${stack.url}/#agents` });
  await browser.waitFor(`document.querySelector('[data-agent-id]') !== null`, Boolean, 100, 150);
  await browser.evaluate(`document.querySelector('[data-agent-id]')?.click()`);
  await browser.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('Подробная карточка'))?.click()`);
  await browser.waitFor(`document.body.innerText.includes('Основной мандат demo')`, Boolean, 100, 150);
  assert.match(await browser.evaluate(`document.body.innerText`), /Мандаты/);

  // Changing an active directive creates a new version and resets approval.
  await browser.send('Page.navigate', { url: `${stack.url}/#mandates` });
  await browser.waitFor(`document.body.innerText.includes('Основной мандат demo')`, Boolean, 100, 150);
  await browser.evaluate(`[...document.querySelectorAll('[data-mandate-id]')].find(b => b.innerText.includes('Основной мандат demo'))?.click()`);
  await browser.waitFor(`document.querySelector('[data-directive-edit]') !== null`, Boolean, 100, 150);
  await browser.evaluate(`document.querySelector('[data-directive-edit]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-directive-editor]') !== null`, Boolean);
  await browser.evaluate(`(() => {
    const el = document.querySelector('[data-directive-editor]');
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(el, 'Покупай только SBER при откате; риск минимальный.');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await browser.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('Сохранить директиву'))?.click()`);
  await browser.waitFor(`document.querySelector('[data-lab-confirm="mandate-update-directive"]') !== null`, Boolean);
  assert.match(await browser.evaluate(`document.querySelector('[data-lab-confirm="mandate-update-directive"]')?.innerText ?? ''`), /согласование сбрасывается/);
  await browser.evaluate(`document.querySelector('[data-lab-confirm="mandate-update-directive"] [data-lab-confirm-action="confirm"]')?.click()`);
  await browser.waitFor(`document.body.innerText.includes('Директива обновлена')`, Boolean, 100, 150);
  assert.match(await browser.evaluate(`document.body.innerText`), /Черновик/);

  // Inspector replay on a verdict that actually has evidence.
  await browser.send('Page.navigate', { url: `${stack.url}/#journal` });
  await browser.waitFor(`document.querySelector('[data-verdict-id]') !== null`, Boolean, 100, 150);
  await browser.evaluate(`document.querySelector('[data-verdict-id="${verdict.id}"]')?.focus()`);
  await browser.press('Enter', 'Enter', 13);
  await browser.waitFor(`document.querySelector('[role=dialog]')?.getAttribute('aria-label') === 'Вердикт'`, Boolean, 100, 150);
  await browser.waitFor(`[...document.querySelectorAll('button')].some(b => b.innerText.includes('Пересчитать по снимку'))`, Boolean);
  await browser.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('Пересчитать по снимку'))?.click()`);
  await browser.waitFor(`document.body.innerText.includes('совпадает') || document.body.innerText.includes('не совпадает') || document.body.innerText.includes('Статус:')`, Boolean, 100, 150);
  assert.match(await browser.evaluate(`document.body.innerText`), /policy_hash|data_snapshot_id|совпадает/);

  console.log('Mandates DOM smoke: statuses, manual form/preview, activate/revoke confirm, agent card mandate, inspector replay — ok');
} finally {
  await browser.close();
  await stack.stop();
}
