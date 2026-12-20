import { launchBrowser } from './dom-harness.mjs';

/**
 * Один EventSource на приложение: при переходах по разделам не появляется второй,
 * при смене тикера старый закрывается (cleanup эффекта), при размонтировании — тоже.
 */
const URL_BASE = process.env.FINVEX_CWV_URL || 'http://127.0.0.1:8771';
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  const res = await fetch(`${URL_BASE}/`);
  if (!res.ok) throw new Error(String(res.status));
} catch {
  console.log(`EventSource: пропущено — ${URL_BASE} недоступен`);
  process.exit(0);
}

const browser = await launchBrowser('about:blank', { width: 1440, height: 900 });
await browser.send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
    window.__es = { opened: 0, closed: 0 };
    const Orig = window.EventSource;
    function Wrapped(...args) {
      const es = new Orig(...args);
      window.__es.opened += 1;
      const close = es.close.bind(es);
      es.close = () => { window.__es.closed += 1; return close(); };
      return es;
    }
    Wrapped.prototype = Orig.prototype;
    Wrapped.CONNECTING = 0; Wrapped.OPEN = 1; Wrapped.CLOSED = 2;
    window.EventSource = Wrapped;
  `,
});

const state = () => browser.evaluate(`({ ...window.__es, active: window.__es.opened - window.__es.closed })`);

try {
  await browser.send('Page.navigate', { url: `${URL_BASE}/?es=1#terminal` });
  await browser.waitFor(`document.title.startsWith('Терминал')`, Boolean, 80, 250);
  await sleep(1800);
  let s = await state();
  if (s.opened !== 1 || s.active !== 1) throw new Error(`старт: ${JSON.stringify(s)}`);
  console.log('старт: 1 открыт');

  for (const [hash, title] of [['journal', 'Журнал'], ['agents', 'Агенты'], ['modules', 'Модули'], ['terminal', 'Терминал']]) {
    await browser.evaluate(`location.hash = '#${hash}'`);
    await browser.waitFor(`document.title.startsWith('${title}')`, Boolean, 80, 250);
    await sleep(900);
    s = await state();
    if (s.opened !== 1 || s.active !== 1) throw new Error(`переход ${hash}: ${JSON.stringify(s)}`);
  }
  console.log('переходы по 4 разделам: по-прежнему 1 открыт');

  const changed = await browser.evaluate(`(() => {
    const input = document.querySelector('input[aria-label="Тикер"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'GAZP');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.closest('form')?.requestSubmit();
    return true;
  })()`);
  if (!changed) throw new Error('поле тикера не найдено');
  await sleep(2200);
  s = await state();
  if (s.opened !== 2 || s.closed !== 1 || s.active !== 1) throw new Error(`смена тикера: ${JSON.stringify(s)}`);
  console.log('смена тикера: старый закрыт, открыт один новый');

  const beforeHide = await state();
  await browser.evaluate(`window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))`);
  await sleep(300);
  s = await state();
  if (s.closed !== beforeHide.closed + 1 || s.active !== 0) throw new Error(`pagehide: ${JSON.stringify(s)}`);
  console.log('pagehide: поток закрыт');

  await browser.evaluate(`window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`);
  await sleep(1200);
  s = await state();
  if (s.opened !== beforeHide.opened + 1 || s.active !== 1) throw new Error(`pageshow: ${JSON.stringify(s)}`);
  console.log('pageshow: поток восстановлен, снова один');

  console.log('EventSource smoke: 1 открытый поток, переходы без дублей, cleanup на pagehide и при смене — ok');
} finally {
  await browser.close();
}
