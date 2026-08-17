/**
 * Pure commute logic: pick the best route from a listing to the target and
 * render it as human text. No I/O — testable.
 */
import { walkMinutes, haversineMeters } from '../lib/geo.js';
import { t } from '../lib/i18n.js';

/**
 * @param {object} p
 * @param {{lat,lng}} p.from - listing location
 * @param {{lat,lng}} p.target - college location
 * @param {Array} p.nearbyStops - [{stopId, loc, name, distMeters}] within reach
 * @param {Map|object} p.stopTimes - stopId → {totalToCollegeMin, transfers, legs}
 * @param {object} p.limits - {walkOnlyMaxMin, homeToStopWalkMaxMin, totalMaxMin}
 * @param {object} [p.walkOpts]
 * @returns {null | {totalMin, kind, legs, viaStop?}}
 */
export function bestCommute({ from, target, nearbyStops, stopTimes, limits, walkOpts }) {
  return commuteOptions({ from, target, nearbyStops, stopTimes, limits, walkOpts })[0] ?? null;
}

/** Transit slower than walking by more than this is not worth offering. */
const TRANSIT_WORTH_IT_MARGIN_MIN = 5;

/**
 * All viable ways to reach the target, best-first, at most one per kind.
 *
 * Walking and transit are not interchangeable: a 17-min walk and a 19-min bus
 * ride are a real choice, and collapsing to the single fastest option hides the
 * one the reader may actually prefer. Returns [] when nothing is within limits.
 *
 * Transit that loses to walking by a wide margin is dropped, though: waiting for
 * a bus to arrive slower than your own feet is not a tradeoff, it is noise. A
 * small margin stays — riding beats walking in rain or with luggage.
 *
 * @returns {Array<{totalMin, kind, legs, viaStop?}>}
 */
export function commuteOptions({ from, target, nearbyStops, stopTimes, limits, walkOpts }) {
  const get = (id) => (stopTimes instanceof Map ? stopTimes.get(id) : stopTimes[id]);
  const options = [];

  const directMeters = haversineMeters(from, target);
  const directMin = walkMinutes(directMeters, walkOpts);
  if (directMin <= limits.walkOnlyMaxMin + 5) {
    options.push({ totalMin: directMin, kind: 'walk', legs: [{ kind: 'walk', min: directMin }] });
  }

  for (const s of nearbyStops) {
    const st = get(s.stopId);
    if (!st) continue;
    const toStopMin = walkMinutes(s.distMeters, walkOpts);
    if (toStopMin > limits.homeToStopWalkMaxMin) continue;
    options.push({
      totalMin: Math.round(toStopMin + st.totalToCollegeMin),
      kind: 'transit',
      viaStop: s.name || s.stopId,
      legs: [{ kind: 'walk', min: toStopMin }, ...st.legs],
    });
  }

  options.sort((a, b) => a.totalMin - b.totalMin);
  // Best of each kind — the walk alternative is only interesting as *the* walk.
  const seen = new Set();
  const perKind = options.filter((o) => !seen.has(o.kind) && seen.add(o.kind));

  // Never drop the primary option: if transit is all there is, it stands alone.
  const walk = perKind.find((o) => o.kind === 'walk');
  if (!walk) return perKind;
  return perKind.filter(
    (o) => o.kind === 'walk' || o.totalMin - walk.totalMin <= TRANSIT_WORTH_IT_MARGIN_MIN
  );
}

/**
 * «6 мин пешком → L4 (Bilbao → Argüelles) ×3 → 4 мин пешком = 17 мин»,
 * «~» if approx. Station names render when legs carry fromName/toName.
 */
export function commuteText(commute, { approx = false } = {}) {
  if (!commute) return null;
  const parts = [];
  for (const l of commute.legs) {
    if (l.kind === 'walk') parts.push(`${Math.round(l.min)} ${t('listing.min')} ${t('listing.walk')}`);
    else if (l.kind === 'ride') {
      const names = l.fromName ? ` (${l.fromName} → ${l.toName})` : '';
      parts.push(`${lineLabel(l)}${names} ×${l.stopsCount}`);
    } else if (l.kind === 'transfer') parts.push(t('listing.transfer'));
  }
  const prefix = approx ? '~' : '';
  return `${prefix}${parts.join(' → ')} = ${Math.round(commute.totalMin)} ${t('listing.min')}`;
}

/**
 * Compact badge text: walk-only → «15 мин пешком»; transit → «22 мин · L7»
 * (walk segments implied, lines listed).
 */
export function commuteShortText(commute, { approx = false } = {}) {
  if (!commute) return null;
  const prefix = approx ? '~' : '';
  const total = `${prefix}${Math.round(commute.totalMin)} ${t('listing.min')}`;
  if (commute.kind === 'walk') return `${total} ${t('listing.walk')}`;
  const lines = commute.legs.filter((l) => l.kind === 'ride').map(lineLabel);
  return `${total} · ${lines.join('+')}`;
}

/** Metro lines get an L prefix («L7»); buses/cercanías keep raw names. */
function lineLabel(l) {
  return l.mode === 'metro' && !/^L/i.test(l.line) ? `L${l.line}` : l.line;
}
