import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeShape, decodeShape, buildSearchUrl } from '../src/lib/shape.js';

// Reference sample captured from a live idealista draw-on-map search URL.
const REF_ENCODED = '%28%28%7B_%7CuFhyaV%7DP%7DDcEqd%40Xc%7C%40lLiw%40fnAdkAmdAvsA%29%29';
const REF_RAW = '(({_|uFhyaV}P}DcEqd@Xc|@lLiw@fnAdkAmdAvsA))';

test('decodeShape: reference sample decodes to Madrid-area coords', () => {
  const ring = decodeShape(REF_ENCODED);
  assert.ok(ring.length >= 4);
  for (const [lng, lat] of ring) {
    assert.ok(lat > 40 && lat < 41, `lat ${lat} in Madrid range`);
    assert.ok(lng > -4 && lng < -3, `lng ${lng} in Madrid range`);
  }
  // Ring is closed (idealista draws closed polygons).
  assert.deepEqual(ring[0], ring[ring.length - 1]);
});

test('decodeShape: accepts raw, URL-encoded, and unwrapped input identically', () => {
  const fromEncoded = decodeShape(REF_ENCODED);
  const fromRaw = decodeShape(REF_RAW);
  const fromBare = decodeShape(REF_RAW.slice(2, -2));
  assert.deepEqual(fromRaw, fromEncoded);
  assert.deepEqual(fromBare, fromEncoded);
});

test('encodeShape/decodeShape round-trip reproduces the reference string exactly', () => {
  const ring = decodeShape(REF_ENCODED);
  const reEncoded = encodeShape(ring);
  assert.equal(reEncoded, REF_ENCODED);
});

test('encodeShape rejects degenerate input', () => {
  assert.throws(() => encodeShape([[0, 0]]), TypeError);
  assert.throws(() => encodeShape('not a ring'), TypeError);
});

test('buildSearchUrl composes path filters and shape param', () => {
  const url = buildSearchUrl({
    shape: REF_ENCODED,
    filters: {
      operation: 'rent',
      shortTerm: true,
      priceMax: 2000,
      rooms: [1, 2, 0],
      bathsMin: 2,
    },
  });
  assert.equal(
    url,
    'https://www.idealista.com/en/areas/alquiler-viviendas/' +
      'con-alquiler-temporal,precio-hasta_2000,de-un-dormitorio,de-dos-dormitorios,estudios,dos-banos-o-mas/' +
      `?shape=${REF_ENCODED}`,
  );
});

test('buildSearchUrl accepts a coords ring and omits empty filter segment', () => {
  const ring = decodeShape(REF_ENCODED);
  const url = buildSearchUrl({ shape: ring });
  assert.equal(
    url,
    `https://www.idealista.com/en/areas/alquiler-viviendas/?shape=${REF_ENCODED}`,
  );
});

test('buildSearchUrl: sale operation and Spanish locale', () => {
  const url = buildSearchUrl({ shape: REF_RAW, filters: { operation: 'sale' }, locale: '' });
  assert.equal(
    url,
    `https://www.idealista.com/areas/venta-viviendas/?shape=${REF_ENCODED}`,
  );
});

test('buildSearchUrl view:map appends the map-only page segment', () => {
  const url = buildSearchUrl({ shape: REF_RAW, view: 'map' });
  assert.equal(
    url,
    `https://www.idealista.com/en/areas/alquiler-viviendas/mapa-google?shape=${REF_ENCODED}`,
  );
});
