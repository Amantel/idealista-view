import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStopCollegeTimes, buildFootTransfers } from '../src/zones/raptor.js';

// Synthetic network:
//   Line A (metro): a1 → a2 → a3 → C (college stop), 3 min per segment
//   Line B (bus):   b1 → b2 → a2 (crosses line A at a2), 4 min per segment
const patterns = [
  { routeId: 'A', shortName: 'L1', mode: 'metro', stops: ['a1', 'a2', 'a3', 'C'], segMin: [3, 3, 3] },
  { routeId: 'B', shortName: '147', mode: 'bus', stops: ['b1', 'b2', 'a2'], segMin: [4, 4] },
];
const collegeStops = new Map([['C', 5]]); // 5 min walk C → college

test('direct ride: a1 reaches college in ride 9 + walk 5', () => {
  const best = computeStopCollegeTimes({ patterns, collegeStops, transferPenaltyMin: 4 });
  const a1 = best.get('a1');
  assert.equal(a1.transfers, 0);
  assert.equal(a1.rideMin, 9);
  assert.equal(a1.totalToCollegeMin, 14);
  assert.equal(a1.legs[0].line, 'L1');
  assert.equal(a1.legs[0].stopsCount, 3);
});

test('one transfer: b1 rides B to a2, transfers to A', () => {
  const best = computeStopCollegeTimes({ patterns, collegeStops, transferPenaltyMin: 4 });
  const b1 = best.get('b1');
  assert.equal(b1.transfers, 1);
  // ride B 8 + penalty 4 + (A from a2: ride 6 + walk 5) = 23
  assert.equal(b1.totalToCollegeMin, 23);
  assert.equal(b1.legs[0].line, '147');
  assert.equal(b1.legs.at(-1).kind, 'walk');
  assert.ok(b1.legs.some((l) => l.kind === 'transfer'));
});

test('maxTransfers 0 leaves b1 unreached', () => {
  const best = computeStopCollegeTimes({ patterns, collegeStops, maxTransfers: 0 });
  assert.equal(best.get('b1'), undefined);
  assert.ok(best.get('a1'));
});

test('no same-route double boarding counted as transfer', () => {
  const best = computeStopCollegeTimes({ patterns, collegeStops });
  const a1 = best.get('a1');
  assert.equal(a1.transfers, 0);
});

test('pruneMin cuts hopeless stops', () => {
  const best = computeStopCollegeTimes({ patterns, collegeStops, pruneMin: 10 });
  assert.equal(best.get('a1'), undefined); // 14 > 10
  assert.ok(best.get('a3')); // 3 + 5 = 8 ≤ 10
});

test('headway-derived wait replaces the flat per-mode constant', () => {
  // 12-min headway → 6-min wait, instead of the mode constant (3).
  const withHeadway = [{ ...patterns[0], headwayMin: 12 }];
  const best = computeStopCollegeTimes({
    patterns: withHeadway,
    collegeStops,
    boardingWaitMin: { metro: 3 },
  });
  const a1 = best.get('a1');
  assert.equal(a1.totalToCollegeMin, 20); // ride 9 + walk 5 + wait 6
  assert.equal(a1.legs[0].waitMin, 6);
  assert.equal(a1.legs[0].headwayMin, 12);
});

test('boarding wait is capped for rare lines', () => {
  // 40-min headway would imply a 20-min wait; cap holds it at 8.
  const rare = [{ ...patterns[0], headwayMin: 40 }];
  const best = computeStopCollegeTimes({
    patterns: rare,
    collegeStops,
    maxBoardingWaitMin: 8,
    pruneMin: 60,
  });
  assert.equal(best.get('a1').legs[0].waitMin, 8);
  assert.equal(best.get('a1').totalToCollegeMin, 22); // 9 + 5 + 8
});

test('routes without headway evidence fall back to the mode constant', () => {
  const best = computeStopCollegeTimes({
    patterns, // no headwayMin at all
    collegeStops,
    boardingWaitMin: { metro: 3, bus: 6 },
  });
  const a1 = best.get('a1');
  assert.equal(a1.legs[0].waitMin, 3);
  assert.equal(a1.legs[0].headwayMin, null);
  assert.equal(a1.totalToCollegeMin, 17); // ride 9 + walk 5 + metro wait 3
});

test('rail headway is applied like any other mode', () => {
  const rail = [{ routeId: 'R', shortName: 'C1', mode: 'rail', stops: ['r1', 'C'], segMin: [10], headwayMin: 15 }];
  const best = computeStopCollegeTimes({
    patterns: rail,
    collegeStops,
    boardingWaitMin: { rail: 8 },
    pruneMin: 60,
  });
  const r1 = best.get('r1');
  assert.equal(r1.legs[0].waitMin, 7.5); // 15/2, under the cap — not the flat 8
  assert.equal(r1.totalToCollegeMin, 22.5); // ride 10 + walk 5 + wait 7.5
});

test('per-pattern headways make waits differ between routes', () => {
  const mixed = [
    { ...patterns[0], headwayMin: 4 }, // metro every 4 min → 2-min wait
    { ...patterns[1], headwayMin: 20 }, // bus every 20 min → 8 (capped)
  ];
  const best = computeStopCollegeTimes({ patterns: mixed, collegeStops, transferPenaltyMin: 4, pruneMin: 60 });
  assert.equal(best.get('a1').legs[0].waitMin, 2);
  assert.equal(best.get('b1').legs[0].waitMin, 8);
});

test('buildFootTransfers links stops within 150m only', () => {
  const stops = [
    { stopId: 's1', loc: { type: 'Point', coordinates: [-3.7, 40.44] } },
    { stopId: 's2', loc: { type: 'Point', coordinates: [-3.7008, 40.44] } }, // ~68m
    { stopId: 's3', loc: { type: 'Point', coordinates: [-3.71, 40.44] } }, // ~850m
  ];
  const ft = buildFootTransfers(stops);
  assert.ok(ft.get('s1').some((n) => n.stopId === 's2'));
  assert.ok(!(ft.get('s1') || []).some((n) => n.stopId === 's3'));
});

test('foot transfer enables cross-network change', () => {
  // Line B ends at bX which is 80m from a2 (not the same stop id)
  const patterns2 = [
    patterns[0],
    { routeId: 'B', shortName: '147', mode: 'bus', stops: ['b1', 'bX'], segMin: [4] },
  ];
  const stops = [
    { stopId: 'a2', loc: { type: 'Point', coordinates: [-3.7, 40.44] } },
    { stopId: 'bX', loc: { type: 'Point', coordinates: [-3.7008, 40.44] } },
  ];
  const ft = buildFootTransfers(stops);
  const best = computeStopCollegeTimes({
    patterns: patterns2,
    collegeStops,
    footTransfers: ft,
    transferPenaltyMin: 4,
  });
  const b1 = best.get('b1');
  assert.equal(b1.transfers, 1);
  assert.ok(b1.totalToCollegeMin > 4 + 4 + 6 + 5); // ride B + penalty + A-ride + walk, plus foot min
});
