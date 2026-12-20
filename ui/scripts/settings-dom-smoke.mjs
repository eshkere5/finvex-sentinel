import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stack = await startDemoStack();
const browser = await launchBrowser(`${stack.url}/#settings`, { width: 1440, height: 900 });
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  await browser.waitFor(`document.body.innerText.includes('Провайдер LLM')`, Boolean);
  const settings = await browser.evaluate(`(() => {
    const first = document.querySelector('form input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(first, '');
    first?.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('form button[type=submit]')?.click();
    return true;
  })()`);
  assert.equal(settings, true);
  const validation = await browser.waitFor(`(() => {
    const alert = document.querySelector('[role=alert]');
    return alert ? { text: alert.innerText.trim(), focus: document.activeElement === alert } : null;
  })()`, value => Boolean(value));
  assert.match(validation.text, /Укажите адрес API/);
  assert.equal(validation.focus, true, 'settings validation error must receive focus');

  await browser.send('Page.navigate', { url: `${stack.url}/#journal` });
  await browser.waitFor(`document.querySelector('tbody tr[data-verdict-id]') !== null`, Boolean);
  await browser.evaluate(`document.querySelector('tbody tr[data-verdict-id]').focus()`);
  await browser.press('Enter', 'Enter', 13);
  await browser.waitFor(`document.querySelector('[role=dialog]') !== null`, Boolean);
  await sleep(250);
  const inspector = await browser.evaluate(`(() => {
    const dialog = document.querySelector('[role=dialog]');
    const hash = [...dialog.querySelectorAll('p')].find(p => p.innerText.includes('sha256'));
    const box = hash ? hash.getBoundingClientRect() : null;
    return {
      inside: dialog.contains(document.activeElement),
      hash: hash?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
      hashWraps: hash ? hash.scrollWidth <= hash.clientWidth + 1 : null,
      dialogOverflow: dialog.scrollWidth <= dialog.clientWidth + 1,
      boxW: box ? Math.round(box.width) : null,
    };
  })()`);
  assert.equal(inspector.inside, true, 'focus must move into the inspector');
  assert.match(inspector.hash ?? '', /sha256 [a-f0-9]{64}/);
  assert.equal(inspector.hashWraps, true, 'long hash must wrap inside the drawer');
  assert.equal(inspector.dialogOverflow, true, 'inspector must not scroll horizontally');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[role=dialog]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-verdict-id]') !== null`), true, 'focus must return to the verdict row');

  console.log(`Settings/Inspector DOM smoke: validation focus, drawer focus, Escape return, 64-char hash wraps, no h-scroll — ok`);
} finally {
  await browser.close();
  await stack.stop();
}
