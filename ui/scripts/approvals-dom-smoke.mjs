import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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
const proposeAs = async key => {
  const r = await fetch(`${stack.backendUrl}/gateway/v1/propose`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol: 'SBER', side: 'buy', quantity: 4, rationale: 'Вход по тренду, риск ограничен стопом', confidence: 0.6 }),
  });
  const data = await r.json();
  assert.ok(r.ok, `propose: ${r.status} ${JSON.stringify(data)}`);
  return data;
};
const structure = {
  symbols: ['SBER'], sides: ['buy'], allowed_actions: ['place_order'], max_quantity: 10, max_notional: null,
  max_orders_per_day: 5, valid_from: '2026-01-01T00:00:00+03:00', valid_until: '2027-12-31T23:59:00+03:00',
  agents: [], require_approval: true, windows: [], conditions: [],
};
const dirs = {
  1440: path.resolve('screenshots', 'phase6-approvals-1440'),
  390: path.resolve('screenshots', 'phase6-approvals-390'),
};
mkdirSync(dirs[1440], { recursive: true });
mkdirSync(dirs[390], { recursive: true });

const browser = await launchBrowser('about:blank', { width: 1440, height: 900 });

async function openApprovals() {
  await browser.send('Page.navigate', { url: `${stack.url}/#approvals` });
  await browser.waitFor(`document.querySelector('[data-approvals]') !== null`, Boolean, 240, 150);
}

async function fullShot(width, name) {
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(600);
  const metrics = await browser.send('Page.getLayoutMetrics');
  const height = Math.min(6000, Math.ceil((metrics.cssContentSize || metrics.contentSize).height));
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(600);
  const shot = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(dirs[width], name);
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  console.log(`saved ${file} (${width}x${height})`);
}

