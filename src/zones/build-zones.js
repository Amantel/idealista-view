/**
 * Zone builder: one-time computation of idealista search areas for a target.
 *
 * Usage: node src/zones/build-zones.js --search yermo [--skip-patterns]
 *
 * Pipeline: ORS isochrones around the college → college-side stops → route
 * patterns from GTFS → RAPTOR-lite stop→college times → budgeted circles
 * around qualifying stops → union → simplify → idealista shape URLs.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { booleanPointInPolygon, point } from '@turf/turf';
import { loadConfig, loadSearch, ROOT } from '../lib/config.js';
import { getDb, closeMongo } from '../lib/mongo.js';
import { isochrones } from '../lib/ors.js';
import { walkMinutes, haversineMeters, circlePolygon, unionPolygons, simplifyPolygon } from '../lib/geo.js';
import { buildSearchUrl } from '../lib/shape.js';
import { buildPatterns } from './patterns.js';
import { computeStopCollegeTimes, buildFootTransfers } from './raptor.js';

try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch { /* .env optional */ }

const args = process.argv.slice(2);
const searchKey = args[args.indexOf('--search') + 1];
if (!searchKey || searchKey.startsWith('--')) {
  console.error('Usage: node src/zones/build-zones.js --search <key>');
  process.exit(1);
}

const cfg = loadConfig();
const search = loadSearch(searchKey);
const { target, limits } = search;
const walkOpts = { speedMetersPerMin: cfg.walk.speedMetersPerMin, detourFactor: cfg.walk.detourFactor };
const effWalkSpeed = cfg.walk.speedMetersPerMin * cfg.walk.detourFactor; // m/min incl. detours

async function main() {
  const db = await getDb();

  console.log('1/6 ORS isochrones around target…');
  const iso = await isochrones(
    [[target.lng, target.lat]],
    [limits.collegeStopWalkMaxMin * 60, limits.walkOnlyMaxMin * 60]
  );
  const stopCatchPoly = iso.features.find((f) => f.properties.value === limits.collegeStopWalkMaxMin * 60);
  const walkZonePoly = iso.features.find((f) => f.properties.value === limits.walkOnlyMaxMin * 60);
  if (!stopCatchPoly || !walkZonePoly) throw new Error('ORS did not return expected isochrone bands');

  console.log('2/6 college-side stops…');
  const allStops = await db.collection('stops').find().toArray();
  const collegeStops = new Map();
  for (const s of allStops) {
    if (booleanPointInPolygon(point(s.loc.coordinates), stopCatchPoly)) {
      const dist = haversineMeters(
        { lat: s.loc.coordinates[1], lng: s.loc.coordinates[0] },
        { lat: target.lat, lng: target.lng }
      );
      collegeStops.set(s.stopId, walkMinutes(dist, walkOpts));
    }
  }
  console.log(`   ${collegeStops.size} stops within ${limits.collegeStopWalkMaxMin} min walk of target`);
  if (collegeStops.size === 0) throw new Error('No stops near target — check GTFS load');

  console.log('3/6 route patterns from GTFS (slow, one-time)…');
  const patterns = await buildPatterns(db, { serviceWindow: limits.serviceWindow });
  console.log(`   ${patterns.length} directional patterns`);

  console.log('4/6 RAPTOR-lite stop→college times…');
  const footTransfers = buildFootTransfers(allStops);
  const best = computeStopCollegeTimes({
    patterns,
    collegeStops,
    maxTransfers: limits.maxTransfers,
    transferPenaltyMin: limits.transferPenaltyMin,
    boardingWaitMin: limits.boardingWaitMin,
    maxBoardingWaitMin: limits.maxBoardingWaitMin,
    footTransfers,
    pruneMin: limits.totalMaxMin,
  });
  const stopDocs = [...best.entries()].map(([stopId, b]) => ({ stopId, ...b }));
  await db.collection('stop_college_times').deleteMany({});
  if (stopDocs.length) await db.collection('stop_college_times').insertMany(stopDocs);
  console.log(`   ${stopDocs.length} stops reach target ≤ ${limits.totalMaxMin + limits.homeToStopWalkMaxMin} min`);

  console.log('5/6 budgeted circles + union…');
  const stopById = new Map(allStops.map((s) => [s.stopId, s]));
  const polys = [walkZonePoly.geometry];
  const previewStops = [];
  let kept = 0;
  for (const [stopId, b] of best) {
    const budget = Math.min(limits.totalMaxMin - b.totalToCollegeMin, limits.homeToStopWalkMaxMin);
    if (budget < 3) continue; // not worth a zone sliver
    const s = stopById.get(stopId);
    if (!s) continue;
    const radius = budget * effWalkSpeed;
    polys.push(circlePolygon({ lat: s.loc.coordinates[1], lng: s.loc.coordinates[0] }, radius, 24));
    previewStops.push({
      name: s.name,
      lat: s.loc.coordinates[1],
      lng: s.loc.coordinates[0],
      mode: b.legs.find((l) => l.kind === 'ride')?.mode || 'bus',
      totalMin: b.totalToCollegeMin,
      transfers: b.transfers,
      budgetMin: budget,
      route: b.legs
        .map((l) =>
          l.kind === 'ride' ? `${l.mode} ${l.line} ×${l.stopsCount} (${l.min}м)`
          : l.kind === 'transfer' ? 'пересадка'
          : `пешком ${Math.round(l.min)}м`
        )
        .join(' → '),
    });
    kept += 1;
  }
  console.log(`   ${kept} stop circles + walk zone`);
  // unionPolygons/simplifyPolygon take and return bare [lng,lat] rings
  const merged = unionPolygons(polys).map((ring) => simplifyPolygon(ring, 0.0006));
  console.log(`   union → ${merged.length} polygon(s)`);

  console.log('6/6 idealista URLs…');
  const urls = [];
  const rings = [];
  for (const ring of merged) {
    // idealista URLs get unwieldy past ~120 points; re-simplify harder if needed
    const finalRing = ring.length > 120 ? simplifyPolygon(ring, 0.0012) : ring;
    rings.push(finalRing);
    urls.push(buildSearchUrl({ shape: finalRing, filters: search.idealistaFilters }));
  }

  const doc = {
    key: search.key,
    config: search,
    polygons: rings.map((r) => ({ type: 'Polygon', coordinates: [r] })),
    idealistaUrls: urls,
    builtAt: new Date(),
    stats: { collegeStops: collegeStops.size, reachableStops: stopDocs.length, circles: kept },
    preview: {
      walkZone: walkZonePoly.geometry,
      stops: previewStops.sort((a, b) => a.totalMin - b.totalMin),
    },
  };
  await db.collection('searches').replaceOne({ key: search.key }, doc, { upsert: true });
  mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  writeFileSync(path.join(ROOT, 'data', 'searches.json'), JSON.stringify([doc], null, 2));

  console.log(`\nDone: ${urls.length} search URL(s) → data/searches.json`);
  for (const u of urls) console.log('  ' + u.slice(0, 110) + (u.length > 110 ? '…' : ''));
  await closeMongo();
}

main().catch(async (e) => {
  console.error(e);
  await closeMongo();
  process.exit(1);
});
