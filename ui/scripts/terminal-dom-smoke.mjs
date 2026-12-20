import assert from 'node:assert/strict';
import { launchBrowser, startDemoStack } from './dom-harness.mjs';

const stack = await startDemoStack();
const browser = await launchBrowser('about:blank', { width: 1440, height: 900 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let assetMode = 'pass';
let heldAsset = null;
let heldResolve = null;
let nonGet = 0;
const waitHeld = () => new Promise(resolve => { if (heldAsset) resolve(); else heldResolve = resolve; });
const errorBody = Buffer.from(JSON.stringify({ error: { code: 'terminal_asset_test', message: 'Тестовый сбой источника' } })).toString('base64');
const emptyAsset = {
  symbol: 'SBER', timeframe: '1w', source: 'demo', points: [], candles: [], first: 0, last: 0,
  high: 0, low: 0, volume: 0, synthetic: false,
};
const off = browser.on('Fetch.requestPaused', async ({ requestId, request }) => {
  const pathname = new URL(request.url).pathname;
  if (pathname === '/api/asset') {
    if (assetMode === 'error') {
      await browser.send('Fetch.fulfillRequest', {
        requestId, responseCode: 500,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: errorBody,
      }).catch(() => {});
      return;
    }
    if (assetMode === 'empty') {
      await browser.send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify(emptyAsset)).toString('base64'),
      }).catch(() => {});
      return;
    }
    if (assetMode === 'hold') {
      heldAsset = requestId;
      heldResolve?.();
      heldResolve = null;
      return;
    }
  }
  if (request.method !== 'GET') nonGet += 1;
  await browser.send('Fetch.continueRequest', { requestId }).catch(() => {});
});

const setViewport = (width, height) => browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const go = async (width, height) => {
  await setViewport(width, height);
  await browser.send('Page.navigate', { url: 'about:blank' });
  await sleep(150);
  await browser.send('Page.navigate', { url: `${stack.url}/#terminal` });
  await browser.waitFor(`document.querySelector('[role=tablist]') === null && document.body.innerText.length > 100`, Boolean);
  try {
    await browser.waitFor(`document.querySelector('[data-markers]') !== null`, Boolean);
  } catch (error) {
    console.error('terminal chart wait failed', await browser.evaluate(`({ url: location.href, text: document.body.innerText.replace(/\\s+/g,' ').slice(0,700) })`));
    throw error;
  }
  await sleep(2600);
};
const measure = () => browser.evaluate(`(() => {
  const chart = document.querySelector('[data-markers]');
  const chartBox = chart?.getBoundingClientRect();
  const aside = [...document.querySelectorAll('aside')].find(el => el.getBoundingClientRect().top > 100)?.getBoundingClientRect();
  const text = document.body.innerText;
  return {
    chartH: chartBox ? Math.round(chartBox.height * 10) / 10 : null,
    chartTop: chartBox ? Math.round(chartBox.top) : null,
    chartBottom: chartBox ? Math.round(chartBox.bottom) : null,
    rightTop: aside ? Math.round(aside.top) : null,
    docH: document.documentElement.scrollHeight,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth,
    hasPrice: text.includes('Последняя цена') && !text.includes('нет цены от источника'),
    demo: /демо/i.test(text),
    text: text.replace(/\\s+/g, ' ').slice(0, 240),
  };
})()`);

