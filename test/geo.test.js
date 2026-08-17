import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  walkMinutes,
  haversineMeters,
  circlePolygon,
  unionPolygons,
  simplifyPolygon,
} from '../src/lib/geo.js';

const SOL = { lat: 40.41694, lng: -3.70348 };
const GRAN_VIA = { lat: 40.41989, lng: -3.70177 };

test('walkMinutes: defaults 80 m/min speed, 0.75 detour factor, rounds up', () => {
  assert.equal(walkMinutes(300), 5); // 300 / 60 = 5 exactly
  assert.equal(walkMinutes(301), 6); // rounds up
  assert.equal(walkMinutes(0), 0);
  assert.equal(walkMinutes(600, { speedMetersPerMin: 100, detourFactor: 1 }), 6);
});

test('haversineMeters: Sol to Gran Via ~350m (+/-10%)', () => {
  const d = haversineMeters(SOL, GRAN_VIA);
  assert.ok(d > 315 && d < 385, `distance ${d} within 350 +/- 10%`);
  assert.equal(haversineMeters(SOL, SOL), 0);
  // Symmetric
  assert.ok(Math.abs(d - haversineMeters(GRAN_VIA, SOL)) < 1e-9);
});

test('circlePolygon: closed ring of steps+1 points at the requested radius', () => {
  const radius = 500;
  const steps = 32;
  const ring = circlePolygon(SOL, radius, steps);
  assert.equal(ring.length, steps + 1);
  assert.deepEqual(ring[0], ring[ring.length - 1]);
  for (const [lng, lat] of ring) {
    const d = haversineMeters(SOL, { lat, lng });
    assert.ok(Math.abs(d - radius) < radius * 0.01, `vertex at ${d}m from center`);
  }
});

test('unionPolygons: overlapping circles merge into one polygon', () => {
  const a = circlePolygon(SOL, 400);
  const b = circlePolygon(GRAN_VIA, 400); // centers ~350m apart -> overlap
  const merged = unionPolygons([a, b]);
  assert.equal(merged.length, 1);
  const ring = merged[0];
  assert.deepEqual(ring[0], ring[ring.length - 1]);
  // Union outline is bigger than either input circle alone.
  assert.ok(ring.length > 10);
});

test('unionPolygons: disjoint circles stay separate (MultiPolygon split)', () => {
  const a = circlePolygon(SOL, 100);
  const far = { lat: 40.45, lng: -3.75 }; // several km away
  const b = circlePolygon(far, 100);
  const merged = unionPolygons([a, b]);
  assert.equal(merged.length, 2);
});

test('unionPolygons: single polygon passes through, empty list yields []', () => {
  const a = circlePolygon(SOL, 100);
  assert.equal(unionPolygons([a]).length, 1);
  assert.deepEqual(unionPolygons([]), []);
});

test('simplifyPolygon: reduces vertex count, stays a closed ring', () => {
  const ring = circlePolygon(SOL, 500, 64);
  const simplified = simplifyPolygon(ring, 0.0004);
  assert.ok(simplified.length < ring.length, `${simplified.length} < ${ring.length}`);
  assert.ok(simplified.length >= 4);
  assert.deepEqual(simplified[0], simplified[simplified.length - 1]);
});
