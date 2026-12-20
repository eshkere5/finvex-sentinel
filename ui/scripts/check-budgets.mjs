import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';

/** Бюджеты размера собранного фронтенда (gzip). Ломают CI, если оболочка потяжелела. */
const BUDGETS = {
  entryJs: 80 * 1024,
  css: 15 * 1024,
  echarts: 225 * 1024,
  terminal: 85 * 1024,
  initial: 95 * 1024,
};

const dir = 'dist/assets';
let files;
try {
  files = readdirSync(dir);
} catch {
  console.error('нет dist/assets — сначала npm run build');
  process.exit(1);
}

const gz = name => gzipSync(readFileSync(path.join(dir, name)), { level: 9 }).length;
const js = files.filter(f => f.endsWith('.js'));
const css = files.filter(f => f.endsWith('.css'));

const entry = js.filter(f => /^index-/.test(f)).sort((a, b) => gz(b) - gz(a))[0];
const echarts = js.find(f => /^echarts-[^w]/.test(f));
const terminal = js.find(f => /^TerminalPage-/.test(f));
const entryCss = css.find(f => /^index-/.test(f));

const rows = [];
const add = (label, file, budget) => {
  if (!file) { rows.push({ label, ok: false, detail: 'файл не найден' }); return; }
  const size = gz(file);
  rows.push({ label, ok: size <= budget, detail: `${size} B gzip / бюджет ${budget} B · ${file}` });
};

add('entry JS', entry, BUDGETS.entryJs);
add('CSS', entryCss, BUDGETS.css);
add('echarts', echarts, BUDGETS.echarts);
add('TerminalPage', terminal, BUDGETS.terminal);
if (entry && entryCss) {
  const initial = gz(entry) + gz(entryCss);
  rows.push({ label: 'первый экран', ok: initial <= BUDGETS.initial, detail: `${initial} B gzip / бюджет ${BUDGETS.initial} B` });
}

let failed = false;
for (const row of rows) {
  if (!row.ok) failed = true;
  console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${row.label.padEnd(14)} ${row.detail}`);
}
if (failed) {
  console.error('бюджет размера превышен');
  process.exit(1);
}
console.log(`budgets: ${rows.length} проверок — ok`);
