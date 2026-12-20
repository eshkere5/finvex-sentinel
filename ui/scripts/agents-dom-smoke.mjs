import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stack = await startDemoStack();
let browser = null;
let offFetch = null;

try {
  const agentsRes = await fetch(`${stack.backendUrl}/api/agents`, { headers: { 'X-Token': stack.token } });
  assert.equal(agentsRes.status, 200);
  const agentsData = await agentsRes.json();
  assert.ok(Array.isArray(agentsData.items) && agentsData.items.length >= 1, 'demo must expose agents');

  const target = agentsData.items.find(a => a.mode === 'shadow' && !a.revoked);
  assert.ok(target, 'demo must expose a shadow agent for safe action checks');
  let fixture = agentsData;

  browser = await launchBrowser('about:blank');
  let interceptedMutations = 0;
  let forwardedMutations = 0;
  let heldRequest = null;
  let mutationResolve = null;
  const errorBody = Buffer.from(JSON.stringify({
    error: { code: 'agents_state_test', message: 'Тестовый сбой источника агентов' },
  })).toString('base64');

  const waitForMutation = () => new Promise(resolve => {
    if (heldRequest) resolve();
    else mutationResolve = resolve;
  });

  const failMutation = async () => {
    assert.ok(heldRequest, 'mutation request must be held');
    await browser.send('Fetch.fulfillRequest', {
      requestId: heldRequest,
      responseCode: 500,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
      body: errorBody,
    });
    heldRequest = null;
  };

  offFetch = browser.on('Fetch.requestPaused', async ({ requestId, request }) => {
    if (new URL(request.url).pathname !== '/api/agents') {
      await browser.send('Fetch.continueRequest', { requestId }).catch(() => {});
      return;
    }
    if (request.method === 'GET') {
      await browser.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify(fixture)).toString('base64'),
      }).catch(() => {});
      return;
    }
    interceptedMutations += 1;
    heldRequest = requestId;
    mutationResolve?.();
    mutationResolve = null;
  });

  await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*api/agents*', requestStage: 'Request' }] });
  await browser.send('Page.navigate', { url: `${stack.url}/#agents` });

  const rowCount = await browser.waitFor(
    `(() => {
      const rows = [...document.querySelectorAll('tbody tr[data-agent-id]')];
      return rows.length >= 1 && rows.some(r => r.getAttribute('aria-selected') === 'true') ? rows.length : 0;
    })()`,
    value => value >= 1,
  );
  assert.equal(await browser.evaluate(`[...document.querySelectorAll('tbody tr[data-agent-id]')].filter(r => r.tabIndex === 0).length`), 1);

  const firstId = await browser.evaluate(`document.querySelector('tbody tr[data-agent-id]')?.getAttribute('data-agent-id') ?? null`);
  const secondId = await browser.evaluate(`document.querySelectorAll('tbody tr[data-agent-id]')[1]?.getAttribute('data-agent-id') ?? null`);
  if (rowCount > 1) {
    await browser.evaluate(`document.querySelector('tbody tr[data-agent-id]').focus()`);
    await browser.press('ArrowDown', 'ArrowDown', 40);
    assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-agent-id]')?.getAttribute('data-agent-id') ?? null`), secondId);
    assert.equal(await browser.evaluate(`document.querySelector('tbody tr[aria-selected="true"]')?.getAttribute('data-agent-id') ?? null`), secondId);
    await browser.press('Home', 'Home', 36);
    assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-agent-id]')?.getAttribute('data-agent-id') ?? null`), firstId);
  }

  await browser.evaluate(`document.querySelector('tbody tr[data-agent-id="${target.id}"]')?.click()`);
  await new Promise(r => setTimeout(r, 300));

  await browser.evaluate(`(() => {
    const button = document.querySelector('[data-mode-target="enforce"]');
    button.focus();
    button.click();
  })()`);
  const modeDialog = await browser.waitFor(
    `document.querySelector('[data-confirm="pending"]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(modeDialog, /Передача брокеру/);
  assert.match(modeDialog, /Режим: Проверка .*Передача брокеру/);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-confirm-action') ?? null`), 'cancel');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-confirm="pending"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-mode-target') ?? null`), 'enforce');

  await browser.evaluate(`(() => {
    const button = document.querySelector('[data-action="stop"]');
    button.focus();
    button.click();
  })()`);
  const stopDialog = await browser.waitFor(
    `document.querySelector('[data-confirm="pending"]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(stopDialog, /Экстренная остановка/);
  assert.match(stopDialog, /Доступ: активен .* отозван/);
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-confirm="pending"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-action') ?? null`), 'stop');

  // Pause: confirm, observe busy, return 500, check error focus, then cancel back to trigger.
  await browser.evaluate(`(() => {
    const button = document.querySelector('[data-action="pause"]');
    button.focus();
    button.click();
  })()`);
  await browser.waitFor(`document.querySelector('[data-confirm="pending"]')?.innerText.includes('паузу') ?? false`, value => Boolean(value));
  await browser.evaluate(`document.querySelector('[data-confirm-action="confirm"]')?.click()`);
  await waitForMutation();
  assert.equal(await browser.evaluate(`document.querySelector('[data-confirm-action="confirm"]')?.disabled ?? false`), true);
  assert.equal(await browser.evaluate(`document.querySelector('[data-confirm-action="confirm"]')?.innerText.trim() ?? null`), 'Выполняю…');
  await failMutation();
  const pauseError = await browser.waitFor(
    `document.querySelector('[role=alert]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(pauseError, /Не удалось применить/);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('role') ?? null`), 'alert');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-confirm="pending"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-action') ?? null`), 'pause');

  // Resume: serve a revoked fixture, confirm, observe busy/500/error focus, then cancel.
  fixture = {
    ...agentsData,
    items: agentsData.items.map(a => a.id === target.id ? { ...a, revoked: true, mode: 'shadow' } : a),
  };
  await browser.send('Page.reload', { ignoreCache: true });
  await browser.waitFor(`document.querySelector('[data-action="resume"]') !== null`, value => Boolean(value));
  await browser.evaluate(`document.querySelector('tbody tr[data-agent-id="${target.id}"]')?.click()`);
  await new Promise(r => setTimeout(r, 300));
  await browser.evaluate(`(() => {
    const button = document.querySelector('[data-action="resume"]');
    button.focus();
    button.click();
  })()`);
  const resumeDialog = await browser.waitFor(
    `document.querySelector('[data-confirm="pending"]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(resumeDialog, /Возобновить/);
  assert.match(resumeDialog, /Доступ: отозван .* активен/);
  await browser.evaluate(`document.querySelector('[data-confirm-action="confirm"]')?.click()`);
  await waitForMutation();
  assert.equal(await browser.evaluate(`document.querySelector('[data-confirm-action="confirm"]')?.disabled ?? false`), true);
  assert.equal(await browser.evaluate(`document.querySelector('[data-confirm-action="confirm"]')?.innerText.trim() ?? null`), 'Выполняю…');
  await failMutation();
  const resumeError = await browser.waitFor(
    `document.querySelector('[role=alert]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`,
    value => Boolean(value),
  );
  assert.match(resumeError, /Не удалось применить/);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('role') ?? null`), 'alert');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[data-confirm="pending"]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('data-action') ?? null`), 'resume');

  assert.equal(interceptedMutations, 2, 'pause and resume confirmations must be intercepted');
  assert.equal(forwardedMutations, 0, 'no mutation may reach the demo backend');
  await browser.send('Fetch.disable').catch(() => {});
  offFetch();
  offFetch = null;

  console.log(`Agents DOM smoke: ${rowCount} rows, roving focus, pause/resume busy+500+focus, mode/stop cancel, ${interceptedMutations} intercepted / ${forwardedMutations} forwarded — ok`);
} finally {
  offFetch?.();
  await browser?.close();
  await stack.stop();
}
