import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isWin = process.platform === 'win32';

function killTree(proc) {
  if (!proc || proc.killed) return;
  if (isWin) {
    spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { process.kill(proc.pid, 'SIGTERM'); } catch { /* already gone */ }
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, attempts = 80, delay = 250) {
  let lastError = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      lastError = new Error(`${url}: HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(delay);
  }
  throw new Error(`Service did not start: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

/** Отдаёт собранный стенд из dist на свободном порту. STAND_URL проверяет уже опубликованную страницу. */
export async function startPreview() {
  if (process.env.STAND_URL) return { url: process.env.STAND_URL.replace(/\/$/, ''), stop: () => {} };
  const port = await freePort();
  const proc = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { stdio: 'ignore', windowsHide: true });
  const url = `http://127.0.0.1:${port}`;
  try { await waitForHttp(`${url}/`); } catch (error) { killTree(proc); throw error; }
  return { url, stop: () => killTree(proc) };
}

const edgeCandidates = [
  process.env.EDGE_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/microsoft-edge',
].filter(Boolean);
const edgePath = edgeCandidates.find(p => existsSync(p));

/**
 * Launches a temporary headless Edge and returns a tiny CDP client.
 * The browser is independent of any already running Edge profiles.
 */
export async function launchBrowser(url, { width = 1440, height = 900 } = {}) {
  if (!edgePath) throw new Error('Браузер не найден: укажите путь в EDGE_PATH');
  const port = Number(process.env.CDP_PORT ?? await freePort());
  const profile = mkdtempSync(path.join(os.tmpdir(), 'finvex-dom-'));
  const proc = spawn(edgePath, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--no-sandbox',
    '--disable-gpu',
    '--no-first-run',
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  let ws = null;
  try {
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) break;
      } catch {
        // Edge is still starting.
      }
      if (i === 39) throw new Error('Edge CDP did not start');
      await sleep(250);
    }

    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find(t => t.type === 'page');
    if (!page) throw new Error('No page target');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let nextId = 0;
    const waiting = new Map();
    const eventHandlers = new Map();
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && waiting.has(msg.id)) {
        const { resolve, reject } = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        for (const handler of eventHandlers.get(msg.method) ?? []) {
          void Promise.resolve(handler(msg.params)).catch(() => {});
        }
      }
    });

    function send(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    }

    function on(method, handler) {
      const list = eventHandlers.get(method) ?? [];
      list.push(handler);
      eventHandlers.set(method, list);
      return () => eventHandlers.set(method, (eventHandlers.get(method) ?? []).filter(h => h !== handler));
    }

    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'Runtime exception');
      return result.result.value;
    }

    async function press(key, code, virtualKeyCode) {
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key,
        code,
        windowsVirtualKeyCode: virtualKeyCode,
        nativeVirtualKeyCode: virtualKeyCode,
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code,
        windowsVirtualKeyCode: virtualKeyCode,
        nativeVirtualKeyCode: virtualKeyCode,
      });
      await sleep(220);
    }

    async function waitFor(expression, predicate = value => Boolean(value), attempts = 120, delay = 250) {
      for (let i = 0; i < attempts; i++) {
        try {
          const value = await evaluate(expression);
          if (predicate(value)) return value;
        } catch {
          // Navigation or render may still be in progress.
        }
        await sleep(delay);
      }
      throw new Error(`Condition did not become true: ${expression}`);
    }

    async function close() {
      try { ws?.close(); } catch { /* already closed */ }
      killTree(proc);
      await sleep(500);
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* temp profile */ }
    }

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });

    return { send, on, evaluate, press, waitFor, close, url };
  } catch (error) {
    try { ws?.close(); } catch { /* already closed */ }
    killTree(proc);
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* temp profile */ }
    throw error;
  }
}
