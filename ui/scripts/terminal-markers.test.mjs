import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Юнит-проверки модели маркеров терминала: стрелки, группировка, худший статус. */
const result = await build({
  stdin: {
    contents: `
      export * from './src/components/terminal/markerModel.ts';
      export { prepareBand } from './src/components/terminal/forecastBand.ts';
      export * from './src/lib/terminalSeries.ts';
      export * from './src/lib/decisionOutcome.ts';
      export * from './src/lib/deals.ts';
      export * from './src/lib/marketVenues.ts';
      export { priceDigits } from './src/lib/theme.ts';
      export * from './src/store/useTerminalStore.ts';
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  logLevel: 'silent',
});
const dir = mkdtempSync(path.join(tmpdir(), 'finvex-markers-'));
const file = path.join(dir, 'markers.mjs');
writeFileSync(file, result.outputFiles[0].text, 'utf8');
const {
  decisionOutcomes, percentTicks, placeDeals, dealText, dealRange,
  groupMarkers, clusterMarkers, markerShape, countByDecision, worstDecision, prepareBand,
  normalizeBars, parseIsoSec, simpleAverage, barStats, useTerminalStore, priceDigits, symbolOnVenue, typedVenue,
} = await import(pathToFileURL(file).href);

let checks = 0;
const check = (label, fn) => { fn(); checks += 1; console.log(`ok ${label}`); };

const cutoff = Date.parse('2026-10-21T11:00:00Z') / 1000;
const zone = {
  symbol:'SBER', status:'ok', timeframe:'1h', last:100, as_of:'2026-10-21T11:00:00Z',
  future_timestamps:['2026-10-21T12:00:00Z', '2026-10-21T13:00:00Z'],
  quantiles:{q10:[99,98], q50:[100,101], q90:[101,103]}, paths:[[100,99,101],[100,NaN,100]],
};
const project = (changes = {}, end = cutoff) => prepareBand({...zone,...changes},'SBER','1h',end);
check('демосессия: только точное совпадение источника, цены и закрытия бара', () => {
  const demo = {...zone, stale:true, source:'demo', last:100.00004};
  const replay = (close, end = cutoff) => prepareBand(demo,'SBER','1h',end,close);
  assert.equal(replay(100).demo,true);
  assert.equal(replay(undefined),null);
  assert.equal(replay(100,cutoff - 3600),null);
  assert.equal(replay(101),null);
  assert.equal(prepareBand({...zone,source:'moex_iss'},'SBER','1h',cutoff,100),null);
  assert.equal(prepareBand({...demo,source:'moex_iss'},'SBER','1h',cutoff),null);
});
check('прогноз: привязка к базовой цене и отбраковка нечисловых путей', () => {
  const result = project();
  assert.equal(result.extra, 2);
  assert.equal(result.plot[0].mid, 100);
  assert.deepEqual(result.paths, [[100,99,101]]);
  assert.equal(project({paths:[]}).points.length, 2);
});
check('прогноз: никакого наложения на прошлые свечи', () => {
  const next = project({}, cutoff + 3600);
  assert.deepEqual(next.paths, [[101]]);
  assert.equal(next.plot[0].time, cutoff + 7200);
  assert.equal(project({}, cutoff + 7200), null);
});
check('прогноз: несовместимые, устаревшие и неполные данные не рисуются', () => {
  for (const bad of [{stale:true},{symbol:'GAZP'},{timeframe:'1d'}, {last:NaN}, {quantiles:null},
    {future_timestamps:zone.future_timestamps.slice().reverse()}, {quantiles:{...zone.quantiles,q10:[104,100]}}]) {
    assert.equal(project(bad),null);
  }
});

check('покупка — стрелка вверх под баром, продажа — вниз над баром', () => {
  assert.deepEqual(markerShape('buy'), { shape: 'arrowUp', position: 'belowBar' });
  assert.deepEqual(markerShape('sell'), { shape: 'arrowDown', position: 'aboveBar' });
});

check('покупка и продажа на одном баре не смешиваются в одну группу', () => {
  const groups = groupMarkers([
    { bar: 1, side: 'buy', decision: 'allow' },
    { bar: 1, side: 'sell', decision: 'deny' },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map(g => g.side).sort(), ['buy', 'sell']);
});

check('один бар и сторона — одна группа, статус худший', () => {
  const groups = groupMarkers([
    { bar: 2, side: 'buy', decision: 'allow' },
    { bar: 2, side: 'buy', decision: 'needs_approval' },
    { bar: 2, side: 'buy', decision: 'revise' },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items.length, 3);
  assert.equal(groups[0].worst, 'needs_approval');
});

check('deny важнее needs_approval и allow', () => {
  assert.equal(worstDecision([{ decision: 'allow' }, { decision: 'needs_approval' }, { decision: 'deny' }]), 'deny');
  assert.equal(worstDecision([{ decision: 'allow' }, { decision: 'revise' }]), 'revise');
  assert.equal(worstDecision([{ decision: 'allow' }]), 'allow');
});

check('группы сортируются по бару, затем по стороне', () => {
  const groups = groupMarkers([
    { bar: 5, side: 'sell', decision: 'allow' },
    { bar: 3, side: 'sell', decision: 'allow' },
    { bar: 3, side: 'buy', decision: 'allow' },
  ]);
  assert.deepEqual(groups.map(g => `${g.bar}:${g.side}`), ['3:buy', '3:sell', '5:sell']);
});

check('счётчики по статусам', () => {
  assert.deepEqual(countByDecision([
    { decision: 'allow' }, { decision: 'allow' }, { decision: 'revise' }, { decision: 'needs_approval' },
  ]), { allow: 2, revise: 1, deny: 0, needs_approval: 1 });
});

check('плотный масштаб: соседние бары склеиваются в кластер', () => {
  const groups = clusterMarkers([
    { bar: 1, side: 'buy', decision: 'allow' },
    { bar: 2, side: 'buy', decision: 'revise' },
    { bar: 10, side: 'buy', decision: 'deny' },
    { bar: 10, side: 'sell', decision: 'allow' },
  ], 3);
  assert.deepEqual(groups.map(g => `${g.bar}:${g.side}:${g.items.length}`), ['2:buy:2', '10:buy:1', '10:sell:1']);
  assert.equal(groups[0].worst, 'revise');
});

check('широкий масштаб: каждый бар отдельной группой', () => {
  const groups = clusterMarkers([
    { bar: 1, side: 'buy', decision: 'allow' },
    { bar: 2, side: 'buy', decision: 'allow' },
  ], 1);
  assert.equal(groups.length, 2);
});

const bars = [10, 20, 30, 40, 50].map((c, i) => ({ t: i, o: c, h: c + 2, l: c - 1, c }));

check('окна SMA выровнены по закрытию без заглядывания вперёд', () => {
  assert.deepEqual(simpleAverage(bars, 3), [null, null, 20, 30, 40]);
  assert.deepEqual(simpleAverage(bars, 6), Array(5).fill(null));
  assert.deepEqual(simpleAverage(bars, 1), bars.map(b => b.c));
  assert.throws(() => simpleAverage(bars, 0), RangeError);
});

check('видимое окно учитывает границы, экстремумы и доходность по закрытиям', () => {
  const stats = barStats(bars, 0.2, 3.4);
  assert.equal(stats.count, 3);
  assert.deepEqual([stats.firstTime, stats.lastTime], [1, 3]);
  assert.equal(stats.high, 42);
  assert.equal(stats.low, 19);
  assert.equal(stats.change, 100);
  assert.equal(stats.position, 21 / 23 * 100);
  assert.equal(barStats(bars, -8, 12).count, bars.length);
  assert.equal(barStats(bars, -3, -0.01), null);
  assert.equal(barStats(bars, 4.1, 7), null);
  assert.equal(barStats([]), null);
});

check('плоская серия и нулевая база не дают бесконечности', () => {
  const flat = barStats([{ t: 0, o: 0, h: 0, l: 0, c: 0 }]);
  assert.equal(flat.position, null);
  assert.equal(flat.change, null);
});

check('время ISS и криптоисточников не зависит от часового пояса браузера', () => {
  const utc = Date.UTC(2026, 0, 1, 8) / 1000;
  assert.equal(parseIsoSec('2026-01-01T11:00', 'moex_iss'), utc);
  assert.equal(parseIsoSec('2026-01-01T08:00Z', 'moex_iss'), utc);
  assert.equal(parseIsoSec('2026-01-01T08:00', 'ccxt'), utc);
  assert.equal(parseIsoSec('2026-01-01T10:00+02:00', 'bybit_public'), utc);
});

check('серия строго упорядочена, последняя корректная запись заменяет дубль', () => {
  const normalized = normalizeBars({ source: 'demo', candles: [
    ['2026-01-02T00:00Z', 10, 12, 9, 11], ['bad', 1, 1, 1, 1],
    ['2026-01-01T00:00Z', 9, 10, 7, 8], ['2026-01-02T03:00+03:00', 10, 13, 9, 12],
    ['2026-01-02T00:00Z', 10, 11, 9, 12], ['2026-01-03T00:00Z', 0, NaN, 0, 0],
  ] });
  assert.deepEqual(normalized.map(b => b.c), [8, 12]);
});

check('сбой обновления сохраняет последний график до смены инструмента', () => {
  const state = useTerminalStore.getState;
  const sample = { symbol: 'SBER', source: 'demo', candles: [['2026-01-01T12:00Z', 11, 12, 10, 11]] };
  state().setAsset(sample, null);
  const candles = state().candles;
  for (const bad of [null, { ...sample, candles: [] }, { ...sample, candles: [['bad', 0, 0, 0, 0]] }]) {
    state().setAsset(bad, null);
    assert.equal(state().assetStatus, 'ready');
    assert.ok(state().assetError);
    assert.equal(state().candles, candles);
  }
  state().setAsset(sample, null);
  assert.equal(state().assetError, null);
  state().setAsset({ ...sample, source: 'moex_iss', synthetic: false }, null);
  state().setAsset({ ...sample, synthetic: true }, null);
  assert.equal(state().asset.source, 'moex_iss');
  assert.ok(state().assetError);
  state().setSymbol('SBER', 'bybit');
  assert.equal(state().exchange, 'bybit');
  assert.equal(state().candles.length, 0);
  assert.equal(state().asset, null);
  state().setAsset(null, 'сбой источника');
  assert.equal(state().assetStatus, 'error');
});

check('выбор площадки сохраняет пару или предлагает совместимый тикер', () => {
  assert.equal(symbolOnVenue('BTCUSDT', 'binance'), 'BTCUSDT');
  assert.equal(symbolOnVenue('ETHUSDC', 'bybit'), 'ETHUSDC');
  assert.equal(symbolOnVenue('SBER', 'kraken'), 'XBTUSD');
  assert.equal(symbolOnVenue('XBTUSD', 'moex'), 'SBER');
  assert.equal(typedVenue('ETHUSDT', 'binance'), 'binance');
  assert.equal(typedVenue('ETHUSD', 'bybit'), 'kraken');
});

check('мелкие спотовые цены не округляются до нуля', () => {
  for (const n of [0.00000017, 0.0000042, 0.1]) assert.ok(Number(n.toFixed(priceDigits(n))) > 0);
  assert.equal(priceDigits(123.45), 2);
});

check('цена после решений: сторона сделки, полный отрезок, только закрытая свеча', () => {
  const t0 = Date.parse('2026-01-01T00:00:00Z') / 1000;
  const bars = [100, 110, 121, 100, 90].map((c, i) => ({ t: t0 + i * 3600, o: c, h: c, l: c, c }));
  const ts = h => new Date((t0 + h * 3600) * 1000).toISOString();
  const rows = decisionOutcomes([
    { ts: ts(1), side: 'buy', decision: 'allow' },
    { ts: ts(1.5), side: 'sell', decision: 'deny' },
    { ts: ts(4), side: 'buy', decision: 'deny' },
    { ts: ts(0.5), side: 'buy', decision: 'allow' },
  ], bars, 2);
  assert.deepEqual(rows.map(r => [r.decision, r.count]), [['allow', 1], ['deny', 1]]);
  assert.ok(Math.abs(rows[0].path[2] - 21) < 1e-9 && Math.abs(rows[1].path[2] + 21) < 1e-9);
  assert.ok(rows.every(r => r.path.length === 3 && r.path[0] === 0));
  assert.deepEqual(decisionOutcomes([{ ts: ts(40), side: 'buy', decision: 'allow' }], bars, 1), []);
  assert.deepEqual(decisionOutcomes([{ ts: ts(1), side: 'buy', decision: 'allow' }], bars, 2, t0 + 2.5 * 3600), []);
  const gap = [bars[0], { ...bars[1], t: t0 + 10 * 3600 }];
  assert.deepEqual(decisionOutcomes([{ ts: ts(1), side: 'buy', decision: 'allow' }], gap, 10)[0].path.slice(8).map(Math.round), [0, 0, 10]);
});

check('шкала цены после решений: ноль внутри, края не обрезаны', () => {
  for (const v of [[0, 1.36], [-2.43, 0.13], [0.001], [-0.4, 4.65], [0]]) {
    const t = percentTicks(v);
    assert.ok(t.includes(0) && t[0] <= Math.min(0, ...v) && t.at(-1) >= Math.max(0, ...v) && t.length <= 7, String(t));
  }
});

check('сделки агентов: место на оси и итог словами', () => {
  const t0 = Date.parse('2026-12-27T10:00:00Z') / 1000;
  const bars = [0, 1, 2].map(i => ({ t: t0 + i * 3600, o: 1, h: 1, l: 1, c: 1 }));
  const iso = h => new Date((t0 + h * 3600) * 1000).toISOString();
  const deal = more => ({ id: 'a', ts: iso(0.5), decision: 'allow', entry: 1, opened_at: iso(0.5), closed_at: iso(1.25), until: iso(4), status: 'take', result: 0.0123, ...more });
  const [done] = placeDeals([deal()], bars);
  assert.deepEqual([done.from, done.to, done.passed, done.live], [0.5, 1.25, true, false]);
  const [open] = placeDeals([deal({ status: 'open', closed_at: iso(2), decision: 'deny' })], bars);
  assert.deepEqual([open.to, open.passed, open.live], [4, false, true]);
  assert.equal(placeDeals([deal({ entry: null }), deal({ opened_at: iso(-1) })], bars).length, 0);
  assert.equal(placeDeals([deal()], bars.slice(0, 1)).length, 0);
  const scale = [{ h: 110, l: 100 }, { h: 108, l: 102 }, { h: 109, l: 101 }];
  const live = more => placeDeals([deal({ status: 'open', stop: 98, take: 113, ...more })], bars);
  assert.deepEqual(dealRange(live(), scale, 0, 2), { minValue: 98, maxValue: 113 });
  assert.deepEqual(dealRange(live({ take: 150 }), scale, 0, 2), { minValue: 98, maxValue: 110 });
  assert.equal(dealRange(live({ decision: 'deny' }), scale, 0, 2), null);
  assert.equal(dealRange([done], scale, 0, 2), null);
  assert.equal(dealText(deal()).replace(',', '.'), 'цель +1.23%');
  assert.equal(dealText(deal({ decision: 'deny', status: 'stop', result: -0.01 })).replace(',', '.'), 'без отказа: стоп −1.00%');
  assert.equal(dealText(deal({ status: 'not_filled', result: 0 })), 'не исполнена');
  assert.equal(dealText(deal({ status: 'unknown', result: null })), '');
});

console.log(`terminal markers and series: ${checks} checks — ok`);
