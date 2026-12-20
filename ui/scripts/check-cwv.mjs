import { appendFileSync } from 'node:fs';
import { launchBrowser } from './dom-harness.mjs';

/**
 * Лабораторные Core Web Vitals: медиана 5 прогонов на страницу.
 * CLS-бюджет с запасом: 0.08 (порог «хорошо» — 0.1). LCP-бюджет 1500 мс (локальная лаборатория).
 * INP в лаборатории без взаимодействий не измеряется: нужен Event Timing с реальными вводами/полем.
 */
const URL_BASE = process.env.FINVEX_CWV_URL || 'http://127.0.0.1:8771';
const PAGES = [
  ['terminal', 'Терминал'],
  ['journal', 'Журнал'],
  ['approvals', 'Согласования'],
];
const RUNS = 5;
const BUDGETS = { cls: 0.08, lcp: 1500, clsMax: 0.1, lcpMax: 2500 };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const skip = reason => {
  console.log(`CWV: SKIPPED — ${reason}`);
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::warning::CWV пропущено — ${reason}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n- CWV: **skipped** — ${reason}\n`);
  }
  process.exit(0);
};

let reachable = false;
try {
  const res = await fetch(`${URL_BASE}/`, { method: 'GET' });
  reachable = res.ok;
} catch {
  reachable = false;
}
if (!reachable) skip(`demo backend недоступен (${URL_BASE})`);

let browser;
try {
  browser = await launchBrowser('about:blank', { width: 1440, height: 900 });
} catch (error) {
  skip(`браузер не запустился: ${String(error).slice(0, 120)}`);
}

try {
  await browser.send('Network.enable');
  await browser.send('Network.setCacheDisabled', { cacheDisabled: true });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__v = { lcp: 0, cls: 0 };
      try {
        new PerformanceObserver(l => { for (const e of l.getEntries()) window.__v.lcp = Math.max(window.__v.lcp, e.startTime); })
          .observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver(l => { for (const e of l.getEntries()) { if (!e.hadRecentInput) window.__v.cls += e.value; } })
          .observe({ type: 'layout-shift', buffered: true });
      } catch (e) {}
    `,
  });

  const rows = [];
  for (const [hash, title] of PAGES) {
    const cls = [];
    const lcp = [];
    const diag = [];
    const measure = async run => {
      // Сброс страницы закрывает EventSource и не даёт соединениям копиться между прогонами.
      await browser.send('Page.navigate', { url: 'about:blank' });
      await sleep(200);
      await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await browser.send('Page.navigate', { url: `${URL_BASE}/?cwv=${hash}-${run}-${Date.now()}#${hash}` });
      await browser.waitFor(`document.title.startsWith('${title}')`, Boolean, 80, 250);
      await sleep(3500);
      const value = await browser.evaluate(`(() => {
        const nav = performance.getEntriesByType('navigation')[0] || {};
        return { cls: window.__v.cls, lcp: window.__v.lcp, nav: { ttfb: Math.round(nav.responseStart || 0), load: Math.round(nav.loadEventEnd || 0) } };
      })()`);
      cls.push(value.cls);
      lcp.push(value.lcp);
      diag.push(value);
    };
    for (let run = 0; run < RUNS; run += 1) await measure(run);
    let retries = 0;
    while (retries < 2 && (Math.max(...lcp) > BUDGETS.lcpMax || Math.max(...cls) > BUDGETS.clsMax)) {
      await measure(`retry-${retries}`);
      retries += 1;
    }
    rows.push({ page: hash, cls: median(cls), lcp: median(lcp), clsMax: Math.max(...cls), lcpMax: Math.max(...lcp), retries, diag });
  }

  let failed = false;
  for (const row of rows) {
    const clsOk = row.cls <= BUDGETS.cls && row.clsMax <= BUDGETS.clsMax;
    const lcpOk = row.lcp <= BUDGETS.lcp && row.lcpMax <= BUDGETS.lcpMax;
    if (!clsOk || !lcpOk) failed = true;
    console.log(
      `${clsOk && lcpOk ? 'ok  ' : 'FAIL'} ${row.page.padEnd(10)} CLS ${row.cls.toFixed(3)} (бюджет ${BUDGETS.cls}, max ${row.clsMax.toFixed(3)} / ${BUDGETS.clsMax})`
      + ` · LCP ${Math.round(row.lcp)} мс (бюджет ${BUDGETS.lcp}, max ${Math.round(row.lcpMax)} / ${BUDGETS.lcpMax})`
      + (row.retries ? ` · повторов ${row.retries}` : ''),
    );
    if (!clsOk || !lcpOk) {
      console.error(`диагностика ${row.page}: ${JSON.stringify(row.diag)}`);
    }
  }
  console.log(`CWV: медиана ${RUNS} прогонов, максимум проверяется отдельно; INP — в test:inp (Event Timing, реальные вводы)`);
  if (failed) {
    console.error('CWV-бюджет превышен');
    process.exit(1);
  }
  console.log('CWV: бюджеты — ok');
} finally {
  await browser.close();
}