try {
  const mandate = await api('/api/mandates', 'POST', {
    owner: 'оператор', text: 'Покупки SBER с подтверждением оператора', structure,
  });
  await api('/api/mandates', 'PATCH', { id: mandate.item.id, action: 'activate', actor: 'оператор' });

  // 1. Действие сверх автоматических границ: шлюз выдаёт задачу, а не заявку.
  const verdict = await api('/api/intent', 'POST', {
    symbol: 'SBER', side: 'buy', quantity: 5, rationale: 'Пробой уровня на объёме, стоп под минимумом недели', confidence: 0.7,
  });
  assert.equal(verdict.decision, 'needs_approval');
  assert.match(verdict.approval_id, /^apr_/);
  const created = await api(`/api/approvals/${verdict.approval_id}`);
  assert.equal(created.status, 'awaiting_approval');
  assert.equal(created.intent.symbol, 'SBER');
  assert.equal(created.steps.execution, 'blocked');

  await openApprovals();
  await browser.waitFor(`document.querySelectorAll('[data-approval-id]').length >= 1`, Boolean, 120, 150);
  await browser.waitFor(`document.body.innerText.includes('Ждёт решения')`, Boolean, 120, 150);
  let text = await browser.evaluate('document.body.innerText');
  assert.match(text, /Согласования/);
  assert.match(text, /Согласовать/);
  assert.match(text, /ждёт решения оператора/);
  assert.doesNotMatch(text, /require_approval|runtime|advisory/);

  // 2. Согласование через подтверждение; в демо заявка не отправляется.
  await browser.evaluate(`document.querySelector('[data-approval-id="${verdict.approval_id}"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-approval-action="approve"]') !== null`, Boolean, 100, 150);
  await browser.evaluate(`document.querySelector('[data-approval-action="approve"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-lab-confirm="approval-approve"]') !== null`, Boolean, 100, 150);
  assert.match(await browser.evaluate(`document.querySelector('[data-lab-confirm="approval-approve"]')?.innerText ?? ''`), /Демо-режим/);
  await browser.evaluate(`document.querySelector('[data-lab-confirm="approval-approve"] [data-lab-confirm-action="confirm"]')?.click()`);
  await browser.waitFor(`document.body.innerText.includes('заявка исполнена')`, Boolean, 120, 150);
  const executed = await api(`/api/approvals/${verdict.approval_id}`);
  assert.equal(executed.status, 'executed');
  assert.equal(executed.approved_by, 'оператор');
  assert.ok(executed.log.length >= 4, 'журнал должен содержать создание, согласование и исполнение');
  text = await browser.evaluate('document.body.innerText');
  assert.match(text, /Исполнено/);
  assert.match(text, /демо-исполнение/i);
  // Исполненная задача видна в списке после смены фильтра; журнал раскрыт для снимка.
  await browser.evaluate(`[...document.querySelectorAll('[aria-label="Фильтр согласований"] button')].find(b => b.innerText.startsWith('Все'))?.click()`);
  await browser.waitFor(`document.querySelector('[data-approval-id="${verdict.approval_id}"]') !== null`, Boolean, 100, 150);
  await browser.evaluate(`document.querySelector('[data-approval-id="${verdict.approval_id}"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-approval-detail]')?.innerText.includes('Исполнено')`, Boolean, 100, 150);
  await browser.evaluate(`(() => { const d = document.querySelectorAll('[data-approval-detail] details'); d[0]?.setAttribute('open', ''); d[1]?.setAttribute('open', ''); })()`);
  await sleep(400);
  await fullShot(1440, 'approvals-executed-1440.png');

  // 3. Отказ: причина обязательна и попадает в журнал.
  const reviewer = await api('/api/agents', 'POST', { name: 'approval-review-bot', kind: 'external', mode: 'shadow', context_profile: 'standard' });
  const second = await proposeAs(reviewer.key);
  assert.equal(second.decision, 'needs_approval');
  await openApprovals();
  await browser.waitFor(`document.querySelector('[data-approval-id="${second.approval_id}"]') !== null`, Boolean, 120, 150);
  await browser.evaluate(`document.querySelector('[data-approval-id="${second.approval_id}"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-approval-action="deny"]') !== null`, Boolean, 100, 150);
  await browser.evaluate(`document.querySelector('[data-approval-action="deny"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-lab-confirm="approval-deny"]') !== null`, Boolean);
  await browser.evaluate(`document.querySelector('[data-lab-confirm="approval-deny"] [data-lab-confirm-action="confirm"]')?.click()`);
  await browser.waitFor(`document.body.innerText.includes('Для отказа нужна причина')`, Boolean, 100, 150);
  await browser.evaluate(`(() => {
    const el = document.querySelector('[data-lab-confirm="approval-deny"] textarea');
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(el, 'Объём выше плана на день');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await browser.evaluate(`document.querySelector('[data-lab-confirm="approval-deny"] [data-lab-confirm-action="confirm"]')?.click()`);
  await browser.waitFor(`document.body.innerText.includes('Задача отклонена')`, Boolean, 120, 150);
  const denied = await api(`/api/approvals/${second.approval_id}`);
  assert.equal(denied.status, 'denied');
  assert.equal(denied.reason, 'Объём выше плана на день');

  // 4. Свежая задача для скриншотов 1440 и 390.
  const demoAgent = await api('/api/agents', 'POST', { name: 'approval-demo-bot', kind: 'external', mode: 'shadow', context_profile: 'standard' });
  const pending = await proposeAs(demoAgent.key);
  assert.equal(pending.decision, 'needs_approval');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await openApprovals();
  await browser.waitFor(`document.querySelector('[data-approval-id="${pending.approval_id}"]') !== null`, Boolean, 120, 150);
  await browser.evaluate(`document.querySelector('[data-approval-id="${pending.approval_id}"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-approval-action="approve"]') !== null`, Boolean, 100, 150);
  await browser.evaluate(`document.querySelectorAll('[data-approval-detail] details')[0]?.setAttribute('open', '')`);
  await sleep(400);
  await fullShot(1440, 'approvals-1440.png');
  await fullShot(390, 'approvals-390.png');

  console.log('Approvals DOM smoke: needs_approval verdict, queue, approve with confirm, demo execution, deny with reason, journal — ok');
} finally {
  await browser.close();
  await stack.stop();
}
