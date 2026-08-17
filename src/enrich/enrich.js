/**
 * Enricher: computes commute for listings lacking one. Zero external APIs —
 * geo lookups against `stops` + precomputed `stop_college_times`.
 *
 * Usage: node src/enrich/enrich.js [--all]  (--all recomputes everything)
 */
import { loadConfig, loadSearch } from '../lib/config.js';
import { getDb, closeMongo } from '../lib/mongo.js';
import { haversineMeters } from '../lib/geo.js';
import { titleCaseName } from '../lib/text.js';
import { commuteOptions, commuteText, commuteShortText } from './commute.js';

const cfg = loadConfig();
const recomputeAll = process.argv.includes('--all');

async function main() {
  const db = await getDb();
  const stopTimes = new Map(
    (await db.collection('stop_college_times').find().toArray()).map((d) => [d.stopId, d])
  );
  if (!stopTimes.size) throw new Error('stop_college_times empty — run zone-builder first');
  const stopNames = new Map(
    (await db.collection('stops').find({}, { projection: { stopId: 1, name: 1 } }).toArray())
      .map((s) => [s.stopId, titleCaseName(s.name)])
  );
  // Resolve leg stop ids to display names once, up front.
  for (const st of stopTimes.values()) {
    for (const leg of st.legs ?? []) {
      if (leg.kind === 'ride') {
        leg.fromName = stopNames.get(leg.fromStop) ?? null;
        leg.toName = stopNames.get(leg.toStop) ?? null;
      } else if (leg.kind === 'transfer' && leg.atStop) {
        leg.atName = stopNames.get(leg.atStop) ?? null;
      }
    }
  }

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

    const options = commuteOptions({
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
    const commute = options[0] ?? null;
    const render = (o) => ({
      kind: o.kind,
      totalMin: o.totalMin,
      legs: o.legs,
      viaStop: o.viaStop ?? null,
      text: commuteText(o, { approx }),
      shortText: commuteShortText(o, { approx }),
    });
    await db.collection('listings').updateOne(
      { _id: listing._id },
      {
        $set: {
          commute: commute
            ? {
                totalMin: commute.totalMin,
                kind: commute.kind,
                legs: commute.legs,
                text: commuteText(commute, { approx }),
                shortText: commuteShortText(commute, { approx }),
                // Best option per mode, primary first — the UI shows the rest
                // as secondary chips so a walk/transit tradeoff stays visible.
                alternatives: options.map(render),
              }
            : null,
        },
      }
    );
    done += 1;
    if (commute) {
      const extra = options.slice(1).map((o) => commuteShortText(o, { approx })).join(', ');
      console.log(
        `  ${listing.idealistaId}: ${commuteText(commute, { approx })}` +
          (extra ? `  [alt: ${extra}]` : '')
      );
    } else console.log(`  ${listing.idealistaId}: no route within limits`);
  }
  console.log(`enriched ${done}`);
  await closeMongo();
}

main().catch(async (e) => {
  console.error(e);
  await closeMongo();
  process.exit(1);
});
