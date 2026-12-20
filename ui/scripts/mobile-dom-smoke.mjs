import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stack = await startDemoStack();
const browser = await launchBrowser('about:blank', { width: 390, height: 844 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const go = async hash => {
  await browser.send('Page.navigate', { url: 'about:blank' });
  await sleep(150);
  await browser.send('Page.navigate', { url: `${stack.url}/#${hash}` });
};
try {
  await go('agents');
  await browser.waitFor(`document.querySelector('[data-agent-id]') !== null`, Boolean);
  await browser.waitFor(`document.querySelectorAll('[data-agent-id]').length >= 2`, Boolean);
  await sleep(500);
  const agents = await browser.evaluate(`(() => {
    const cards = [...document.querySelectorAll('button[data-agent-id]')];
    const selected = cards.filter(c => c.getAttribute('aria-current') === 'true');
    return {
      cards: cards.length,
      tables: [...document.querySelectorAll('main table')].filter(t => !t.closest('[data-chart-table]')).length,
      selected: selected.length,
      scrollW: document.documentElement.scrollWidth,
      innerW: innerWidth,
      mode: [...document.querySelectorAll('a[href="#agents"]')].find(a => a.innerText.includes('Режим'))?.className ?? '',
      modeText: [...document.querySelectorAll('a[href="#agents"]')].find(a => a.innerText.includes('Режим'))?.innerText ?? '',
    };
  })()`);
  assert.ok(agents.cards >= 2);
  assert.equal(agents.tables, 0, 'agents table must be replaced by cards at <=480px');
  assert.equal(agents.selected, 1);
  assert.ok(agents.scrollW <= agents.innerW + 1, `agents page overflow ${agents.scrollW}`);
  assert.match(agents.mode, /text-revise/);
  assert.match(agents.modeText, /▲/);
  assert.doesNotMatch(agents.mode, /text-deny/);

  await browser.evaluate(`document.querySelectorAll('button[data-agent-id]')[1]?.click()`);
  await sleep(250);
  assert.equal(await browser.evaluate(`document.querySelectorAll('button[data-agent-id][aria-current="true"]')?.length`), 1);

  await go('rules');
  await browser.waitFor(`document.querySelectorAll('button[data-rule-id]').length >= 2`, Boolean);
  await sleep(500);
  const rules = await browser.evaluate(`(() => ({
    cards: document.querySelectorAll('button[data-rule-id]').length,
    tables: document.querySelectorAll('main table').length,
    scrollW: document.documentElement.scrollWidth,
    innerW: innerWidth,
  }))()`);
  assert.ok(rules.cards >= 2);
  assert.equal(rules.tables, 0, 'rules table must be replaced by cards at <=480px');
  assert.ok(rules.scrollW <= rules.innerW + 1, `rules page overflow ${rules.scrollW}`);
  await browser.evaluate(`document.querySelectorAll('button[data-rule-id]')[1]?.click()`);
  await sleep(250);
  assert.equal(await browser.evaluate(`document.querySelectorAll('button[data-rule-id][aria-current="true"]')?.length`), 1);

  await go('analytics');
  await browser.waitFor(`document.querySelector('nav[aria-label="Разделы"] a[aria-current="page"]') !== null`, Boolean);
  await sleep(900);
  const nav = await browser.evaluate(`(() => {
    const nav = document.querySelector('nav[aria-label="Разделы"]');
    const active = nav?.querySelector('a[aria-current="page"]');
    if (!nav || !active) return null;
    const n = nav.getBoundingClientRect(), a = active.getBoundingClientRect();
    return { scrollLeft: nav.scrollLeft, left: a.left, right: a.right, navLeft: n.left, navRight: n.right, text: active.textContent };
  })()`);
  assert.ok(nav, 'mobile nav is missing');
  assert.ok(nav.scrollLeft > 0, `active tab was not scrolled into view (scrollLeft ${nav.scrollLeft})`);
  assert.ok(nav.left >= nav.navLeft - 1 && nav.right <= nav.navRight + 1, 'active tab is outside the visible nav');

  await go('lab');
  await browser.waitFor(`document.querySelector('[data-analyst-prompt]') !== null`, Boolean);
  await sleep(500);
  const analyst = await browser.evaluate(`(() => ({
    prompts: document.querySelectorAll('[data-analyst-prompt]').length,
    textarea: !!document.querySelector('textarea'),
    scrollW: document.documentElement.scrollWidth,
    innerW: innerWidth,
  }))()`);
  assert.equal(analyst.prompts, 3);
  assert.equal(analyst.textarea, true);
  assert.ok(analyst.scrollW <= analyst.innerW + 1, `analyst page overflow ${analyst.scrollW}`);

  console.log(`Mobile DOM smoke: agents ${agents.cards} cards, rules ${rules.cards} cards, no horizontal table, broker chip янтарный+▲, analyst prompts 3, active nav scrolled ${Math.round(nav.scrollLeft)}px — ok`);
} finally {
  await browser.close();
  await stack.stop();
}
