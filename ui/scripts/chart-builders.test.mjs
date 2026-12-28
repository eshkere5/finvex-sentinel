import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Юнит-проверки построителей option без нового тест-раннера: esbuild собирает
 * чистые функции в один ESM-файл, дальше — обычные assert-ы Node.
 */
const result = await build({
  entryPoints: ['src/components/charts/echarts/builders/index.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  logLevel: 'silent',
});
const dir = mkdtempSync(path.join(tmpdir(), 'finvex-builders-'));
const file = path.join(dir, 'builders.mjs');
writeFileSync(file, result.outputFiles[0].text, 'utf8');
const { buildAgentMoneyOption, buildVerdictTimelineOption, buildBalanceOption, downsample } = await import(pathToFileURL(file).href);

let checks = 0;
const check = (label, fn) => {
  fn();
  checks += 1;
  console.log(`ok ${label}`);
};

const agentSeries = (count, points = 4) => Array.from({ length: count }, (_, a) => ({
  id: `ag-${a}`, name: `Агент ${a + 1}`,
  points: Array.from({ length: points }, (_, i) => ({ t: 1_760_000_000_000 + i * 60_000, v: (a - 1) * i * 10 })),
}));
const moneyOption = (series, extra = {}) => buildAgentMoneyOption({ series, selected: series[0]?.id ?? null, money: v => `${v} USDT`, ariaLabel: 'Результат', ...extra });
const lines = option => option.series.filter(s => s.name);
const labels = option => lines(option).filter(s => s.endLabel.show).map(s => s.name);

check('деньги агентов: пустые данные не падают', () => {
  const option = moneyOption([]);
  assert.equal(lines(option).length, 0);
  assert.equal(option.aria.enabled, true);
});

check('деньги агентов: ноль всегда на шкале и отмечен пунктиром', () => {
  const option = moneyOption([{ id: 'a', name: 'a', points: [{ t: 1, v: 50 }, { t: 2, v: 80 }] }]);
  assert.ok(option.yAxis.min < 0 && option.yAxis.max > 80);
  assert.deepEqual(option.series.filter(s => !s.name).map(s => s.data.map(d => d[1])), [[0, 0]]);
});

check('деньги агентов: из двенадцати подписаны выбранный, лучший и худший', () => {
  const option = moneyOption(agentSeries(12), { selected: 'ag-5' });
  assert.deepEqual(labels(option).sort(), ['Агент 1', 'Агент 12', 'Агент 6']);
  const widths = lines(option).map(s => s.lineStyle.width);
  assert.equal(widths.filter(w => w > 2).length, 1);
  assert.deepEqual(labels(moneyOption(agentSeries(12), { compact: true })), []);
});

check('деньги агентов: близкие подписи не накладываются', () => {
  const option = moneyOption(agentSeries(12).map(s => ({ ...s, points: s.points.map(p => ({ ...p, v: 1 })) })));
  assert.equal(labels(option).length, 1);
});

check('деньги агентов: простой процесса рисуется разрывом', () => {
  const [s] = agentSeries(1, 6);
  s.points[5].t += 3_600_000;
  const data = lines(moneyOption([s]))[0].data;
  assert.equal(data.filter(d => d[1] === null).length, 1);
  assert.equal(data.length, 7);
});

check('деньги агентов: подсказка перечисляет агентов по убыванию и не пропускает разметку из имени', () => {
  const series = agentSeries(3);
  series[2].name = '<b>x</b>';
  const option = moneyOption(series);
  const html = option.tooltip.formatter([{ value: [series[0].points[3].t, 0] }]);
  assert.ok(html.indexOf('&lt;b&gt;x') < html.indexOf('Агент 2') && html.indexOf('Агент 2') < html.indexOf('Агент 1'));
  assert.ok(!html.includes('<b>'));
});

check('downsample: больше 2000 точек прореживается, последняя сохраняется', () => {
  const points = Array.from({ length: 5000 }, (_, i) => ({ t: i, v: i }));
  const out = downsample(points);
  assert.equal(out.length, 2000);
  assert.equal(out[out.length - 1].t, 4999);
});

const buckets = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({
  minKey: 1_760_000_000 + i * 60,
  label: `1${String(i % 10)}:0${i % 6}`,
  allow: 1,
  revise: 0,
  deny: 0,
  needs: 0,
  ...extra,
}));

check('решения: пустые интервалы — серий нет, aria включена', () => {
  const option = buildVerdictTimelineOption({ buckets: [], zoom: 'full', compact: false });
  assert.equal(option.series.length, 0);
  assert.equal(option.aria.enabled, true);
});

check('решения: одна серия и stack', () => {
  const option = buildVerdictTimelineOption({ buckets: buckets(3), zoom: 'inside', compact: false });
  assert.equal(option.series.length, 1);
  assert.equal(option.series[0].stack, 'verdicts');
  assert.equal(option.series[0].data[0].value, 1);
});

check('решения: «Нужно согласование» появляется только при данных', () => {
  const without = buildVerdictTimelineOption({ buckets: buckets(2), zoom: 'inside', compact: false });
  assert.equal(without.series.length, 1);
  const withNeeds = buildVerdictTimelineOption({ buckets: buckets(2, { needs: 1 }), zoom: 'inside', compact: false });
  assert.equal(withNeeds.series.length, 2);
  assert.equal(withNeeds.series[1].name, 'Нужно согласование');
});

