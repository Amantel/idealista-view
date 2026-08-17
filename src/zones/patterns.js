/**
 * Build per-route directional stop patterns with median inter-stop ride times
 * from GTFS collections in Mongo.
 *
 * A pattern: {routeId, shortName, mode, stops: [stopId...], segMin: [...]}
 * where segMin[i] is the median ride time (minutes) stops[i] → stops[i+1].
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

  const out = [];
  for (const p of patterns.values()) {
    const segMin = p.segSamples.map(median);
    if (segMin.some((m) => m == null)) continue;
    out.push({ routeId: p.routeId, shortName: p.shortName, mode: p.mode, stops: p.stops, segMin });
  }
  return out;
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
