import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchBrowser, startPreview } from './browser.mjs';

/**
 * Проверка собранного стенда в настоящем браузере: каждый раздел открывается, действия меняют страницу,
 * наружу не уходит ни одного запроса, в консоли нет ошибок. SHOTS=папка сохраняет снимок каждого шага.
 */
const SECTIONS = ['terminal', 'lab', 'agents', 'mandates', 'approvals', 'runtime', 'journal', 'balance', 'analytics', 'flow', 'rules', 'modules', 'settings'];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const wait = ms => new Promise(r => setTimeout(r, ms));
const server = await startPreview();
const b = await launchBrowser('about:blank', { width: 1440, height: 900 });
const problems = [];
let step = 'запуск';

b.on('Runtime.consoleAPICalled', e => { if (e.type === 'error') problems.push(`${step}: ${e.args.map(a => a.value ?? a.description).join(' ').slice(0, 300)}`); });
b.on('Runtime.exceptionThrown', e => problems.push(`${step}: ${(e.exceptionDetails.exception?.description ?? e.exceptionDetails.text).slice(0, 300)}`));
b.on('Network.responseReceived', e => { if (e.response.status >= 400) problems.push(`${step}: ${e.response.status} ${e.response.url}`); });
b.on('Network.requestWillBeSent', e => {
  const { url } = e.request;
  if (/^(about|data|blob):/.test(url)) return;
  if (!url.startsWith(server.url) || /\/(api|gateway)\//.test(url)) problems.push(`${step}: запрос наружу ${url}`);
});

const q = JSON.stringify;
const text = selector => b.evaluate(`document.querySelector(${q(selector)})?.innerText ?? ''`);
const main = () => text('#main');
const has = async (value, scope = '#main') => {
  try {
    await b.waitFor(`(document.querySelector(${q(scope)})?.innerText ?? '').replace(/[\\u00a0\\u202f]/g, ' ').includes(${q(value)})`, Boolean, 24);
  } catch { throw new Error(`${step}: нет текста «${value}». На странице: ${(await text(scope)).replace(/\s+/g, ' ').slice(0, 700)}`); }
};
const click = async selector => {
  await b.waitFor(`(() => { const e = document.querySelector(${q(selector)}); return e && !e.disabled; })()`, Boolean, 24)
    .catch(() => { throw new Error(`${step}: нельзя нажать ${selector}`); });
  await b.evaluate(`document.querySelector(${q(selector)}).click()`);
  await wait(250);
};
const press = async (label, scope = '#main') => {
  const find = `[...document.querySelectorAll(${q(`${scope} button, ${scope} a, ${scope} summary`)})].find(e => e.innerText.trim() === ${q(label)} && !e.disabled && e.offsetParent)`;
  await b.waitFor(`!!${find}`, Boolean, 24).catch(() => { throw new Error(`${step}: нет кнопки «${label}»`); });
  await b.evaluate(`${find}.click()`);
  await wait(250);
};
const fill = async (selector, value) => {
  const find = `[...document.querySelectorAll(${q(selector)})].find(e => e.offsetParent && !e.disabled)`;
  await b.waitFor(`!!${find}`, Boolean, 24).catch(() => { throw new Error(`${step}: нет поля ${selector}`); });
  await b.evaluate(`(() => { const e = ${find}; e.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, ${q(value)});
    e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
  await wait(120);
};
const open = async hash => { await b.evaluate(`location.hash = ${q(hash)}`); await wait(700); };
const shot = async name => { if (shots) writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await b.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
const run = async (name, body) => { step = name; await body(); await shot(name.replaceAll(' ', '-')); console.log(`ok  ${name}`); };
const choose = async symbol => {
  await open('terminal');
  await fill('input[aria-label="Тикер"]', symbol);
  await b.evaluate(`document.querySelector('input[aria-label="Тикер"]').form?.requestSubmit()`);
  await b.press('Enter', 'Enter', 13);
  await b.waitFor(`document.querySelector('.fx-submit')?.innerText.includes(${q(symbol)})`);
};
const order = async (symbol, quantity) => {
  await choose(symbol);
  await fill('[data-ticket-qty]', quantity);
  await click('.fx-submit');
  await press('Отправить', '.fx-ticket');
};

try {
  await b.send('Network.enable');
  await b.send('Page.navigate', { url: `${server.url}/` });

  await run('первый вход', async () => {
    await b.waitFor(`!!document.querySelector('.stand-guide')`);
    await has('Что такое Finvex', '.stand-guide');
    await has('учебные данные');
  });

  for (const id of SECTIONS) {
    await run(`раздел ${id}`, async () => {
      await open(id);
      await b.waitFor(`document.querySelector('[data-section]')?.dataset.section === ${q(id)} && document.querySelector('#main').innerText.length > 200`);
      await wait(700);
      const page = await main();
      const odd = page.split('\n').filter(l => /ошибка загрузки|не удалось|не загружен|неполный ответ|undefined|\bNaN\b|нет ответа|нет в записи/i.test(l));
      assert.deepEqual(odd, [], `${id}: ${odd.join(' | ')}`);
      const title = await text('.stand-guide h2');
      assert.ok(title && title !== 'Что такое Finvex', `${id}: пояснение не сменилось`);
      assert.equal(await b.evaluate('document.documentElement.scrollWidth > innerWidth'), false, `${id}: страница шире окна`);
    });
  }

  await run('пояснение закрывается', async () => {
    await click('[aria-label="Закрыть пояснение"]');
    assert.equal(await b.evaluate(`!!document.querySelector('.stand-guide')`), false);
    assert.equal(await b.evaluate(`document.activeElement?.className.includes('stand-guide-button')`), true);
  });

  await run('ручная заявка', async () => {
    await order('BTCUSDT', '0,002');
    await b.waitFor(`document.querySelector('[data-ticket-result]')?.dataset.ticketResult === 'allow'`);
  });

  await run('заявка в журнале', async () => {
    await open('journal');
    await has('0,002');
    const first = await b.evaluate(`document.querySelector('[data-verdict-id]').innerText`);
    assert.match(first, /Оператор/);
    await b.evaluate(`document.querySelectorAll('[data-verdict-id]')[4].click()`);
    await b.waitFor(`!!document.querySelector('aside[role=dialog]')`);
    await wait(900);
  });

  await run('согласование', async () => {
    await b.press('Escape', 'Escape', 27);
    await open('approvals');
    const waiting = () => b.evaluate(`document.querySelectorAll('[data-approval-id] [data-approval-status=awaiting_approval]').length`);
    const before = await waiting();
    assert.ok(before >= 2, `ждут решения: ${before}`);
    for (const action of ['approve', 'deny']) {
      await b.evaluate(`document.querySelector('[data-approval-id]:has([data-approval-status=awaiting_approval])').click()`);
      await wait(300);
      await click(`[data-approval-action="${action}"]`);
      if (action === 'approve') await shot('согласование-вопрос');
      else await fill('#main [role=alertdialog] textarea', 'Слишком много сделок за день');
      await b.evaluate(`(() => { const d = document.querySelector('#main [role=alertdialog]'); if (!d) throw new Error('нет подтверждения'); [...d.querySelectorAll('button')].at(-1).click(); })()`);
      await wait(900);
    }
    assert.equal(await waiting(), before - 2);
  });

  await run('остановка торговли', async () => {
    await open('runtime/stop');
    await press('Остановить торговлю');
    await fill('#runtime-stop-reason', 'Проверка стенда');
    await press('Остановить и снять заявки');
    await has('Торговля остановлена');
    await choose('BTCUSDT');
    await has('Торговля остановлена');
  });

  await run('возобновление торговли', async () => {
    await open('runtime');
    await press('Возобновить торговлю');
    await fill('#runtime-stop-reason', 'Проверено');
    await press('Возобновить');
    await has('Остановить торговлю');
  });

  await run('мандат', async () => {
    await open('mandates');
    await fill('#main form textarea', 'Проба стенда: покупки SBER небольшими частями');
    await press('Создать черновик');
    await wait(700);
    await has('Проба стенда');
    await b.evaluate(`[...document.querySelectorAll('[data-mandate-id]')].find(x => x.innerText.includes('Проба стенда')).click()`);
    await wait(300);
    await press('Активировать');
    await b.evaluate(`(() => { const d = document.querySelector('[role=alertdialog]'); if (d) [...d.querySelectorAll('button')].at(-1).click(); })()`);
    await wait(900);
    await has('Отозвать');
  });

  await run('деньги агента', async () => {
    await open('balance');
    const num = t => Number(t.replace(/[^\d]/g, ''));
    const [had, spare] = await b.evaluate(`[document.querySelector('[data-amount]').value, document.body.innerText.match(/Не выделено\\s+([\\d\\s]+)/)[1]]`);
    await fill('[data-amount]', '4500');
    await press('Сохранить', '[data-wallet]');
    await wait(700);
    const left = await b.evaluate(`document.body.innerText.match(/Не выделено\\s+([\\d\\s]+)/)[1]`);
    assert.equal(num(left), num(spare) + num(had) - 4500);
  });

  await run('правило', async () => {
    await open('rules');
    await b.evaluate(`[...document.querySelectorAll('[data-rule-id]')].find(x => x.innerText.includes('Максимальная сумма заявки')).click()`);
    await wait(400);
    await fill('[data-rule-input="number"]', '150000');
    await press('Сохранить');
    await click('[data-rule-confirm-action="save"]');
    await wait(700);
    await has('150000');
  });

  await run('модуль', async () => {
    await open('modules');
    await click('[data-module-row="flow"] [role=switch], [data-module-row="flow"] .fx-mod-switch');
    await wait(400);
    await b.evaluate(`(() => { const d = document.querySelector('[role=alertdialog]'); if (d) [...d.querySelectorAll('button')].at(-1).click(); })()`);
    await b.waitFor(`!document.querySelector('aside[aria-label="Навигация"]').innerText.includes('Крупные сделки')`, Boolean, 24);
    await click('[data-module-row="flow"] [role=switch], [data-module-row="flow"] .fx-mod-switch');
    await b.waitFor(`document.querySelector('aside[aria-label="Навигация"]').innerText.includes('Крупные сделки')`, Boolean, 24);
  });

  await run('чат', async () => {
    await open('lab');
    await fill('#main textarea', 'Разбери BTCUSDT');
    await press('Отправить');
    await b.evaluate(`[...document.querySelectorAll('[data-lab-confirm-action]')].at(-1)?.click()`);
    await has('BTCUSDT: 88');
    await has('Цены учебные');
  });

  await run('подключение агента', async () => {
    await open('agents');
    await press('Подключить агента');
    await fill('[role=dialog] input', 'Проба стенда');
    await press('Создать агента', '[role=dialog]');
    await has('Ключ агента, показывается один раз', '[role=dialog]');
    await shot('подключение-агента-ключ');
    await press('Готово', '[role=dialog]');
    await has('Проба стенда');
  });

  await run('паспорт агента', async () => {
    await b.evaluate(`[...document.querySelectorAll('[data-agent-id]')].find(x => x.innerText.includes('Сова')).click()`);
    await b.waitFor(`!!document.querySelector('[data-block="admission"]')`);
    await b.evaluate(`document.querySelector('[data-block="admission"]').scrollIntoView({ block: 'center' })`);
    await wait(500);
    await click('[data-action="passport"]');
  });

  await run('источник новостей', async () => {
    await open('analytics');
    await click('[data-analytics-tab="sources"]');
    await wait(400);
    const form = '#main form:has([data-network-action="news-source-add"])';
    await fill(`${form} label:nth-of-type(1) input`, 'Моя лента');
    await fill(`${form} label:nth-of-type(2) input`, 'https://example.com/rss.xml');
    await click('[data-network-action="news-source-add"]');
    await has('Моя лента');
    await has('Добавлен вами');
    await press('Удалить');
    await b.waitFor(`!document.querySelector('#main').innerText.includes('Моя лента')`, Boolean, 24);
  });

  await run('телефон', async () => {
    await b.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    for (const id of SECTIONS) {
      await open(id);
      await wait(400);
      assert.equal(await b.evaluate('document.documentElement.scrollWidth > innerWidth'), false, `${id}: страница шире экрана телефона`);
      if (['terminal', 'approvals'].includes(id)) await shot(`телефон-${id}`);
    }
    await click('.stand-guide-button');
  });

  assert.deepEqual([...new Set(problems)], [], problems.join('\n'));
  console.log('Стенд: все проверки пройдены, запросов наружу нет');
} catch (error) {
  await shot('сбой');
  console.error(String(error.message ?? error).slice(0, 1500));
  if (problems.length) console.error([...new Set(problems)].join('\n'));
  process.exitCode = 1;
} finally {
  await b.close();
  server.stop();
}
process.exit(process.exitCode ?? 0);
