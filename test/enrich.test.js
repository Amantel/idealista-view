import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestCommute, commuteText } from '../src/enrich/commute.js';

const target = { lat: 40.444309, lng: -3.716918 }; // college
const limits = { walkOnlyMaxMin: 20, homeToStopWalkMaxMin: 10, totalMaxMin: 30 };

test('close listing → direct walk wins', () => {
  const from = { lat: 40.4460, lng: -3.7180 }; // ~200m away
  const c = bestCommute({ from, target, nearbyStops: [], stopTimes: new Map(), limits });
  assert.equal(c.kind, 'walk');
  assert.ok(c.totalMin <= 6);
});

test('far listing → transit via nearest stop', () => {
  const from = { lat: 40.4200, lng: -3.7050 }; // ~2.9km — walk ~48min, over limit
  const stopTimes = new Map([
    ['S1', { totalToCollegeMin: 14, transfers: 0, legs: [
      { kind: 'ride', line: 'L4', mode: 'metro', stopsCount: 3, min: 9 },
      { kind: 'walk', min: 5 },
    ] }],
  ]);
  const c = bestCommute({
    from,
    target,
    nearbyStops: [{ stopId: 'S1', name: 'Bilbao', distMeters: 300 }],
    stopTimes,
    limits,
  });
  assert.equal(c.kind, 'transit');
  assert.equal(c.viaStop, 'Bilbao');
  // walk 300m → 5 min (80*0.75=60 m/min) + 14 = 19
  assert.equal(c.totalMin, 19);
});

test('stop beyond home walk limit is skipped', () => {
  const from = { lat: 40.4200, lng: -3.7050 };
  const stopTimes = new Map([['S1', { totalToCollegeMin: 10, legs: [] }]]);
  const c = bestCommute({
    from,
    target,
    nearbyStops: [{ stopId: 'S1', name: 'Far', distMeters: 800 }], // 14 min walk > 10
    stopTimes,
    limits,
  });
  assert.equal(c, null);
});

test('picks cheapest of several options', () => {
  const from = { lat: 40.4200, lng: -3.7050 };
  const stopTimes = new Map([
    ['A', { totalToCollegeMin: 25, legs: [{ kind: 'ride', line: 'L1', stopsCount: 5, min: 20 }, { kind: 'walk', min: 5 }] }],
    ['B', { totalToCollegeMin: 12, legs: [{ kind: 'ride', line: 'L4', stopsCount: 2, min: 7 }, { kind: 'walk', min: 5 }] }],
  ]);
  const c = bestCommute({
    from,
    target,
    nearbyStops: [
      { stopId: 'A', name: 'A', distMeters: 100 },
      { stopId: 'B', name: 'B', distMeters: 200 },
    ],
    stopTimes,
    limits,
  });
  assert.equal(c.viaStop, 'B');
});

test('commuteText renders walk → ride → transfer chain with approx prefix', () => {
  const text = commuteText(
    {
      totalMin: 17,
      legs: [
        { kind: 'walk', min: 6 },
        { kind: 'ride', line: 'L4', stopsCount: 3, min: 7 },
        { kind: 'transfer', atStop: 'X' },
        { kind: 'ride', line: 'L1', stopsCount: 2, min: 4 },
        { kind: 'walk', min: 4 },
      ],
    },
    { approx: true }
  );
  assert.equal(text, '~6 мин пешком → L4 ×3 → пересадка → L1 ×2 → 4 мин пешком = 17 мин');
});
