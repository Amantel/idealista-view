/**
 * RAPTOR-lite: best ride time from every stop to the college, 0–1 transfers.
 * Pure function — testable without Mongo.
 *
 * patterns: [{routeId, shortName, mode, stops:[stopId], segMin:[minutes], headwayMin}]
 * collegeStops: Map stopId → walkToCollegeMin (stops within walking reach of college)
 * footTransfers: Map stopId → [{stopId, walkMin}] (nearby-stop pairs, optional)
 *
 * Returns Map stopId → {totalToCollegeMin, rideMin, transfers, legs:[...]}
 * totalToCollegeMin = ride + boarding waits + transfer penalties + walk from the
 * final stop to college (home→stop walk is NOT included — the caller budgets it
 * per stop).
 *
 * Boarding wait is half the route's own headway (an unscheduled arrival waits on
 * average half an interval), capped so a rare line doesn't dominate the total.
 * Routes with no headway evidence fall back to the per-mode constant.
 */
export function computeStopCollegeTimes({
  patterns,
  collegeStops,
  maxTransfers = 1,
  transferPenaltyMin = 4,
  footTransfers = new Map(),
  pruneMin = 40,
  boardingWaitMin = {},
  maxBoardingWaitMin = 8,
}) {
  const best = new Map();
  const waitFor = (p) => {
    if (p.headwayMin > 0) return Math.min(p.headwayMin / 2, maxBoardingWaitMin);
    return boardingWaitMin[p.mode] || 0;
  };

  const improve = (stopId, cand) => {
    const cur = best.get(stopId);
    if (!cur || cand.totalToCollegeMin < cur.totalToCollegeMin) best.set(stopId, cand);
  };

  // Round 1: direct rides into any college stop.
  for (const p of patterns) {
    for (let j = 0; j < p.stops.length; j += 1) {
      const walkFrom = collegeStops.get(p.stops[j]);
      if (walkFrom == null) continue;
      const wait = waitFor(p);
      let cum = 0;
      for (let i = j - 1; i >= 0; i -= 1) {
        cum += p.segMin[i];
        const total = wait + cum + walkFrom;
        if (total > pruneMin) break;
        improve(p.stops[i], {
          totalToCollegeMin: round1(total),
          rideMin: round1(cum),
          transfers: 0,
          legs: [leg(p, i, j, cum, wait), walkLeg(walkFrom)],
        });
      }
    }
  }

  if (maxTransfers < 1) return best;

  // Round 2: one transfer — board a pattern that reaches a round-1 stop
  // (same stop or a foot-transfer neighbour).
  const round1Best = new Map(best);
  const reachAt = (stopId) => {
    const direct = round1Best.get(stopId);
    const viaFoot = (footTransfers.get(stopId) || [])
      .map((n) => {
        const b = round1Best.get(n.stopId);
        return b && { ...b, totalToCollegeMin: b.totalToCollegeMin + n.walkMin, footMin: n.walkMin };
      })
      .filter(Boolean);
    return [direct, ...viaFoot].filter(Boolean).sort((a, b) => a.totalToCollegeMin - b.totalToCollegeMin)[0];
  };

  for (const p of patterns) {
    for (let j = 0; j < p.stops.length; j += 1) {
      const onward = reachAt(p.stops[j]);
      if (!onward || onward.transfers !== 0) continue;
      const wait = waitFor(p);
      let cum = 0;
      for (let i = j - 1; i >= 0; i -= 1) {
        cum += p.segMin[i];
        // onward.totalToCollegeMin already carries the second vehicle's
        // boarding wait; penalty covers the change itself.
        const total = wait + cum + transferPenaltyMin + onward.totalToCollegeMin;
        if (total > pruneMin) break;
        // Don't "transfer" within the same route
        if (onward.legs[0]?.routeId === p.routeId) continue;
        improve(p.stops[i], {
          totalToCollegeMin: round1(total),
          rideMin: round1(cum + (onward.rideMin || 0)),
          transfers: 1,
          legs: [leg(p, i, j, cum, wait), transferMark(p.stops[j], onward.footMin), ...onward.legs],
        });
      }
    }
  }

  return best;
}

/** Foot-transfer adjacency from stop docs: pairs closer than maxMeters. */
export function buildFootTransfers(stops, { maxMeters = 150, walkMetersPerMin = 60 } = {}) {
  const map = new Map();
  // Simple O(n²) over ~thousands of stops is fine offline; grid-bucket to keep it quick.
  const cell = 0.002; // ~200m
  const grid = new Map();
  for (const s of stops) {
    const [lng, lat] = s.loc.coordinates;
    const k = `${Math.round(lng / cell)}:${Math.round(lat / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(s);
  }
  for (const s of stops) {
    const [lng, lat] = s.loc.coordinates;
    const kx = Math.round(lng / cell);
    const ky = Math.round(lat / cell);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (const o of grid.get(`${kx + dx}:${ky + dy}`) || []) {
          if (o.stopId === s.stopId) continue;
          const d = fastMeters(lat, lng, o.loc.coordinates[1], o.loc.coordinates[0]);
          if (d <= maxMeters) {
            if (!map.has(s.stopId)) map.set(s.stopId, []);
            map.get(s.stopId).push({ stopId: o.stopId, walkMin: Math.max(1, Math.ceil(d / walkMetersPerMin)) });
          }
        }
      }
    }
  }
  return map;
}

function fastMeters(lat1, lng1, lat2, lng2) {
  const kx = Math.cos((lat1 * Math.PI) / 180) * 111320;
  const ky = 110540;
  return Math.hypot((lng2 - lng1) * kx, (lat2 - lat1) * ky);
}

const round1 = (n) => Math.round(n * 10) / 10;

function leg(p, i, j, rideMin, waitMin) {
  return {
    kind: 'ride',
    routeId: p.routeId,
    line: p.shortName,
    mode: p.mode,
    fromStop: p.stops[i],
    toStop: p.stops[j],
    stopsCount: j - i,
    min: round1(rideMin),
    waitMin: round1(waitMin || 0),
    headwayMin: p.headwayMin != null ? round1(p.headwayMin) : null,
  };
}

const walkLeg = (min) => ({ kind: 'walk', min: round1(min) });
const transferMark = (atStop, footMin) => ({ kind: 'transfer', atStop, footMin: footMin || 0 });