try {
  await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*api/asset*', requestStage: 'Request' }] });

  const widths = [];
  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]]) {
    await go(width, height);
    await browser.waitFor(`(() => {
      const chart = document.querySelector('[data-markers]');
      return chart ? chart.getBoundingClientRect().height > 400 : false;
    })()`, Boolean);
    const m = await measure();
    assert.equal(m.hasPrice, true, `price missing at ${width}`);
    assert.equal(m.demo, true, `demo marker missing at ${width}`);
    assert.ok(m.chartH !== null && m.chartH > 400, `chart missing at ${width}`);
    assert.ok(m.chartTop !== null && m.chartTop < 720, `chart not in first viewport at ${width}`);
    assert.ok(m.chartBottom !== null && m.chartBottom <= height, `chart bottom ${m.chartBottom} exceeds ${height} at ${width}`);
    assert.ok(m.rightTop !== null && m.rightTop < 720, `right column not in first viewport at ${width}`);
    assert.ok(m.scrollWidth <= m.innerWidth + 1, `horizontal overflow at ${width}: ${m.scrollWidth} > ${m.innerWidth}`);
    widths.push({ width, height, ...m });
  }
  assert.ok(Math.abs(widths[0].chartH - 434) < 1.5, `1280 chart height ${widths[0].chartH}`);
  assert.ok(Math.abs(widths[1].chartH - 576) < 1.5, `1440 chart height ${widths[1].chartH}`);
  assert.ok(Math.abs(widths[2].chartH - 691.2) < 1.5, `1920 chart height ${widths[2].chartH}`);

  const groups = await browser.evaluate(`document.querySelectorAll('section[aria-label="Группы маркеров вердиктов"] button[aria-expanded]').length`);
  assert.ok(groups >= 1, 'marker groups must be present');
  await browser.evaluate(`document.querySelector('section[aria-label="Группы маркеров вердиктов"] button[aria-expanded]')?.click()`);
  await browser.waitFor(`document.querySelector('section[aria-label="Группы маркеров вердиктов"] button[aria-expanded="true"]') !== null`, Boolean);
  assert.match(await browser.evaluate(`document.querySelector('section[aria-label="Группы маркеров вердиктов"]')?.innerText ?? ''`), /открыть/);

  // Маркеры-стрелки и фильтр по статусу: покупки вверх, продажи вниз, цвет — статус.
  const markerInfo = await browser.evaluate(`(() => {
    const chart = document.querySelector('[data-markers]');
    const filters = [...document.querySelectorAll('[data-marker-filter]')];
    return {
      aria: chart?.querySelector('.sr-only')?.textContent ?? '',
      markers: Number(chart?.getAttribute('data-markers')),
      filters: filters.length,
      labels: filters.map(f => f.innerText.replace(/\\s+/g, ' ').trim()),
    };
  })()`);
  assert.match(markerInfo.aria, /стрелки вверх/);
  assert.equal(markerInfo.filters, 4, 'четыре фильтра по статусу');
  assert.ok(markerInfo.markers > 0, 'в демо есть маркеры');
  assert.ok(markerInfo.labels.some(t => /Разрешено/.test(t)), 'фильтр «Разрешено» на месте');
  assert.ok(markerInfo.labels.some(t => /Согласование/.test(t)), 'фильтр «Согласование» на месте');
  const markerTotal = markerInfo.markers;
  const hideAllow = `[...document.querySelectorAll('[data-marker-filter]')].find(b => /Разрешено/.test(b.innerText))?.click()`;
  await browser.evaluate(hideAllow);
  await new Promise(r => setTimeout(r, 400));
  const afterHide = await browser.evaluate(`Number(document.querySelector('[data-markers]')?.getAttribute('data-markers'))`);
  assert.ok(afterHide < markerTotal, `фильтр не уменьшил маркеры: ${markerTotal} -> ${afterHide}`);
  assert.equal(await browser.evaluate(`localStorage.getItem('finvex.terminal.markerStatus') !== null`), true, 'фильтр сохраняется');
  await browser.evaluate(hideAllow);
  await new Promise(r => setTimeout(r, 400));
  assert.equal(await browser.evaluate(`Number(document.querySelector('[data-markers]')?.getAttribute('data-markers'))`), markerTotal);

  assetMode = 'error';
  await go(1440, 900);
  await browser.waitFor(`document.body.innerText.includes('Не удалось получить свечи')`, Boolean);
  const error = await browser.evaluate(`(() => {
    const chart = document.querySelector('[data-markers]');
    const b = chart?.getBoundingClientRect();
    return { h: b ? Math.round(b.height) : null, retry: document.body.innerText.includes('Повторить'), text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 220) };
  })()`);
  assert.equal(error.retry, true);
  assert.ok(error.h !== null && error.h >= 400 && error.h <= 700, `error height ${error.h}`);

  assetMode = 'hold';
  await go(1440, 900);
  await waitHeld();
  await browser.waitFor(`document.body.innerText.includes('Загрузка свечей')`, Boolean);
  const loading = await browser.evaluate(`(() => {
    const chart = document.querySelector('[data-markers]');
    const b = chart?.getBoundingClientRect();
    return { h: b ? Math.round(b.height) : null, loading: document.body.innerText.includes('Загрузка свечей') };
  })()`);
  assert.equal(loading.loading, true);
  assert.ok(loading.h !== null && loading.h >= 400 && loading.h <= 700, `loading height ${loading.h}`);
  await browser.send('Fetch.fulfillRequest', {
    requestId: heldAsset, responseCode: 500,
    responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
    body: errorBody,
  });
  heldAsset = null;
  await browser.waitFor(`document.body.innerText.includes('Не удалось получить свечи')`, Boolean);

  assetMode = 'empty';
  const retried = await browser.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Повторить');
    button?.click();
    return Boolean(button);
  })()`);
  assert.equal(retried, true, 'retry button must be available in the error state');
  await browser.waitFor(`document.body.innerText.includes('Нет свечей')`, Boolean);
  await new Promise(r => setTimeout(r, 300));
  const empty = await browser.evaluate(`(() => {
    const chart = document.querySelector('[data-markers]');
    const b = chart?.getBoundingClientRect();
    return { h: b ? Math.round(b.height) : null, retry: document.body.innerText.includes('Запросить снова') };
  })()`);
  assert.equal(empty.retry, true);
  assert.ok(empty.h !== null && empty.h >= 400 && empty.h <= 700, `empty height ${empty.h}`);
  assert.equal(nonGet, 0, 'terminal tests must not send non-GET');

  console.log(JSON.stringify({ widths: widths.map(w => ({ width: w.width, chartH: w.chartH, chartBottom: w.chartBottom, rightTop: w.rightTop, docH: w.docH })), error, loading, empty, nonGet }, null, 2));
  console.log(`Terminal DOM smoke: 1280/1440/1920 heights, price, demo, compact loading/error/empty, retry, ${nonGet} non-GET — ok`);
} finally {
  off();
  await browser.send('Fetch.disable').catch(() => {});
  await browser.close();
  await stack.stop();
}
