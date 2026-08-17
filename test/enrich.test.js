import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestCommute, commuteOptions, commuteText } from '../src/enrich/commute.js';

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

test('commuteOptions returns both walk and transit when both qualify', () => {
  // ~1.3km out: walk ~21 min (within walkOnlyMaxMin+5), bus a bit quicker.
  const from = { lat: 40.4336176, lng: -3.7103007 };
  const stopTimes = new Map([
    ['S1', { totalToCollegeMin: 15, transfers: 0, legs: [
      { kind: 'ride', line: '2', mode: 'bus', stopsCount: 7, min: 11, waitMin: 4 },
      { kind: 'walk', min: 4 },
    ] }],
  ]);
  const opts = commuteOptions({
    from,
    target,
    nearbyStops: [{ stopId: 'S1', name: 'Blasco de Garay', distMeters: 100 }],
    stopTimes,
    limits,
  });
  assert.equal(opts.length, 2);
  assert.deepEqual(opts.map((o) => o.kind).sort(), ['transit', 'walk']);
  // sorted best-first, and bestCommute still yields the head of the list
  assert.ok(opts[0].totalMin <= opts[1].totalMin);
  assert.equal(bestCommute({ from, target, nearbyStops: [{ stopId: 'S1', name: 'B', distMeters: 100 }], stopTimes, limits }).totalMin, opts[0].totalMin);
});

// ~1.3km from the college: walking this fixture takes 22 min door to door,
// and the 100m-away stop S1 adds 2 min of walking on top of its stop time.
const WALK_22_MIN_FROM = { lat: 40.4336176, lng: -3.7103007 };
const nearStop = [{ stopId: 'S1', name: 'Blasco de Garay', distMeters: 100 }];
const transitTaking = (totalToCollegeMin) =>
  new Map([['S1', { totalToCollegeMin, transfers: 0, legs: [
    { kind: 'ride', line: '2', mode: 'bus', stopsCount: 7, min: 11, waitMin: 6 },
  ] }]]);

test('commuteOptions drops transit that loses badly to walking', () => {
  // Walk 22 min; the bus needs 30 — riding slower than your own feet is noise.
  const opts = commuteOptions({
    from: WALK_22_MIN_FROM,
    target,
    nearbyStops: nearStop,
    stopTimes: transitTaking(28),
    limits,
  });
  assert.deepEqual(opts.map((o) => o.kind), ['walk']);
});

test('commuteOptions keeps transit that only just loses to walking', () => {
  // 3 min slower — still a real choice in rain or with luggage.
  const opts = commuteOptions({
    from: WALK_22_MIN_FROM,
    target,
    nearbyStops: nearStop,
    stopTimes: transitTaking(23),
    limits,
  });
  assert.deepEqual(opts.map((o) => o.kind), ['walk', 'transit']);
  assert.equal(opts[0].totalMin, 22);
  assert.equal(opts[1].totalMin, 25);
});

test('transit-only listing keeps its option however slow', () => {
  // Too far to walk: transit is the primary option and must never be dropped.
  const from = { lat: 40.4200, lng: -3.7050 };
  const stopTimes = new Map([
    ['S1', { totalToCollegeMin: 25, transfers: 0, legs: [{ kind: 'ride', line: '2', mode: 'bus', stopsCount: 9, min: 19 }] }],
  ]);
  const opts = commuteOptions({
    from,
    target,
    nearbyStops: [{ stopId: 'S1', name: 'B', distMeters: 100 }],
    stopTimes,
    limits,
  });
  assert.deepEqual(opts.map((o) => o.kind), ['transit']);
});

test('commuteOptions keeps only the best option per kind', () => {
  const from = { lat: 40.4200, lng: -3.7050 };
  const stopTimes = new Map([
    ['A', { totalToCollegeMin: 25, legs: [{ kind: 'ride', line: 'L1', stopsCount: 5, min: 20 }] }],
    ['B', { totalToCollegeMin: 12, legs: [{ kind: 'ride', line: 'L4', stopsCount: 2, min: 7 }] }],
  ]);
  const opts = commuteOptions({
    from,
    target,
    nearbyStops: [
      { stopId: 'A', name: 'A', distMeters: 100 },
      { stopId: 'B', name: 'B', distMeters: 200 },
    ],
    stopTimes,
    limits,
  });
  // two transit candidates collapse to the faster one; walk is out of range here
  assert.equal(opts.length, 1);
  assert.equal(opts[0].viaStop, 'B');
});

test('commuteOptions returns [] when nothing is within limits', () => {
  const opts = commuteOptions({
    from: { lat: 40.4200, lng: -3.7050 },
    target,
    nearbyStops: [{ stopId: 'S1', name: 'Far', distMeters: 800 }],
    stopTimes: new Map([['S1', { totalToCollegeMin: 10, legs: [] }]]),
    limits,
  });
  assert.deepEqual(opts, []);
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
