import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseCsvLine,
  timeToSec,
  iterateCsv,
  makeBatcher,
  modeForRouteType,
} from '../src/gtfs/load-gtfs.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'gtfs-mini');

async function collect(iter) {
  const rows = [];
  for await (const row of iter) rows.push(row);
  return rows;
}

test('parseCsvLine handles plain, quoted and escaped fields', () => {
  assert.deepEqual(parseCsvLine('a,b,c'), ['a', 'b', 'c']);
  assert.deepEqual(parseCsvLine('a,"b, con coma",c'), ['a', 'b, con coma', 'c']);
  assert.deepEqual(parseCsvLine('a,"say ""hi""",c'), ['a', 'say "hi"', 'c']);
  assert.deepEqual(parseCsvLine('a,,c\r'), ['a', '', 'c']);
});

test('timeToSec parses GTFS times including over-midnight', () => {
  assert.equal(timeToSec('06:05:30'), 6 * 3600 + 5 * 60 + 30);
  assert.equal(timeToSec('25:10:00'), 25 * 3600 + 10 * 60); // 90600, over midnight
  assert.equal(timeToSec('24:00:10'), 24 * 3600 + 10);
  assert.equal(timeToSec(''), null);
  assert.equal(timeToSec(undefined), null);
  assert.equal(timeToSec('garbage'), null);
});

test('modeForRouteType maps GTFS route types', () => {
  assert.equal(modeForRouteType('1'), 'metro');
  assert.equal(modeForRouteType('2'), 'rail');
  assert.equal(modeForRouteType('3'), 'bus');
  assert.equal(modeForRouteType('99'), 'other');
});

test('iterateCsv parses stops.txt fixture with BOM, quotes and coordinates', async () => {
  const rows = await collect(iterateCsv(path.join(fixtures, 'stops.txt')));
  assert.equal(rows.length, 5);
  const moncloa = rows[0];
  assert.equal(moncloa.stop_id, 'par_4_1'); // BOM stripped from header
  assert.equal(moncloa.stop_name, 'MONCLOA, INTERCAMBIADOR'); // quoted comma kept
  assert.equal(Number(moncloa.stop_lat), 40.43498);
  assert.equal(Number(moncloa.stop_lon), -3.71944);
  const arguelles = rows[1];
  assert.equal(arguelles.stop_name, 'ARGÜELLES');
  assert.equal(rows[2].location_type, '1'); // station row present, filterable
});

test('iterateCsv parses stop_times.txt fixture and times convert to seconds', async () => {
  const rows = await collect(iterateCsv(path.join(fixtures, 'stop_times.txt')));
  assert.equal(rows.length, 3);
  assert.equal(timeToSec(rows[0].arrival_time), 21900);
  assert.equal(timeToSec(rows[1].arrival_time), 90600); // 25:10:00 over-midnight
  assert.equal(timeToSec(rows[2].departure_time), 86410); // 24:00:10
  assert.equal(Number(rows[1].stop_sequence), 1);
});

test('makeBatcher flushes in fixed-size batches and counts totals', async () => {
  const batches = [];
  const batcher = makeBatcher(async (batch) => batches.push(batch.slice()), 3);
  for (let i = 0; i < 8; i++) await batcher.push({ i });
  assert.deepEqual(
    batches.map((b) => b.length),
    [3, 3]
  ); // only full batches flushed so far
  const total = await batcher.flush();
  assert.equal(total, 8);
  assert.deepEqual(
    batches.map((b) => b.length),
    [3, 3, 2]
  );
  assert.equal(await batcher.flush(), 8); // idempotent flush, nothing re-sent
  assert.equal(batches.length, 3);
});
