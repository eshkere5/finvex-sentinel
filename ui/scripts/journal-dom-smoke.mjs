import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const externalUrl = process.env.JOURNAL_TEST_URL;
let stack = null;
let browser = null;

try {
  let url = externalUrl;
  if (!url) {
    stack = await startDemoStack();
    url = `${stack.url}/#journal`;
  }
  browser = await launchBrowser(url);
  // Deliberately run the browser in a different zone: journal dates must still render in MSK.
  await browser.send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' });
  await browser.send('Page.reload', { ignoreCache: true });

  const rowCount = await browser.waitFor(
    `(() => {
      const rows = [...document.querySelectorAll('tbody tr[data-verdict-id]')];
      return rows.length >= 2 && rows.some(r => r.getAttribute('aria-selected') === 'true') ? rows.length : 0;
    })()`,
    value => value >= 2,
  );

  const initial = await browser.evaluate(`(() => {
    const rows = [...document.querySelectorAll('tbody tr[data-verdict-id]')];
    return {
      count: rows.length,
      tabbable: rows.filter(r => r.tabIndex === 0).length,
      selected: rows.filter(r => r.getAttribute('aria-selected') === 'true').length,
      first: rows[0].getAttribute('data-verdict-id'),
      second: rows[1].getAttribute('data-verdict-id'),
      last: rows[rows.length - 1].getAttribute('data-verdict-id'),
    };
  })()`);
  assert.equal(initial.count, rowCount);
  assert.equal(initial.tabbable, 1, 'exactly one row is in the Tab order');
  assert.equal(initial.selected, 1, 'one row is visibly selected');

  const timeZone = await browser.evaluate(`(() => {
    const row = document.querySelector('tbody tr[data-verdict-id]');
    const cell = row?.querySelector('td');
    const fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const parts = Object.fromEntries(fmt.formatToParts(row ? new Date(row.getAttribute('data-verdict-ts')) : new Date()).map(p => [p.type, p.value]));
    return {
      header: [...document.querySelectorAll('thead th')].map(th => th.innerText.replace(/\\s+/g, ' ').trim()),
      text: cell?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
      title: cell?.getAttribute('title') ?? null,
      exportTitles: [...document.querySelectorAll('a[download]')].map(a => a.getAttribute('title') ?? ''),
      expected: parts.day + '.' + parts.month + '.' + parts.year + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second,
      body: document.body.innerText.includes('MSK (UTC+3)'),
    };
  })()`);
  assert.ok(timeZone.header.some(h => /MSK \(UTC\+3\)/.test(h)), 'date column must name the zone');
  assert.equal(timeZone.text, timeZone.expected, 'date must be formatted in MSK, not browser-local');
  assert.ok(timeZone.title?.endsWith('MSK (UTC+3)'), 'date tooltip must name the zone');
  assert.equal(timeZone.exportTitles.length >= 2, true);
  assert.equal(timeZone.exportTitles.every(t => t.includes('MSK (UTC+3)')), true, 'exports must be labelled MSK');
  assert.equal(timeZone.body, true, 'MSK label must be visible on the page');

  await browser.evaluate(`document.querySelector('tbody tr[data-verdict-id]').focus()`);
  await browser.press('ArrowDown', 'ArrowDown', 40);
  assert.deepEqual(await browser.evaluate(`(() => {
    const row = document.activeElement?.closest?.('tr[data-verdict-id]');
    return {
      focus: row?.getAttribute('data-verdict-id') ?? null,
      selected: document.querySelector('tbody tr[aria-selected="true"]')?.getAttribute('data-verdict-id') ?? null,
    };
  })()`), { focus: initial.second, selected: initial.second });

  await browser.press('End', 'End', 35);
  assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-verdict-id]')?.getAttribute('data-verdict-id') ?? null`), initial.last);

  await browser.press('Enter', 'Enter', 13);
  assert.equal(await browser.evaluate(`document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? null`), 'Вердикт');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[role=dialog]')`), false);
  assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-verdict-id]')?.getAttribute('data-verdict-id') ?? null`), initial.last);

  await browser.press('Home', 'Home', 36);
  assert.equal(await browser.evaluate(`document.activeElement?.closest?.('tr[data-verdict-id]')?.getAttribute('data-verdict-id') ?? null`), initial.first);

  await browser.press(' ', 'Space', 32);
  assert.equal(await browser.evaluate(`document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? null`), 'Вердикт');
  await browser.press('Escape', 'Escape', 27);
  assert.equal(await browser.evaluate(`!!document.querySelector('[role=dialog]')`), false);

  console.log(`Journal DOM smoke: ${rowCount} rows, MSK (UTC+3) in table/tooltip/export, roving focus, Arrow/Home/End, Enter/Space/Escape — ok`);
} finally {
  await browser?.close();
  await stack?.stop();
}
