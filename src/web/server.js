/**
 * Web viewer (:3333): enriched listing list + filter panel.
 * Structured as createApp(db) for testability; listen guard at the bottom.
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { loadConfig } from '../lib/config.js';
import { getDb } from '../lib/mongo.js';
import { getStrings } from '../lib/i18n.js';
import { buildSearchUrl } from '../lib/shape.js';
import { reviewOne, loadProfile, saveProfile } from '../ai/review.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');

const SORTS = new Set(['commute', 'price', 'date']);

/** Pick the API-exposed fields; photos capped at 4, description at 300 chars. */
function trimListing(doc) {
  return {
    idealistaId: doc.idealistaId,
    url: doc.url ?? null,
    title: doc.title ?? null,
    price: doc.price ?? null,
    features: doc.features ?? [],
    photos: (doc.photos ?? []).slice(0, 4),
    description: (doc.description ?? '').replace(/^class="comment">\s*/, '').slice(0, 300),
    locPrecision: doc.locPrecision ?? null,
    loc: doc.loc ?? null,
    commute: doc.commute ?? null,
    ai: doc.ai ?? null,
    firstSeen: doc.firstSeen ?? null,
    status: doc.status ?? null,
    liked: doc.liked === true,
    hidden: doc.hidden === true,
  };
}

function sortListings(docs, sort) {
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Infinity);
  const time = (v) => {
    const t = v instanceof Date ? v.getTime() : Date.parse(v);
    return Number.isFinite(t) ? t : -Infinity; // unknown dates last on desc sort
  };
  if (sort === 'price') {
    docs.sort((a, b) => num(a.price) - num(b.price));
  } else if (sort === 'date') {
    docs.sort((a, b) => time(b.firstSeen) - time(a.firstSeen));
  } else {
    // commute: totalMin asc, nulls last
    docs.sort((a, b) => num(a.commute?.totalMin) - num(b.commute?.totalMin));
  }
  return docs;
}

/**
 * Normalize stored/user filter values to buildSearchUrl's contract:
 * rooms 'estudio'/'studio'/'0' → 0, numeric strings → numbers.
 */
function toUrlFilters(filters) {
  const out = { ...filters };
  if (Array.isArray(filters.rooms)) {
    out.rooms = [...new Set(filters.rooms.map((r) => {
      if (r === 'estudio' || r === 'studio' || r === 0 || r === '0') return 0;
      const n = Number(r);
      if (!Number.isInteger(n) || n < 0 || n > 4) {
        throw new RangeError(`unknown rooms value: ${r}`);
      }
      return n;
    }))];
  }
  return out;
}

/**
 * Extract polygon outer rings ([lng,lat] pairs) from whatever the zone
 * builder stored: bare rings, GeoJSON Polygon/MultiPolygon, Feature(s).
 */
function polygonRings(polygons) {
  const rings = [];
  const walk = (p) => {
    if (!p) return;
    if (Array.isArray(p)) {
      // bare ring: [[lng,lat],...]
      if (Array.isArray(p[0]) && typeof p[0][0] === 'number') rings.push(p);
      else p.forEach(walk);
    } else if (p.type === 'FeatureCollection') {
      (p.features ?? []).forEach(walk);
    } else if (p.type === 'Feature') {
      walk(p.geometry);
    } else if (p.type === 'Polygon') {
      rings.push(p.coordinates[0]);
    } else if (p.type === 'MultiPolygon') {
      for (const poly of p.coordinates) rings.push(poly[0]);
    }
  };
  walk(polygons);
  return rings;
}

