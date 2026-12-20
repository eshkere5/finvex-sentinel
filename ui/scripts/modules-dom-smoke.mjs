import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stack = await startDemoStack();
const browser = await launchBrowser(`${stack.url}/#modules`, { width: 1440, height: 900 });
await browser.send('Network.enable');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let nonGet = 0;
const off = browser.on('Network.requestWillBeSent', ({ request }) => {
  if (new URL(request.url).pathname.startsWith('/api/') && request.method !== 'GET') nonGet += 1;
});

try {
  await browser.waitFor(`document.querySelector('svg[role=group] [role=button]') !== null`, Boolean);
  await sleep(1200);
  const initial = await browser.evaluate(`(() => {
    const svg = document.querySelector('svg[role=group]');
    const box = svg?.getBoundingClientRect();
    const nodes = [...svg.querySelectorAll('[role=button]')];
    const selected = nodes.filter(n => n.getAttribute('aria-pressed') === 'true');
    const chain = nodes.filter(n => Number(n.getAttribute('opacity')) === 1 || !n.hasAttribute('opacity'));
    const aside = document.querySelector('main aside')?.innerText ?? '';
    const dataRow = [...document.querySelectorAll('[data-module-row]')].find(li => li.getAttribute('data-module-row') === 'data');
    const sw = dataRow?.querySelector('[role=switch]');
    return {
      pageW: document.documentElement.scrollWidth, innerW: innerWidth,
      graphW: box ? Math.round(box.width) : null,
      nodes: nodes.length, selected: selected.length,
      selectedLabel: selected[0]?.getAttribute('aria-label') ?? null,
      chain: chain.length,
      inspector: aside.replace(/\\s+/g, ' ').slice(0, 500),
      blockText: dataRow?.innerText.includes('▲ блок') || dataRow?.innerText.includes('▲ зависимость') ? dataRow.innerText : null,
      blockTitle: sw?.getAttribute('title') ?? null,
      switchDisabled: sw?.disabled ?? null,
      healthErrors: [...document.querySelectorAll('[data-module-health="error"]')].map(x => x.getAttribute('data-module-row')),
    };
  })()`);
  assert.ok(initial.pageW <= initial.innerW + 1, `horizontal overflow ${initial.pageW} > ${initial.innerW}`);
  assert.equal(initial.nodes, 9);
  assert.equal(initial.selected, 1);
  assert.match(initial.selectedLabel, /Защитный слой/);
  assert.ok(initial.chain >= 3, `selected chain must include dependencies, got ${initial.chain}`);
  assert.match(initial.inspector, /Средняя задержка/);
  assert.match(initial.inspector, /Эндпоинты/);
  assert.match(initial.inspector, /cURL/);
  assert.equal(initial.blockText, null, 'blocked dependency must not look like a stuck error');
  assert.equal(initial.switchDisabled, true);
  assert.ok(initial.blockTitle.includes('Нельзя выключить'));
  assert.deepEqual(initial.healthErrors, [], 'fresh demo must not show stale module errors');

  const token = encodeURIComponent(stack.token);
  await browser.evaluate(`fetch('/api/ledger?t=${token}')`);
  await browser.waitFor(`document.querySelector('[data-module-row="ledger"][data-module-live="true"]') !== null`, Boolean, 40, 150);

  await browser.evaluate(`[...document.querySelectorAll('svg[role=group] [role=button]')]
    .find(n => n.getAttribute('aria-label')?.startsWith('Хаб агентов'))?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await browser.waitFor(`document.querySelector('svg[role=group] [role=button][aria-pressed="true"]')?.getAttribute('aria-label')?.startsWith('Хаб агентов') ?? false`, Boolean);
  const after = await browser.evaluate(`(() => {
    const nodes = [...document.querySelectorAll('svg[role=group] [role=button]')];
    return {
      selected: nodes.filter(n => n.getAttribute('aria-pressed') === 'true').map(n => n.getAttribute('aria-label')),
      chain: nodes.filter(n => Number(n.getAttribute('opacity')) === 1 || !n.hasAttribute('opacity')).length,
      heading: document.querySelector('main aside h2')?.innerText ?? null,
    };
  })()`);
  assert.match(after.selected[0], /Хаб агентов/);
  assert.equal(after.chain >= 2, true);
  assert.equal(nonGet, 0, 'graph selection must not call the backend');

  const responsive = [];
  for (const [width, height] of [[1000, 720], [1280, 720]]) {
    await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitFor(`document.querySelector('svg[role=group] [role=button]') !== null`, Boolean);
    await sleep(600);
    const r = await browser.evaluate(`(() => {
      const nodes = [...document.querySelectorAll('svg[role=group] [role=button]')];
      const gaps = nodes.map(g => {
        const t = g.querySelector('text')?.getBBox();
        const c = g.querySelector('circle');
        return { label: g.querySelector('text')?.textContent, gap: t && c ? Number(c.getAttribute('cx')) - (t.x + t.width) : null };
      });
      const rows = [...document.querySelectorAll('main ul > li')].filter(li => li.querySelector('[role=switch]'));
      const switchesInside = rows.every(li => {
        const a = li.getBoundingClientRect(), b = li.querySelector('[role=switch]').getBoundingClientRect();
        return b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
      });
      return {
        innerW: innerWidth, scrollW: document.documentElement.scrollWidth,
        graphW: Math.round(document.querySelector('svg[role=group]').getBoundingClientRect().width),
        minGap: Math.min(...gaps.map(g => g.gap ?? 999)),
        switchesInside, rows: rows.length,
      };
    })()`);
    assert.ok(r.scrollW <= r.innerW + 1, `${width}: page overflow ${r.scrollW}`);
    assert.ok(r.graphW <= r.innerW, `${width}: graph overflow`);
    assert.ok(r.minGap >= 2, `${width}: label overlaps port dot, gap ${r.minGap}`);
    assert.equal(r.switchesInside, true, `${width}: switch dropped out of its row`);
    responsive.push({ width, ...r });
  }

  assert.equal(nonGet, 0);
  console.log(JSON.stringify({ responsive }, null, 2));
  console.log(`Modules DOM smoke: ${initial.nodes} nodes, chain ${initial.chain}, graph ${initial.graphW}px, inspector stats/endpoints/curl, short block status, ${nonGet} non-GET — ok`);
} finally {
  off();
  await browser.close();
  await stack.stop();
}
