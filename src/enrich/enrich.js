/**
 * Enricher: computes commute for listings lacking one. Zero external APIs —
 * geo lookups against `stops` + precomputed `stop_college_times`.
 *
 * Usage: node src/enrich/enrich.js [--all]  (--all recomputes everything)
 */
import { loadConfig, loadSearch } from '../lib/config.js';
import { getDb, closeMongo } from '../lib/mongo.js';
import { haversineMeters } from '../lib/geo.js';
import { bestCommute, commuteText } from './commute.js';

const cfg = loadConfig();
const recomputeAll = process.argv.includes('--all');

async function main() {
  const db = await getDb();
  const stopTimes = new Map(
    (await db.collection('stop_college_times').find().toArray()).map((d) => [d.stopId, d])
  );
  if (!stopTimes.size) throw new Error('stop_college_times empty — run zone-builder first');

  const query = recomputeAll
    ? { loc: { $ne: null } }
    : { loc: { $ne: null }, commute: { $exists: false } };
  const listings = await db.collection('listings').find(query).toArray();
  console.log(`${listings.length} listings to enrich`);

  const searchCache = new Map();
  let done = 0;
  for (const listing of listings) {
    const search = searchCache.get(listing.searchKey) ?? loadSearch(listing.searchKey);
    searchCache.set(listing.searchKey, search);
    const from = { lat: listing.loc.coordinates[1], lng: listing.loc.coordinates[0] };

    const nearby = await db.collection('stops')
      .find({
        loc: {
          $nearSphere: {
            $geometry: { type: 'Point', coordinates: listing.loc.coordinates },
            $maxDistance: 900,
          },
        },
      })
      .limit(5)
      .toArray();

    const commute = bestCommute({
      from,
      target: search.target,
      nearbyStops: nearby.map((s) => ({
        stopId: s.stopId,
        name: s.name,
        distMeters: haversineMeters(from, { lat: s.loc.coordinates[1], lng: s.loc.coordinates[0] }),
      })),
      stopTimes,
      limits: search.limits,
      walkOpts: cfg.walk,
    });

    const approx = listing.locPrecision !== 'exact';
    await db.collection('listings').updateOne(
      { _id: listing._id },
      {
        $set: {
          commute: commute
            ? { totalMin: commute.totalMin, kind: commute.kind, legs: commute.legs, text: commuteText(commute, { approx }) }
            : null,
        },
      }
    );
    done += 1;
    if (commute) console.log(`  ${listing.idealistaId}: ${commuteText(commute, { approx })}`);
    else console.log(`  ${listing.idealistaId}: no route within limits`);
  }
  console.log(`enriched ${done}`);
  await closeMongo();
}

main().catch(async (e) => {
  console.error(e);
  await closeMongo();
  process.exit(1);
});
