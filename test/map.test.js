import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/web/server.js';

/* ---------- in-memory fake Mongo (same pattern as web.test.js) ---------- */

function matches(doc, query) {
  return Object.entries(query).every(([key, cond]) => {
    const value = doc[key];
    if (cond !== null && typeof cond === 'object' && '$ne' in cond) return value !== cond.$ne;
    return value === cond;
  });
}

class FakeCollection {
  constructor(docs = []) {
    this.docs = docs.map((d) => structuredClone(d));
  }

  find(query = {}) {
    const results = this.docs.filter((d) => matches(d, query)).map((d) => structuredClone(d));
    return { toArray: async () => results };
  }

  async findOne(query = {}) {
    const doc = this.docs.find((d) => matches(d, query));
    return doc ? structuredClone(doc) : null;
  }

  async updateOne() {
    return { matchedCount: 0, modifiedCount: 0 };
  }
}

function fakeDb(collections) {
  return { collection: (name) => collections[name] ?? new FakeCollection() };
}

/* ---------- fixtures ---------- */

const TARGET = { name: 'Colegio Yermo', lat: 40.4410303, lng: -3.7165381 };

const POLYGONS = [
  {
    type: 'Polygon',
    coordinates: [
      [
        [-3.72, 40.44],
        [-3.7, 40.44],
        [-3.7, 40.46],
        [-3.72, 40.46],
        [-3.72, 40.44],
      ],
    ],
  },
];

const WALK_ZONE = {
  coordinates: [
    [
      [-3.73, 40.448],
      [-3.71, 40.448],
      [-3.71, 40.435],
      [-3.73, 40.435],
      [-3.73, 40.448],
    ],
  ],
};

const SEARCHES = [
  {
    key: 'yermo',
    config: { target: TARGET, idealistaFilters: { priceMax: 2000 } },
    polygons: POLYGONS,
    preview: { walkZone: WALK_ZONE, stops: [] },
  },
];

/* ---------- server bootstrap ---------- */

let server;
let base;

function boot(db) {
  const app = createApp(db);
  return new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
}

before(async () => {
  server = await boot(fakeDb({ searches: new FakeCollection(SEARCHES) }));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
});

/* ---------- tests ---------- */

test('GET /api/map-data returns target, polygons and walkZone from the search doc', async () => {
  const res = await fetch(`${base}/api/map-data`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.target, TARGET);
  assert.equal(body.polygons.length, 1);
  assert.equal(body.polygons[0].type, 'Polygon');
  assert.deepEqual(body.walkZone, WALK_ZONE);
});

test('GET /api/map-data defaults walkZone to null when preview is missing', async () => {
  const bare = await boot(
    fakeDb({
      searches: new FakeCollection([{ key: 'x', config: { target: TARGET }, polygons: POLYGONS }]),
    })
  );
  try {
    const body = await (await fetch(`http://127.0.0.1:${bare.address().port}/api/map-data`)).json();
    assert.deepEqual(body.target, TARGET);
    assert.equal(body.walkZone, null);
  } finally {
    bare.close();
  }
});

test('GET /api/map-data 404s when no search is configured', async () => {
  const empty = await boot(fakeDb({}));
  try {
    const res = await fetch(`http://127.0.0.1:${empty.address().port}/api/map-data`);
    assert.equal(res.status, 404);
  } finally {
    empty.close();
  }
});

test('GET /map.html serves the map page with Leaflet and map.js wired in', async () => {
  const res = await fetch(`${base}/map.html`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<title>idealista-view — карта<\/title>/);
  assert.match(html, /leaflet@1\.9\.4/);
  assert.match(html, /map\.js/);
  assert.match(html, /map\.css/);
});

test('GET / topbar links to the map page', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /href="\/map\.html"/);
});
