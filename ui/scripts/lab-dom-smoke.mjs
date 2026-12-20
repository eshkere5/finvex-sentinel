import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stateFixture = {
  demo: true,
  chat: true,
  chat_note: '',
  llm: { provider: 'fixture', base_url: 'https://example.test/v1', model: 'fixture-model', has_key: true, key_hint: ':test', source: 'file', needs_key: true },
  execution: { enabled: false },
};
const agentsFixture = { items: [{ id: 'ag1', name: 'fixture-agent', kind: 'llm', revoked: false, mode: 'shadow' }] };
const chatFixture = {
  answer: 'Проверил факты: SBER подтверждён, расхождений нет.',
  images: [],
  via: 'analyst',
  note: '',
  tools: [{ name: 'finvex_verify', ok: true, detail: 'ok · подтверждено 1, расхождений 0' }],
};
const errorPayload = { error: { code: 'lab_action_test', message: 'Тестовый сбой аналитика' } };

const stack = await startDemoStack();
let browser = null;
let offFetch = null;

try {
  browser = await launchBrowser('about:blank');
  let nonGet = 0;
  let forwarded = 0;
  let heldRequest = null;
  let heldPath = null;
  let heldResolve = null;
  const actionPaths = [];
  const waitForMutation = () => new Promise(resolve => {
    if (heldRequest) resolve();
    else heldResolve = resolve;
  });
  const fulfillHeld = async (payload, responseCode = 200) => {
    const requestId = heldRequest;
    heldRequest = null;
    await browser.send('Fetch.fulfillRequest', {
      requestId,
      responseCode,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
      body: Buffer.from(JSON.stringify(payload)).toString('base64'),
    });
  };
  const jsonFixture = async (requestId, payload) => {
    await browser.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
      body: Buffer.from(JSON.stringify(payload)).toString('base64'),
    }).catch(() => {});
  };
  offFetch = browser.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/api/state') return jsonFixture(requestId, stateFixture);
    if (pathname === '/api/agents') return jsonFixture(requestId, agentsFixture);
    if (pathname === '/api/chat' && request.method === 'POST') {
      nonGet += 1;
      actionPaths.push(pathname);
      heldRequest = requestId;
      heldPath = pathname;
      heldResolve?.();
      heldResolve = null;
      return;
    }
    if (request.method !== 'GET') {
      forwarded += 1;
      await browser.send('Fetch.continueRequest', { requestId }).catch(() => {});
      return;
    }
    await browser.send('Fetch.continueRequest', { requestId }).catch(() => {});
  });
  await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*api/*', requestStage: 'Request' }] });
  await browser.send('Page.navigate', { url: `${stack.url}/#lab` });
  await browser.waitFor(`document.querySelector('[data-analyst-prompt="facts"]') !== null`, Boolean);
  await browser.waitFor(`document.body.innerText.includes('Подключён к системе')`, Boolean, 100, 150);

  const pageText = await browser.evaluate(`document.body.innerText`);
  assert.match(pageText, /Аналитик Finvex/);
  assert.match(pageText, /Подключён к системе/);
  assert.doesNotMatch(pageText, /Симулятор прогона/);
  assert.doesNotMatch(pageText, /Проверка фактов \(Fact-Check\)/);
  assert.equal(await browser.evaluate(`document.querySelectorAll('[role=tablist]').length`), 0);
  assert.equal(await browser.evaluate(`document.querySelectorAll('[data-analyst-prompt]').length`), 3);
  assert.equal(await browser.evaluate(`document.querySelector('pre') === null`), true, 'raw JSON must not be shown');

  await browser.evaluate(`document.querySelector('[data-analyst-prompt="facts"]')?.click()`);
  assert.match(await browser.evaluate(`document.querySelector('textarea')?.value ?? ''`), /SBER/);

  await browser.evaluate(`document.querySelector('textarea')?.focus()`);
  await browser.press('Enter', 'Enter', 13);
  const dialog = await browser.waitFor(
    `document.querySelector('[data-lab-confirm="chat"]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(dialog, /Отправить вопрос аналитику/);
  assert.match(dialog, /LLM-запрос к модели fixture-model/);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-lab-confirm-action') ?? null`), 'cancel');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-lab-confirm="chat"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.tagName ?? null`), 'TEXTAREA');

  await browser.press('Enter', 'Enter', 13);
  await browser.waitFor(`document.querySelector('[data-lab-confirm="chat"]') !== null`, Boolean);
  await browser.evaluate(`document.querySelector('[data-lab-confirm="chat"] [data-lab-confirm-action="confirm"]')?.click()`);
  await waitForMutation();
  assert.equal(heldPath, '/api/chat');
  assert.equal(await browser.evaluate(`document.querySelector('[data-lab-confirm="chat"] [data-lab-confirm-action="confirm"]')?.disabled ?? false`), true);
  assert.equal(await browser.evaluate(`document.querySelector('[data-lab-confirm="chat"] [data-lab-confirm-action="confirm"]')?.innerText.trim() ?? null`), 'Выполняю…');
  await fulfillHeld(chatFixture);
  await browser.waitFor(`document.querySelector('[data-chat-tool="finvex_verify"]') !== null`, Boolean);
  const answerText = await browser.evaluate(`document.body.innerText`);
  assert.match(answerText, /SBER подтверждён/);
  assert.match(answerText, /Проверка фактов/);
  assert.match(answerText, /Последний запрос/);

  await browser.evaluate(`(() => {
    const el = document.querySelector('textarea');
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(el, 'Проверь ещё раз');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();
  })()`);
  await browser.press('Enter', 'Enter', 13);
  await browser.waitFor(`document.querySelector('[data-lab-confirm="chat"]') !== null`, Boolean);
  await browser.evaluate(`document.querySelector('[data-lab-confirm="chat"] [data-lab-confirm-action="confirm"]')?.click()`);
  await waitForMutation();
  await fulfillHeld(errorPayload, 500);
  await browser.waitFor(`document.querySelector('[data-lab-error]') !== null`, Boolean);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('role') ?? null`), 'alert');
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-lab-confirm="chat"]')`), false);

  assert.deepEqual(actionPaths, ['/api/chat', '/api/chat']);
  assert.equal(nonGet, 2, 'only confirmed chat requests may leave the page');
  assert.equal(forwarded, 0, 'no non-GET may reach the backend');
  await browser.send('Fetch.disable').catch(() => {});
  offFetch();
  offFetch = null;

  console.log(`Analyst DOM smoke: chat-only layout, 3 prompts, confirm/cancel, tool chips, 500 focus, ${nonGet} intercepted / ${forwarded} forwarded — ok`);
} finally {
  offFetch?.();
  await browser?.close();
  await stack.stop();
}
