import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/web/server.js';

/* ---------- in-memory fake Mongo ---------- */

function matches(doc, query) {
  return Object.entries(query).every(([key, cond]) => {
    const value = doc[key];
    if (cond !== null && typeof cond === 'object' && '$ne' in cond) return value !== cond.$ne;
    return value === cond;
  });
}

function setPath(doc, dottedKey, value) {
  const parts = dottedKey.split('.');
  let node = doc;
  for (const part of parts.slice(0, -1)) {
    node[part] ??= {};
    node = node[part];
  }
  node[parts.at(-1)] = value;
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

  async updateOne(query, update) {
    const doc = this.docs.find((d) => matches(d, query));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    for (const [key, value] of Object.entries(update.$set ?? {})) setPath(doc, key, value);
    return { matchedCount: 1, modifiedCount: 1 };
  }
}

function fakeDb(collections) {
  return { collection: (name) => collections[name] ?? new FakeCollection() };
}

/* ---------- fixtures ---------- */

const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString();

const LISTINGS = [
  {
    idealistaId: 'slow',
    title: 'Slow commute',
    price: 900,
    commute: { totalMin: 28, text: '28 мин' },
    firstSeen: iso(3 * 24 * 3600 * 1000),
    status: 'active',
  },
  {
    idealistaId: 'nocommute',
    title: 'No commute yet',
    price: 700,
    commute: null,
    firstSeen: iso(1 * 3600 * 1000),
    status: 'active',
  },
  {
    idealistaId: 'fast',
    title: 'Fast commute',
    price: 1500,
    commute: { totalMin: 11, text: '11 мин' },
    firstSeen: iso(2 * 24 * 3600 * 1000),
    status: 'active',
    photos: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg', 'f.jpg'],
    description: 'x'.repeat(500),
  },
  {
    idealistaId: 'gone1',
    title: 'Gone listing',
    price: 100,
    commute: { totalMin: 1 },
    firstSeen: iso(0),
    status: 'gone',
  },
  {
    idealistaId: 'hidden1',
    title: 'Hidden listing',
    price: 200,
    commute: { totalMin: 2 },
    firstSeen: iso(0),
    status: 'active',
    hidden: true,
  },
];

const SEARCHES = [
  {
    key: 'yermo',
    config: {
      idealistaFilters: { operation: 'rent', shortTerm: true, priceMax: 2000, rooms: ['estudio', '1', '2'] },
    },
    polygons: [
      [
        [-3.72, 40.44],
        [-3.7, 40.44],
        [-3.7, 40.46],
        [-3.72, 40.46],
        [-3.72, 40.44],
      ],
    ],
    idealistaUrls: ['https://old.example/url'],
  },
];

/* ---------- server bootstrap ---------- */

let server;
let base;
let db;

before(async () => {
  db = fakeDb({
    listings: new FakeCollection(LISTINGS),
    searches: new FakeCollection(SEARCHES),
  });
  const app = createApp(db);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
});

const getJson = async (path) => (await fetch(base + path)).json();

/* ---------- tests ---------- */

test('GET /api/listings sorts by commute with nulls last, excludes gone and hidden', async () => {
  const listings = await getJson('/api/listings?sort=commute');
  assert.deepEqual(
    listings.map((l) => l.idealistaId),
    ['fast', 'slow', 'nocommute']
  );
});

test('GET /api/listings includeHidden=1 includes hidden listings', async () => {
  const listings = await getJson('/api/listings?sort=commute&includeHidden=1');
  assert.deepEqual(
    listings.map((l) => l.idealistaId),
    ['hidden1', 'fast', 'slow', 'nocommute']
  );
  assert.equal(listings[0].hidden, true);
});

test('GET /api/listings sort=price ascending', async () => {
  const listings = await getJson('/api/listings?sort=price');
  assert.deepEqual(
    listings.map((l) => l.idealistaId),
    ['nocommute', 'slow', 'fast']
  );
});

test('GET /api/listings sort=date newest first', async () => {
  const listings = await getJson('/api/listings?sort=date');
  assert.deepEqual(
    listings.map((l) => l.idealistaId),
    ['nocommute', 'fast', 'slow']
  );
});

test('GET /api/listings caps photos at 4 and description at 300 chars', async () => {
  const listings = await getJson('/api/listings');
  const fast = listings.find((l) => l.idealistaId === 'fast');
  assert.equal(fast.photos.length, 4);
  assert.equal(fast.description.length, 300);
});

test('PATCH /api/listings/:id updates liked and hidden flags', async () => {
  const res = await fetch(`${base}/api/listings/fast`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ liked: true, hidden: true }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, liked: true, hidden: true });

  const stored = await db.collection('listings').findOne({ idealistaId: 'fast' });
  assert.equal(stored.liked, true);
  assert.equal(stored.hidden, true);

  // reset for other assertions' sanity (test order independence)
  await db.collection('listings').updateOne(
    { idealistaId: 'fast' },
    { $set: { liked: false, hidden: false } }
  );
});

test('PATCH /api/listings/:id rejects empty body and unknown id', async () => {
  const empty = await fetch(`${base}/api/listings/fast`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(empty.status, 400);

  const missing = await fetch(`${base}/api/listings/nope`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ liked: true }),
  });
  assert.equal(missing.status, 404);
});

test('GET /api/searches returns key, filters and urls', async () => {
  const searches = await getJson('/api/searches');
  assert.equal(searches.length, 1);
  assert.equal(searches[0].key, 'yermo');
  assert.equal(searches[0].idealistaFilters.priceMax, 2000);
  assert.deepEqual(searches[0].idealistaUrls, ['https://old.example/url']);
});

test('POST /api/searches/:key/filters updates filters and regenerates URLs from polygons', async () => {
  const res = await fetch(`${base}/api/searches/yermo/filters`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ priceMax: 1500, rooms: ['estudio', '2'] }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.idealistaFilters.priceMax, 1500);
  assert.equal(body.idealistaUrls.length, 1);
  const url = body.idealistaUrls[0];
  assert.match(url, /^https:\/\/www\.idealista\.com\/en\/areas\//);
  assert.match(url, /alquiler-temporal/);
  assert.match(url, /precio-hasta_1500/);
  assert.match(url, /estudios/);
  assert.match(url, /de-dos-dormitorios/);
  assert.match(url, /\?shape=%28%28/);

  const stored = await db.collection('searches').findOne({ key: 'yermo' });
  assert.equal(stored.config.idealistaFilters.priceMax, 1500);
  assert.deepEqual(stored.idealistaUrls, body.idealistaUrls);
});

test('POST /api/searches/:key/filters 404s on unknown search', async () => {
  const res = await fetch(`${base}/api/searches/nope/filters`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ priceMax: 1000 }),
  });
  assert.equal(res.status, 404);
});

test('GET /api/i18n serves the ru strings map', async () => {
  const strings = await getJson('/api/i18n');
  assert.equal(strings['filters.rebuild'], 'Пересобрать ссылки');
  assert.equal(strings['list.sort.commute'], 'По времени в пути');
});

test('GET / serves the client index.html', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<title>idealista-view<\/title>/);
  assert.match(html, /app\.js/);
});