export function createApp(db) {
  const app = express();
  app.use(express.json());

  app.get('/api/i18n', (req, res) => {
    res.json(getStrings());
  });

  // Editable AI review profile — the «наш кейс» paragraph of the prompt.
  app.get('/api/ai-profile', (req, res) => {
    res.json({ text: loadProfile() });
  });
  app.put('/api/ai-profile', (req, res) => {
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'text must be a non-empty string' });
    }
    saveProfile(text);
    res.json({ text: loadProfile() });
  });

  app.get('/api/listings', async (req, res, next) => {
    try {
      const sort = SORTS.has(req.query.sort) ? req.query.sort : 'commute';
      const query = { status: { $ne: 'gone' } };
      if (req.query.includeHidden !== '1') query.hidden = { $ne: true };
      const docs = await db.collection('listings').find(query).toArray();
      res.json(sortListings(docs, sort).map(trimListing));
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/listings/:id', async (req, res, next) => {
    try {
      const set = {};
      if (typeof req.body?.liked === 'boolean') set.liked = req.body.liked;
      if (typeof req.body?.hidden === 'boolean') set.hidden = req.body.hidden;
      if (Object.keys(set).length === 0) {
        return res.status(400).json({ error: 'body must set liked and/or hidden (boolean)' });
      }
      const r = await db
        .collection('listings')
        .updateOne({ idealistaId: req.params.id }, { $set: set });
      if (r.matchedCount === 0) return res.status(404).json({ error: 'listing not found' });
      res.json({ ok: true, ...set });
    } catch (err) {
      next(err);
    }
  });

  // On-demand AI review of one listing via headless Claude CLI (long request, up to ~120s).
  const aiInFlight = new Set();
  app.post('/api/listings/:id/ai-review', async (req, res, next) => {
    const id = req.params.id;
    if (aiInFlight.has(id)) return res.status(409).json({ error: 'ai review already running for this listing' });
    aiInFlight.add(id);
    try {
      const ai = await reviewOne(db, id);
      res.json(ai);
    } catch (err) {
      if (/not found/.test(err.message)) return res.status(404).json({ error: err.message });
      next(err);
    } finally {
      aiInFlight.delete(id);
    }
  });

  app.get('/api/searches', async (req, res, next) => {
    try {
      const docs = await db.collection('searches').find({}).toArray();
      res.json(
        docs.map((d) => ({
          key: d.key,
          idealistaFilters: d.config?.idealistaFilters ?? {},
          idealistaUrls: d.idealistaUrls ?? [],
          target: d.config?.target ?? null,
        }))
      );
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/map-data', async (req, res, next) => {
    try {
      // single search doc for now; map page draws its zones + target
      const search = await db.collection('searches').findOne({});
      if (!search) return res.status(404).json({ error: 'no search configured' });
      res.json({
        target: search.config?.target ?? null,
        polygons: search.polygons ?? [],
        walkZone: search.preview?.walkZone ?? null,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/searches/:key/filters', async (req, res, next) => {
    try {
      const search = await db.collection('searches').findOne({ key: req.params.key });
      if (!search) return res.status(404).json({ error: 'search not found' });

      const filters = { ...(search.config?.idealistaFilters ?? {}) };
      if (req.body?.priceMax != null) {
        const p = Number(req.body.priceMax);
        if (!Number.isFinite(p) || p <= 0) {
          return res.status(400).json({ error: 'priceMax must be a positive number' });
        }
        filters.priceMax = p;
      }
      if (Array.isArray(req.body?.rooms)) filters.rooms = req.body.rooms;

      const rings = polygonRings(search.polygons);
      if (rings.length === 0) {
        return res.status(409).json({ error: 'search has no polygons — run zone builder first' });
      }

      let urlFilters;
      try {
        urlFilters = toUrlFilters(filters);
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }
      const idealistaUrls = rings.map((ring) => buildSearchUrl({ shape: ring, filters: urlFilters }));

      await db.collection('searches').updateOne(
        { key: req.params.key },
        { $set: { 'config.idealistaFilters': filters, idealistaUrls } }
      );
      res.json({ key: req.params.key, idealistaFilters: filters, idealistaUrls });
    } catch (err) {
      next(err);
    }
  });

  app.use(express.static(PUBLIC_DIR));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    res.status(500).json({ error: err.message });
  });

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig();
  const db = await getDb();
  const app = createApp(db);
  app.listen(cfg.web.port, () => {
    console.log(`idealista-view web UI: http://127.0.0.1:${cfg.web.port}`);
  });
}
