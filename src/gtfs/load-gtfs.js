import { createReadStream, createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, ROOT } from '../lib/config.js';
import { getDb, closeMongo } from '../lib/mongo.js';

const execFileAsync = promisify(execFile);

export const BATCH_SIZE = 5000;

export const ROUTE_TYPE_MODES = {
  0: 'tram',
  1: 'metro',
  2: 'rail',
  3: 'bus',
  4: 'ferry',
  5: 'cable',
  6: 'gondola',
  7: 'funicular',
};

export function modeForRouteType(routeType) {
  return ROUTE_TYPE_MODES[Number(routeType)] ?? 'other';
}

/**
 * Parse one CSV line into an array of fields.
 * Handles quoted fields containing commas and escaped quotes ("").
 */
export function parseCsvLine(line) {
  const fields = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(field);
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  fields.push(field);
  return fields;
}

/**
 * GTFS time "HH:MM:SS" to seconds since midnight.
 * Hours may exceed 23 for over-midnight trips ("25:10:00" -> 90600).
 * Returns null for empty/invalid values.
 */
export function timeToSec(str) {
  if (!str) return null;
  const m = /^(\d+):(\d\d):(\d\d)$/.exec(str.trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * Async-iterate a GTFS csv file, yielding one object per row keyed by header.
 * Streams line-by-line; never loads the whole file into memory.
 */
export async function* iterateCsv(filePath) {
  const rl = readline.createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let header = null;
  for await (const line of rl) {
    if (line.trim() === '') continue;
    if (!header) {
      // strip UTF-8 BOM from the first header cell; some feeds pad cells with spaces
      header = parseCsvLine(line.replace(/^﻿/, '')).map((h) => h.trim());
      continue;
    }
    const values = parseCsvLine(line);
    const row = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = (values[i] ?? '').trim();
    yield row;
  }
}

/**
 * Collect docs and flush with insertFn whenever `size` is reached.
 * Returns total number of docs pushed after flushRest().
 */
export function makeBatcher(insertFn, size = BATCH_SIZE) {
  let buf = [];
  let total = 0;
  return {
    async push(doc) {
      buf.push(doc);
      total++;
      if (buf.length >= size) {
        const batch = buf;
        buf = [];
        await insertFn(batch);
      }
    },
    async flush() {
      if (buf.length > 0) {
        const batch = buf;
        buf = [];
        await insertFn(batch);
      }
      return total;
    },
    get total() {
      return total;
    },
  };
}

function inBbox(bbox, lng, lat) {
  if (!bbox) return true;
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat;
}

async function downloadFeed(url, zipPath) {
  try {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(zipPath));
  } catch (err) {
    // Some hosts (e.g. ssl.renfe.com) are too slow for undici's connect
    // timeout while plain curl connects fine — fall back to curl.
    console.warn(`fetch failed (${err.cause?.code ?? err.message}), retrying with curl`);
    await execFileAsync('curl', ['-sSfL', '--connect-timeout', '60', '-o', zipPath, url], {
      maxBuffer: 10 * 1024 * 1024,
    });
  }
}

async function unzipFeed(zipPath, destDir) {
  mkdirSync(destDir, { recursive: true });
  await execFileAsync('unzip', ['-oq', zipPath, '-d', destDir]);
}

async function insertIgnoringDupes(coll, docs) {
  try {
    await coll.insertMany(docs, { ordered: false });
  } catch (err) {
    // 11000 = duplicate key (stopId shared between feeds); everything else is fatal
    if (err.code !== 11000 && !err.writeErrors?.every((e) => e.code === 11000)) throw err;
  }
}

export async function loadFeed(db, feed, dir) {
  const counts = { routes: 0, trips: 0, stops: 0, stopTimes: 0, frequencies: 0 };

  await db.collection('stops').deleteMany({ feed: feed.name });
  await db.collection('gtfs_routes').deleteMany({ feed: feed.name });
  await db.collection('gtfs_trips').deleteMany({ feed: feed.name });
  await db.collection('gtfs_stop_times').deleteMany({ feed: feed.name });
  await db.collection('gtfs_frequencies').deleteMany({ feed: feed.name });

  // routes.txt -> gtfs_routes + routeId -> mode map
  const routeMode = new Map();
  const feedModes = new Set();
  {
    const docs = [];
    for await (const r of iterateCsv(path.join(dir, 'routes.txt'))) {
      const mode = modeForRouteType(r.route_type);
      routeMode.set(r.route_id, mode);
      feedModes.add(mode);
      docs.push({
        routeId: r.route_id,
        shortName: r.route_short_name ?? '',
        longName: r.route_long_name ?? '',
        type: Number(r.route_type),
        feed: feed.name,
      });
    }
    if (docs.length) await db.collection('gtfs_routes').insertMany(docs, { ordered: false });
    counts.routes = docs.length;
  }

  // trips.txt -> gtfs_trips + tripId -> routeId map
  const tripRoute = new Map();
  {
    const coll = db.collection('gtfs_trips');
    const batcher = makeBatcher((batch) => coll.insertMany(batch, { ordered: false }));
    for await (const t of iterateCsv(path.join(dir, 'trips.txt'))) {
      tripRoute.set(t.trip_id, t.route_id);
      await batcher.push({
        tripId: t.trip_id,
        routeId: t.route_id,
        serviceId: t.service_id,
        feed: feed.name,
      });
    }
    counts.trips = await batcher.flush();
  }

  // stops.txt -> collect boarding stops (location_type 0 or empty), bbox-filtered
  const stopRows = new Map();
  for await (const s of iterateCsv(path.join(dir, 'stops.txt'))) {
    const locType = s.location_type ?? '';
    if (locType !== '' && locType !== '0') continue; // skip stations/entrances
    const lat = Number(s.stop_lat);
    const lng = Number(s.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (!inBbox(feed.bbox, lng, lat)) continue;
    stopRows.set(s.stop_id, { name: s.stop_name, lat, lng });
  }

  // stop_times.txt -> gtfs_stop_times (batched) + stopId -> modes seen
  const stopModes = new Map();
  {
    const coll = db.collection('gtfs_stop_times');
    const batcher = makeBatcher((batch) => coll.insertMany(batch, { ordered: false }));
    for await (const st of iterateCsv(path.join(dir, 'stop_times.txt'))) {
      if (!stopRows.has(st.stop_id)) continue;
      await batcher.push({
        tripId: st.trip_id,
        stopId: st.stop_id,
        seq: Number(st.stop_sequence),
        arrSec: timeToSec(st.arrival_time),
        depSec: timeToSec(st.departure_time),
        feed: feed.name,
      });
      const mode = routeMode.get(tripRoute.get(st.trip_id));
      if (mode) {
        let set = stopModes.get(st.stop_id);
        if (!set) stopModes.set(st.stop_id, (set = new Set()));
        set.add(mode);
      }
    }
    counts.stopTimes = await batcher.flush();
  }

  // frequencies.txt -> gtfs_frequencies (optional; metro/EMT are headway-based,
  // cercanías ships plain timetables and derives headway from departures instead)
  {
    const freqPath = path.join(dir, 'frequencies.txt');
    if (existsSync(freqPath)) {
      const coll = db.collection('gtfs_frequencies');
      const batcher = makeBatcher((batch) => coll.insertMany(batch, { ordered: false }));
      for await (const f of iterateCsv(freqPath)) {
        const headwaySecs = Number(f.headway_secs);
        if (!Number.isFinite(headwaySecs) || headwaySecs <= 0) continue;
        const routeId = tripRoute.get(f.trip_id);
        if (!routeId) continue;
        await batcher.push({
          tripId: f.trip_id,
          routeId,
          startSec: timeToSec(f.start_time),
          endSec: timeToSec(f.end_time),
          headwaySecs,
          feed: feed.name,
        });
      }
      counts.frequencies = await batcher.flush();
    }
  }

  // stops -> stops collection with modes
  {
    const coll = db.collection('stops');
    const fallbackModes = [...feedModes].sort();
    const batcher = makeBatcher((batch) => insertIgnoringDupes(coll, batch));
    for (const [stopId, s] of stopRows) {
      const modes = stopModes.has(stopId) ? [...stopModes.get(stopId)].sort() : fallbackModes;
      await batcher.push({
        stopId,
        name: s.name,
        loc: { type: 'Point', coordinates: [s.lng, s.lat] },
        modes,
        feed: feed.name,
      });
    }
    counts.stops = await batcher.flush();
  }

  return counts;
}

export async function main() {
  const cfg = loadConfig();
  const feeds = cfg.gtfs?.feeds ?? [];
  if (feeds.length === 0) {
    console.error('No feeds configured under gtfs.feeds in config/default.json');
    process.exitCode = 1;
    return;
  }
  const db = await getDb();
  await db.collection('gtfs_stop_times').createIndex({ tripId: 1, seq: 1 });
  await db.collection('gtfs_stop_times').createIndex({ stopId: 1 });
  await db.collection('gtfs_routes').createIndex({ routeId: 1, feed: 1 });
  await db.collection('gtfs_trips').createIndex({ tripId: 1, feed: 1 });
  await db.collection('gtfs_frequencies').createIndex({ routeId: 1 });

  const gtfsDir = path.join(ROOT, 'data', 'gtfs');
  mkdirSync(gtfsDir, { recursive: true });

  for (const feed of feeds) {
    const zipPath = path.join(gtfsDir, `${feed.name}.zip`);
    const dir = path.join(gtfsDir, feed.name);
    console.log(`[${feed.name}] downloading ${feed.url}`);
    await downloadFeed(feed.url, zipPath);
    console.log(`[${feed.name}] unzipping`);
    await unzipFeed(zipPath, dir);
    for (const required of ['stops.txt', 'routes.txt', 'trips.txt', 'stop_times.txt']) {
      if (!existsSync(path.join(dir, required))) {
        throw new Error(`[${feed.name}] missing ${required} in feed`);
      }
    }
    console.log(`[${feed.name}] loading into mongo`);
    const counts = await loadFeed(db, feed, dir);
    console.log(
      `[${feed.name}] done: ${counts.stops} stops, ${counts.routes} routes, ` +
        `${counts.trips} trips, ${counts.stopTimes} stop_times, ${counts.frequencies} frequencies`
    );
  }
  await closeMongo();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
