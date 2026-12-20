import { launchBrowser } from './dom-harness.mjs';

/**
 * INP-сценарий через CDP: фильтр журнала, строка вердикта (инспектор),
 * диалог подтверждения мандата. События — Event Timing (trusted input),
 * поэтому клики отправляются через Input.dispatchMouseEvent, а не element.click().
 */
const URL_BASE = process.env.FINVEX_CWV_URL || 'http://127.0.0.1:8771';
const BUDGET_MS = 200;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let reachable = false;
try {
  const res = await fetch(`${URL_BASE}/`);
  reachable = res.ok;
} catch {
  reachable = false;
}
if (!reachable) {
  console.log(`INP: пропущено — ${URL_BASE} недоступен (нужен demo backend)`);
  process.exit(0);
}

const browser = await launchBrowser('about:blank', { width: 1440, height: 900 });
try {
  await browser.send('Network.enable');
  await browser.send('Network.setCacheDisabled', { cacheDisabled: true });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__inp = [];
      try {
        new PerformanceObserver(l => {
          for (const e of l.getEntries()) {
            if (!e.interactionId) continue;
            window.__inp.push({ name: e.name, duration: e.duration, t: Math.round(e.startTime) });
          }
        }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
      } catch (e) {}
    `,
  });

  const clickAt = async (x, y) => {
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const clickExpr = async (expr, label) => {
    const rect = await browser.evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (el.innerText || '').trim().slice(0, 30) }; })()`);
    if (!rect) throw new Error(`не найден элемент: ${label}`);
    await clickAt(rect.x, rect.y);
    return rect.text;
  };
  const escape = async () => {
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  };

  await browser.send('Page.navigate', { url: `${URL_BASE}/?inp=1#journal` });
  await browser.waitFor(`document.title.startsWith('Журнал')`, Boolean, 80, 250);
  await sleep(1200);

  const steps = [];
  steps.push(`фильтр: ${await clickExpr(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Отклонено')`, 'фильтр «Отклонено»')}`);
  await sleep(500);
  steps.push(`строка: ${await clickExpr(`document.querySelector('table tbody tr')`, 'строка вердикта')}`);
  await sleep(700);
  await escape();
  await sleep(400);

  await browser.send('Page.navigate', { url: `${URL_BASE}/?inp=2#agents` });
  await browser.waitFor(`document.title.startsWith('Агенты')`, Boolean, 80, 250);
  await sleep(1200);
  steps.push(`подтверждение: ${await clickExpr(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Экстренная остановка')`, 'кнопка «Экстренная остановка»')}`);
  await sleep(500);
  await clickExpr(`document.querySelector('[data-confirm-action="cancel"]')`, 'отмена в диалоге');
  await sleep(500);

  const events = await browser.evaluate(`window.__inp`);
  const durations = events.map(e => e.duration);
  const max = durations.length ? Math.max(...durations) : 0;
  console.log(`INP-сценарий: ${steps.join(' · ')}`);
  console.log(`события: ${events.length ? events.map(e => `${e.name} ${Math.round(e.duration)} мс`).join(', ') : 'нет событий >16 мс'}`);
  console.log(`INP (макс. длительность события): ${max ? Math.round(max) : '<16'} мс, бюджет ${BUDGET_MS} мс`);
  if (max > BUDGET_MS) {
    console.error('INP-бюджет превышен');
    process.exit(1);
  }
  console.log('INP: ok');
} finally {
  await browser.close();
}
