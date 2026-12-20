import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stack = await startDemoStack();
const browser = await launchBrowser('about:blank', { width: 1440, height: 900 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let attempts = 0;
const streams = [];
const offNet = browser.on('Network.requestWillBeSent', ({ request }) => {
  if (new URL(request.url).pathname === '/api/stream') streams.push(Date.now());
});
const offFetch = browser.on('Fetch.requestPaused', async ({ requestId, request }) => {
  if (new URL(request.url).pathname !== '/api/stream') {
    await browser.send('Fetch.continueRequest', { requestId }).catch(() => {});
    return;
  }
  attempts += 1;
  if (attempts === 1) {
    // Break the first connection once; the next one must be the only recovery.
    await browser.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
  } else {
    await browser.send('Fetch.continueRequest', { requestId }).catch(() => {});
  }
});

try {
  await browser.send('Network.enable');
  await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*api/stream*', requestStage: 'Request' }] });
  await browser.send('Page.navigate', { url: `${stack.url}/#terminal` });
  await browser.waitFor(`document.querySelector('[role=img][aria-label^="График"]') !== null`, Boolean);
  await browser.waitFor(`document.body.innerText.includes('Поток') && document.body.innerText.includes('подключён')`, Boolean, 80, 250);
  await sleep(700);
  assert.equal(attempts, 2, `expected one initial + one recovery attempt, got ${attempts}`);
  assert.equal(streams.length, 2, `expected two stream requests, got ${streams.length}`);
  const afterRecovery = streams.length;
  await sleep(3500);
  assert.equal(streams.length, afterRecovery, 'reconnect must not start a retry avalanche');
  assert.equal(attempts, 2, 'no further SSE attempts after recovery');
  console.log(`Realtime reconnect smoke: first stream aborted, one recovery, ${attempts} attempts / ${streams.length} requests, 0 extra retries — ok`);
} finally {
  offNet();
  offFetch();
  await browser.send('Fetch.disable').catch(() => {});
  await browser.close();
  await stack.stop();
}
