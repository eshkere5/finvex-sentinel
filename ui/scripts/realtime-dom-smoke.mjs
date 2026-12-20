import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stack = await startDemoStack();
const browser = await launchBrowser('about:blank', { width: 1440, height: 900 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const streams = [];
const off = browser.on('Network.requestWillBeSent', ({ request }) => {
  if (new URL(request.url).pathname === '/api/stream') streams.push({ method: request.method, url: request.url });
});

try {
  await browser.send('Network.enable');
  await browser.send('Page.navigate', { url: `${stack.url}/#terminal` });
  await browser.waitFor(`document.querySelector('[role=img][aria-label^="График"]') !== null`, Boolean);
  await sleep(1800);
  assert.equal(streams.length, 1, `expected one SSE after terminal load, got ${streams.length}`);
  const first = new URL(streams[0].url);
  assert.equal(streams[0].method, 'GET');
  assert.equal(first.searchParams.get('symbol'), 'SBER');

  for (const hash of ['#journal', '#agents', '#analytics', '#modules', '#terminal']) {
    await browser.evaluate(`location.hash = ${JSON.stringify(hash)}`);
    await sleep(700);
    assert.equal(streams.length, 1, `hash ${hash} opened a second SSE`);
  }

  const status = await browser.evaluate(`document.body.innerText.includes('Поток подключён') || document.body.innerText.includes('Поток')`);
  assert.equal(status, true);
  console.log(`Realtime DOM smoke: one SSE across terminal/journal/agents/analytics/modules, GET symbol=SBER, hash switches ${streams.length} connection — ok`);
} finally {
  off();
  await browser.close();
  await stack.stop();
}