check('решения: скругление только у верхней серии', () => {
  const option = buildVerdictTimelineOption({ buckets: [{ ...buckets(1)[0], allow: 1, needs: 2 }], zoom: 'inside', compact: false });
  const allow = option.series.find(s => s.name === 'Разрешено');
  const needs = option.series.find(s => s.name === 'Нужно согласование');
  assert.equal(allow.data[0].itemStyle, undefined);
  assert.deepEqual(needs.data[0].itemStyle.borderRadius, [3, 3, 0, 0]);
});

check('решения: slider только на десктопе и при 30+ интервалах', () => {
  const few = buildVerdictTimelineOption({ buckets: buckets(24), zoom: 'full', compact: false });
  const many = buildVerdictTimelineOption({ buckets: buckets(36), zoom: 'full', compact: false });
  const mobile = buildVerdictTimelineOption({ buckets: buckets(36), zoom: 'inside', compact: true });
  assert.equal(few.dataZoom.length, 1);
  assert.equal(many.dataZoom.length, 2);
  assert.equal(many.dataZoom[1].type, 'slider');
  assert.equal(mobile.dataZoom.length, 1);
  assert.equal(mobile.dataZoom[0].type, 'inside');
});

check('решения: подсказка сортирует значения и экранирует подпись', () => {
  const options = buckets(1, { allow: 1, needs: 2, deny: 3 });
  const option = buildVerdictTimelineOption({ buckets: options, zoom: 'inside', compact: false });
  const html = option.tooltip.formatter([{ dataIndex: 0 }]);
  assert.ok(html.indexOf('Отклонено') < html.indexOf('Нужно согласование'));
  assert.ok(html.indexOf('Нужно согласование') < html.indexOf('Разрешено'));
  assert.ok(html.includes('всего 6'));
});

check('решения: порядок интервалов сохраняется и через полночь', () => {
  const overnight = [
    { minKey: 0, label: '23:55', allow: 1, revise: 0, deny: 0, needs: 0 },
    { minKey: 1, label: '00:00', allow: 0, revise: 1, deny: 0, needs: 0 },
    { minKey: 2, label: '00:05', allow: 0, revise: 0, deny: 1, needs: 0 },
  ];
  const option = buildVerdictTimelineOption({ buckets: overnight, zoom: 'inside', compact: true });
  assert.deepEqual(option.xAxis.data, ['23:55', '00:00', '00:05']);
});

const balanceBuckets = [
  { minKey: 0, label: '14:45', allow: 2, revise: 0, deny: 0, needs: 0 },
  { minKey: 1, label: '14:50', allow: 0, revise: 1, deny: 1, needs: 1 },
  { minKey: 2, label: '14:55', allow: 1, revise: 0, deny: 0, needs: 0 },
];

check('допуск/барьеры: две линии и две средние', () => {
  const option = buildBalanceOption({ buckets: balanceBuckets });
  assert.equal(option.series.length, 4);
  assert.equal(option.series[0].name, 'допуск');
  assert.equal(option.series[1].name, 'барьеры');
  assert.deepEqual(option.series[0].data.map(d => d.value), [2, 0, 1]);
  assert.deepEqual(option.series[1].data.map(d => d.value), [0, 3, 0]);
  assert.ok(Math.abs(option.series[2].data[0] - 1) < 1e-9);
  assert.equal(option.series[2].lineStyle.type.join(','), '2,5');
});

check('допуск/барьеры: метка максимума только у максимума', () => {
  const option = buildBalanceOption({ buckets: balanceBuckets });
  const allow = option.series[0].data;
  assert.equal(allow[0].label.show, true);
  assert.equal(allow[0].label.formatter, '2');
  assert.equal(allow[2].label.show, false);
});

check('допуск/барьеры: равные итоги — одна подпись у конца', () => {
  const option = buildBalanceOption({
    buckets: [
      { minKey: 0, label: '10:00', allow: 1, revise: 0, deny: 0, needs: 0 },
      { minKey: 1, label: '10:05', allow: 1, revise: 1, deny: 0, needs: 0 },
    ],
  });
  assert.equal(option.series[0].endLabel.show, true);
  assert.equal(option.series[1].endLabel.show, false);
  assert.match(option.series[0].endLabel.formatter, /барьеры 1/);
});

check('допуск/барьеры: разные итоги — две подписи, на 390 выключены', () => {
  const buckets = [
    { minKey: 0, label: '10:00', allow: 3, revise: 0, deny: 0, needs: 0 },
    { minKey: 1, label: '10:05', allow: 1, revise: 0, deny: 0, needs: 0 },
  ];
  const wide = buildBalanceOption({ buckets });
  assert.equal(wide.series[0].endLabel.show, true);
  assert.equal(wide.series[1].endLabel.show, true);
  const compact = buildBalanceOption({ buckets, compact: true });
  assert.equal(compact.series.every(s => s.endLabel.show === false), true);
});

check('допуск/барьеры: подсказка сортирует и считает итог', () => {
  const option = buildBalanceOption({ buckets: balanceBuckets });
  const html = option.tooltip.formatter([{ dataIndex: 1 }]);
  assert.ok(html.includes('всего 3'));
  assert.ok(html.indexOf('Доработать') < html.indexOf('Нужно согласование'));
});

console.log(`chart builders: ${checks} checks — ok`);
