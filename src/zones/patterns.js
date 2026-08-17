/**
 * Build per-route directional stop patterns with median inter-stop ride times
 * from GTFS collections in Mongo.
 *
 * A pattern: {routeId, shortName, mode, stops: [stopId...], segMin: [...],
 *             headwayMin} where segMin[i] is the median ride time (minutes)
 * stops[i] → stops[i+1] and headwayMin is the route's median service interval
 * inside the window (null when the feed gives no usable evidence).
 */

const MAX_TRIPS_PER_PATTERN = 20;

/**
 * @param {object} [opts]
 * @param {{fromHour?: number, toHour?: number}} [opts.serviceWindow] - only use
 *   trips departing inside this local-time window (drops night buses etc.).
 *   If the filter would erase a route entirely (e.g. frequency-based metro
 *   templates), that route falls back to unfiltered trips.
 */
export async function buildPatterns(db, { serviceWindow } = {}) {
  const fromSec = (serviceWindow?.fromHour ?? 0) * 3600;
  const toSec = (serviceWindow?.toHour ?? 24) * 3600;
  const routes = new Map(
    (await db.collection('gtfs_routes').find().toArray()).map((r) => [r.routeId, r])
  );

  // Representative trips: group trips by route, sample a bounded number,
  // group their stop sequences by signature, keep each distinct signature.
  const patterns = new Map(); // signature → {routeId, stops, segSamples: [[...], ...]}
  const tripsCol = db.collection('gtfs_trips');
  const stCol = db.collection('gtfs_stop_times');

  for (const [routeId, route] of routes) {
    const trips = await tripsCol.find({ routeId }).limit(MAX_TRIPS_PER_PATTERN * 4).toArray();
    // Fallback (unfiltered trips) only for template-based metro/rail feeds.
    // Buses whose every trip is outside the window (night lines N*) must drop.
    const mode = route.type != null ? modeOf(route.type) : 'bus';
    const passes = mode === 'bus' ? ['windowed'] : ['windowed', 'fallback'];
    for (const pass of passes) {
      let sampled = 0;
      for (const trip of trips) {
        if (sampled >= MAX_TRIPS_PER_PATTERN) break;
        const sts = await stCol
          .find({ tripId: trip.tripId })
          .sort({ seq: 1 })
          .project({ stopId: 1, arrSec: 1, depSec: 1 })
          .toArray();
        if (sts.length < 2) continue;
        const dep = sts[0].depSec ?? sts[0].arrSec;
        if (pass === 'windowed' && dep != null && (dep < fromSec || dep > toSec)) continue;
        sampled += 1;
        const stops = sts.map((s) => s.stopId);
        const sig = routeId + '|' + stops.join(',');
        let p = patterns.get(sig);
        if (!p) {
          p = {
            routeId,
            shortName: route.shortName || route.longName || routeId,
            mode: route.type != null ? modeOf(route.type) : 'bus',
            stops,
            segSamples: stops.slice(1).map(() => []),
          };
          patterns.set(sig, p);
        }
        for (let i = 1; i < sts.length; i += 1) {
          const dt = (sts[i].arrSec ?? sts[i].depSec) - (sts[i - 1].depSec ?? sts[i - 1].arrSec);
          if (dt > 0 && dt < 3600) p.segSamples[i - 1].push(dt / 60);
        }
      }
      if (sampled > 0) break; // windowed pass found trips — no fallback needed
    }
  }

  // Headways for every route that survived pattern building. Routes absent from
  // frequencies.txt (cercanías) fall back to timetable departure gaps.
  const liveRouteIds = [...new Set([...patterns.values()].map((p) => p.routeId))];
  const headways = await buildRouteHeadways(db, {
    serviceWindow,
    routeIdsNeedingTimetable: liveRouteIds,
  });

  const out = [];
  for (const p of patterns.values()) {
    const segMin = p.segSamples.map(median);
    if (segMin.some((m) => m == null)) continue;
    out.push({
      routeId: p.routeId,
      shortName: p.shortName,
      mode: p.mode,
      stops: p.stops,
      segMin,
      headwayMin: headways.get(p.routeId) ?? null,
    });
  }
  return out;
}

