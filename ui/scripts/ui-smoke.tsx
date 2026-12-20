import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusChip } from '../src/components/ui/StatusChip';
import { Stat } from '../src/components/ui/Stat';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../src/components/ui/Table';
import {
  JOURNAL_SCALES,
  isRowActivationKey,
  latestDataMs,
  nextRowIndex,
  timelineWindow,
  verdictDateTime,
} from '../src/pages/journalUtils';

const chip = renderToStaticMarkup(<StatusChip tone="ok" label="Статус" value="разрешено" />);
assert.match(chip, /aria-label="Статус: разрешено"/);
assert.match(chip, /text-allow/);
assert.match(chip, /border-allow\/30/);

const table = renderToStaticMarkup(
  <Table ariaLabel="Проверка таблицы" maxHeight={320} minWidth={620}>
    <TableHead>
      <tr>
        <TableHeaderCell>Агент</TableHeaderCell>
        <TableHeaderCell className="text-right">Вердиктов</TableHeaderCell>
      </tr>
    </TableHead>
    <TableBody>
      <TableRow selected>
        <TableCell>manual</TableCell>
        <TableCell className="text-right">3</TableCell>
      </TableRow>
    </TableBody>
  </Table>,
);
assert.match(table, /<table aria-label="Проверка таблицы"/);
assert.match(table, /style="max-height:320px"/);
assert.match(table, /scope="col"/);
assert.match(table, /aria-selected="true"/);

const focusableRow = renderToStaticMarkup(
  <TableRow selected tabIndex={0} data-verdict-id="vd_test">
    <TableCell>21.10.2026 19:38:00</TableCell>
    <TableCell>momentum-bot</TableCell>
  </TableRow>,
);
assert.match(focusableRow, /tabindex="0"/);
assert.match(focusableRow, /aria-selected="true"/);
assert.match(focusableRow, /data-verdict-id="vd_test"/);

const stat = renderToStaticMarkup(<Stat label="Модули" value="8" unit="из 8" hint="Реестр модулей" />);
assert.match(stat, /Модули/);
assert.match(stat, />8</);
assert.match(stat, /из 8/);
assert.match(stat, /Реестр модулей/);
assert.match(stat, /tabular-nums/);

const latest = latestDataMs([
  { ts: '2026-10-21T19:30:00+03:00' },
  { ts: '2026-10-21T19:38:00+03:00' },
]);
assert.equal(latest, Date.parse('2026-10-21T19:38:00+03:00'));
const window10 = timelineWindow(latest, '10m');
assert.equal(window10.endKey, Math.floor(latest! / 60_000));
assert.equal(window10.start, (window10.endKey! - 9) * 60_000);
assert.match(window10.label, /–| - /);
assert.equal(JOURNAL_SCALES['24h'].size, 3_600_000);

assert.equal(nextRowIndex('ArrowDown', 0, 3), 1);
assert.equal(nextRowIndex('ArrowDown', 2, 3), 2);
assert.equal(nextRowIndex('ArrowUp', 0, 3), 0);
assert.equal(nextRowIndex('Home', 1, 3), 0);
assert.equal(nextRowIndex('End', 1, 3), 2);
assert.equal(nextRowIndex('x', 1, 3), null);
assert.equal(isRowActivationKey('Enter'), true);
assert.equal(isRowActivationKey(' '), true);
assert.equal(isRowActivationKey('ArrowDown'), false);

const when = verdictDateTime('2026-10-21T19:38:00+03:00');
assert.match(when.date, /\.2026$/);
assert.match(when.time, /^\d{2}:\d{2}:\d{2}$/);

console.log('UI smoke: StatusChip, Table, Stat, Journal keys/window — ok');
