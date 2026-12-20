import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Юнит-проверки модели маркеров терминала: стрелки, группировка, худший статус. */
const result = await build({
  entryPoints: ['src/components/terminal/markerModel.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  logLevel: 'silent',
});
const dir = mkdtempSync(path.join(tmpdir(), 'finvex-markers-'));
const file = path.join(dir, 'markers.mjs');
writeFileSync(file, result.outputFiles[0].text, 'utf8');
const { groupMarkers, clusterMarkers, markerShape, countByDecision, worstDecision } = await import(pathToFileURL(file).href);

let checks = 0;
const check = (label, fn) => { fn(); checks += 1; console.log(`ok ${label}`); };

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

console.log(`terminal markers: ${checks} checks — ok`);
