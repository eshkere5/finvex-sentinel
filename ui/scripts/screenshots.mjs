import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchBrowser, startPreview } from './browser.mjs';

/** Снимки для README из собранного стенда: npm run build, затем npm run screenshots. */
const out = path.resolve('..', 'docs', 'screenshots');
mkdirSync(out, { recursive: true });

const wait = ms => new Promise(r => setTimeout(r, ms));
const server = await startPreview();
const b = await launchBrowser('about:blank', { width: 1440, height: 900 });
const q = JSON.stringify;
const open = async hash => { await b.evaluate(`location.hash = ${q(hash)}`); await wait(400); await b.waitFor(`!document.body.innerText.includes('Загрузка')`); await wait(1500); };
const click = async selector => { await b.waitFor(`!!document.querySelector(${q(selector)})`); await b.evaluate(`document.querySelector(${q(selector)}).click()`); await wait(900); };
const shot = async name => {
  await b.evaluate('document.activeElement?.blur()');
  await wait(300);
  writeFileSync(path.join(out, `${name}.png`), Buffer.from((await b.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log(name);
};

try {
  await b.send('Page.navigate', { url: `${server.url}/` });
  await b.waitFor(`!!document.querySelector('.stand-guide')`);

  await open('approvals');
  await shot('approvals-guide');

  await click('.stand-guide [aria-label="Закрыть пояснение"]');
  await b.evaluate(`document.querySelector('.stand-guide-button').style.display = 'none'`);

  await open('terminal');
  await b.evaluate(`(() => { const e = document.querySelector('input[aria-label="Тикер"]'); e.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, 'BTCUSDT'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await b.evaluate(`document.querySelector('input[aria-label="Тикер"]').form?.requestSubmit()`);
  await b.press('Enter', 'Enter', 13);
  await b.waitFor(`document.querySelector('.fx-submit')?.innerText.includes('BTCUSDT')`);
  await wait(1800);
  await shot('terminal');

  await open('agents');
  await b.evaluate(`[...document.querySelectorAll('[data-agent-id]')].find(x => x.innerText.includes('Сова')).click()`);
  await b.waitFor(`!!document.querySelector('[data-block="admission"]')`);
  await b.evaluate(`document.querySelector('[data-block="admission"]').scrollIntoView({ block: 'center' })`);
  await wait(900);
  await shot('agents');

  for (const name of ['mandates', 'journal', 'balance', 'flow', 'modules', 'rules']) {
    await open(name);
    await shot(name);
  }
} finally {
  await b.close();
  server.stop();
}
process.exit(0);