/**
 * Median headway (minutes) per routeId, restricted to the service window.
 *
 * Two feed shapes, both present in Madrid's data:
 *  - headway-based (metro, EMT buses): frequencies.txt states headway_secs
 *    directly for each window; entries are weighted by how long they last, so
 *    an all-day 15-min band outweighs a single rush-hour 6-min band.
 *  - timetable-based (cercanías rail): no frequencies.txt, so the interval is
 *    the median gap between consecutive departures at the route's busiest stop.
 *
 * @returns {Promise<Map<string, number>>} routeId → median headway in minutes
 */
export async function buildRouteHeadways(db, { serviceWindow, routeIdsNeedingTimetable } = {}) {
  const fromSec = (serviceWindow?.fromHour ?? 0) * 3600;
  const toSec = (serviceWindow?.toHour ?? 24) * 3600;
  const out = new Map();

  // Pass 1: frequency-based routes.
  const samples = new Map(); // routeId → [{headwayMin, weight}]
  const freqs = await db
    .collection('gtfs_frequencies')
    .find({ startSec: { $lt: toSec }, endSec: { $gt: fromSec } })
    .project({ routeId: 1, startSec: 1, endSec: 1, headwaySecs: 1 })
    .toArray();
  for (const f of freqs) {
    if (!f.routeId || !(f.headwaySecs > 0)) continue;
    // Overlap of the frequency band with the service window, in seconds.
    const span = Math.min(f.endSec ?? toSec, toSec) - Math.max(f.startSec ?? fromSec, fromSec);
    if (!(span > 0)) continue;
    if (!samples.has(f.routeId)) samples.set(f.routeId, []);
    samples.get(f.routeId).push({ value: f.headwaySecs / 60, weight: span });
  }
  for (const [routeId, arr] of samples) out.set(routeId, weightedMedian(arr));

  // Pass 2: timetable-based routes (no frequencies rows) — median departure gap.
  for (const routeId of routeIdsNeedingTimetable ?? []) {
    if (out.has(routeId)) continue;
    const headway = await timetableHeadway(db, routeId, fromSec, toSec);
    if (headway != null) out.set(routeId, headway);
  }
  return out;
}

/** Median gap between consecutive departures at the route's most-served stop. */
async function timetableHeadway(db, routeId, fromSec, toSec) {
  const trips = await db
    .collection('gtfs_trips')
    .find({ routeId })
    .limit(MAX_TRIPS_FOR_HEADWAY)
    .project({ tripId: 1 })
    .toArray();
  if (trips.length < 2) return null;
  const sts = await db
    .collection('gtfs_stop_times')
    .find({ tripId: { $in: trips.map((t) => t.tripId) } })
    .project({ stopId: 1, depSec: 1, arrSec: 1 })
    .toArray();
  const byStop = new Map();
  for (const s of sts) {
    const dep = s.depSec ?? s.arrSec;
    if (dep == null || dep < fromSec || dep > toSec) continue;
    if (!byStop.has(s.stopId)) byStop.set(s.stopId, []);
    byStop.get(s.stopId).push(dep);
  }
  // The busiest stop is the one the whole route passes — the best headway proxy.
  const busiest = [...byStop.values()].sort((a, b) => b.length - a.length)[0];
  if (!busiest || busiest.length < 2) return null;
  const deps = [...busiest].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < deps.length; i += 1) {
    const g = (deps[i] - deps[i - 1]) / 60;
    if (g > 0) gaps.push(g);
  }
  return gaps.length ? median(gaps) : null;
}

const MAX_TRIPS_FOR_HEADWAY = 400;

/** Median weighted by how long each frequency band is in effect. */
function weightedMedian(samples) {
  if (!samples.length) return null;
  const s = [...samples].sort((a, b) => a.value - b.value);
  const total = s.reduce((sum, x) => sum + x.weight, 0);
  if (!(total > 0)) return median(s.map((x) => x.value));
  let acc = 0;
  for (const x of s) {
    acc += x.weight;
    if (acc >= total / 2) return x.value;
  }
  return s.at(-1).value;
}

function modeOf(routeType) {
  if (routeType === 1) return 'metro';
  if (routeType === 2) return 'rail';
  return 'bus';
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
