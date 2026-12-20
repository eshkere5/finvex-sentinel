import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stack = await startDemoStack();
let browser = null;
let offFetch = null;

try {
  browser = await launchBrowser('about:blank');
  let interceptedMutations = 0;
  let heldRequest = null;
  let heldResolve = null;
  const errorBody = Buffer.from(JSON.stringify({
    error: { code: 'rules_state_test', message: 'Тестовый сбой источника правил' },
  })).toString('base64');

  const waitForMutation = () => new Promise(resolve => {
    if (heldRequest) resolve();
    else heldResolve = resolve;
  });

  const failMutation = async () => {
    assert.ok(heldRequest, 'PUT must be held');
    await browser.send('Fetch.fulfillRequest', {
      requestId: heldRequest,
      responseCode: 500,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
      body: errorBody,
    });
    heldRequest = null;
  };

  offFetch = browser.on('Fetch.requestPaused', async ({ requestId, request }) => {
    if (new URL(request.url).pathname !== '/api/rules' || request.method === 'GET') {
      await browser.send('Fetch.continueRequest', { requestId }).catch(() => {});
      return;
    }
    interceptedMutations += 1;
    heldRequest = requestId;
    heldResolve?.();
    heldResolve = null;
  });

  await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*api/rules*', requestStage: 'Request' }] });
  await browser.send('Page.navigate', { url: `${stack.url}/#rules` });

  const rowCount = await browser.waitFor(
    `(() => {
      const rows = [...document.querySelectorAll('tbody tr[data-rule-id]')];
      return rows.length >= 2 && rows.some(r => r.getAttribute('aria-selected') === 'true') ? rows.length : 0;
    })()`,
    value => value >= 2,
  );
  assert.equal(await browser.evaluate(`[...document.querySelectorAll('tbody tr[data-rule-id]')].filter(r => r.tabIndex === 0).length`), 1);

  const headers = await browser.evaluate(`document.querySelector('thead')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
  assert.match(headers, /Статус/);
  assert.match(headers, /Область/);
  assert.doesNotMatch(headers, /Изменено/);
  const rulesText = await browser.evaluate(`document.body.innerText`);
  assert.doesNotMatch(rulesText, /\/api\//, 'technical API captions must stay out of the page copy');
  assert.doesNotMatch(rulesText, /\[object Object\]/, 'rule values must never render as [object Object]');

  const firstId = await browser.evaluate(`document.querySelector('tbody tr[data-rule-id]')?.getAttribute('data-rule-id') ?? null`);
  const secondId = await browser.evaluate(`document.querySelectorAll('tbody tr[data-rule-id]')[1]?.getAttribute('data-rule-id') ?? null`);
  await browser.evaluate(`document.querySelector('tbody tr[data-rule-id]').focus()`);
  await browser.press('ArrowDown', 'ArrowDown', 40);
  assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-rule-id]')?.getAttribute('data-rule-id') ?? null`), secondId);
  assert.equal(await browser.evaluate(`document.querySelector('tbody tr[aria-selected="true"]')?.getAttribute('data-rule-id') ?? null`), secondId);
  await browser.press('End', 'End', 35);
  assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-rule-id]')?.getAttribute('data-rule-id') ?? null`), await browser.evaluate(`document.querySelectorAll('tbody tr[data-rule-id]')[${rowCount - 1}]?.getAttribute('data-rule-id') ?? null`));
  await browser.press('Home', 'Home', 36);
  assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-rule-id]')?.getAttribute('data-rule-id') ?? null`), firstId);
  assert.equal(await browser.evaluate(`document.querySelector('[data-rule-delete]') ?? null`), null);

  // List save: change, confirm intent, cancel without PUT.
  await browser.evaluate(`document.querySelector('tbody tr[data-rule-id="allowed_symbols"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-rule-input="list"]') !== null`, value => Boolean(value));
  await browser.evaluate(`(() => {
    const input = document.querySelector('[data-rule-input="list"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(input, 'SBER, GAZP');
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await browser.waitFor(`document.querySelector('[data-rule-dirty]')?.innerText.includes('несохранённые') ?? false`, value => Boolean(value));
  await browser.evaluate(`document.querySelector('[data-rule-save]')?.click()`);
  const listDialog = await browser.waitFor(
    `document.querySelector('[data-rule-confirm]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(listDialog, /Значения:/);
  assert.match(listDialog, /SBER/);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-rule-confirm-action') ?? null`), 'cancel');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-rule-confirm]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.hasAttribute('data-rule-save') ?? false`), true);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-rule-dirty]')`), true);
  await browser.evaluate(`document.querySelector('[data-rule-reset]')?.click()`);
  assert.equal(await browser.evaluate(`document.querySelector('[data-rule-dirty]') ?? null`), null);

  // Threshold range: 20 -> 30, confirm intent, cancel.
  await browser.evaluate(`document.querySelector('tbody tr[data-rule-id="require_rationale"]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-rule-range]') !== null`, value => Boolean(value));
  assert.equal(await browser.evaluate(`document.querySelector('[data-rule-range]')?.getAttribute('min')`), '0');
  assert.equal(await browser.evaluate(`document.querySelector('[data-rule-range]')?.getAttribute('max')`), '50');
  await browser.evaluate(`(() => {
    const range = document.querySelector('[data-rule-range]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(range, '30');
    range?.dispatchEvent(new Event('input', { bubbles: true }));
    range?.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await browser.waitFor(`document.querySelector('[data-rule-input="number"]')?.value === '30'`, value => Boolean(value));
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-rule-dirty]')`), true);
  await browser.evaluate(`document.querySelector('[data-rule-save]')?.click()`);
  const rangeDialog = await browser.waitFor(
    `document.querySelector('[data-rule-confirm]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(rangeDialog, /Порог: 20 .* 30/);
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-rule-confirm]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.hasAttribute('data-rule-save') ?? false`), true);

  // Confirm threshold once, hold PUT, observe busy, then 500 and error focus.
  await browser.evaluate(`document.querySelector('[data-rule-save]')?.click()`);
  await browser.waitFor(`document.querySelector('[data-rule-confirm]') !== null`, value => Boolean(value));
  await browser.evaluate(`document.querySelector('[data-rule-confirm-action="save"]')?.click()`);
  await waitForMutation();
  assert.equal(await browser.evaluate(`document.querySelector('[data-rule-confirm-action="save"]')?.disabled ?? false`), true);
  assert.equal(await browser.evaluate(`document.querySelector('[data-rule-confirm-action="save"]')?.innerText.trim() ?? null`), 'Сохраняю…');
  await failMutation();
  const errorText = await browser.waitFor(
    `document.querySelector('[data-rule-msg][role="alert"]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(errorText, /Тестовый сбой источника правил/);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('role') ?? null`), 'alert');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-rule-confirm]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.hasAttribute('data-rule-save') ?? false`), true);

  assert.equal(interceptedMutations, 1, 'one PUT must be intercepted');
  await browser.send('Fetch.disable').catch(() => {});
  offFetch();
  offFetch = null;

  console.log(`Rules DOM smoke: ${rowCount} rows, roving focus, list/range/dirty, busy+500 focus, ${interceptedMutations} intercepted / 0 forwarded — ok`);
} finally {
  offFetch?.();
  await browser?.close();
  await stack.stop();
}
