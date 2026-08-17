/**
 * Walking-distance geometry utilities (haversine, walking time, circle
 * polygons, union, simplification). Coordinates follow GeoJSON order
 * [lng, lat] for rings; point objects use {lat, lng}.
 */

import * as turf from '@turf/turf';

const EARTH_RADIUS_M = 6371008.8; // mean Earth radius, meters

/**
 * Straight-line distance converted to walking minutes.
 * Effective walking distance = straight distance / detourFactor (streets are
 * not straight lines), at the given walking speed.
 *
 * @param {number} distanceMeters - straight-line (haversine) distance.
 * @param {object} [opts]
 * @param {number} [opts.speedMetersPerMin=80] - walking speed (~4.8 km/h).
 * @param {number} [opts.detourFactor=0.75] - fraction of walking speed
 *   effectively achieved along the straight line (street-grid detours).
 * @returns {number} whole minutes, rounded up.
 */
export function walkMinutes(distanceMeters, { speedMetersPerMin = 80, detourFactor = 0.75 } = {}) {
  return Math.ceil(distanceMeters / (speedMetersPerMin * detourFactor));
}

/**
 * Haversine great-circle distance in meters.
 * @param {{lat: number, lng: number}} a
 * @param {{lat: number, lng: number}} b
 * @returns {number} meters
 */
export function haversineMeters(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/**
 * Normalize a polygon in any accepted form (ring, GeoJSON Polygon geometry,
 * or Feature<Polygon>) into a turf Feature<Polygon>.
 * @param {Array<[number, number]> | object} poly
 * @returns {import('geojson').Feature<import('geojson').Polygon>}
 */
function toPolygonFeature(poly) {
  if (Array.isArray(poly)) {
    // Bare ring of [lng, lat] pairs; close it if open.
    const ring = poly.slice();
    const [fx, fy] = ring[0];
    const [lx, ly] = ring[ring.length - 1];
    if (fx !== lx || fy !== ly) ring.push([fx, fy]);
    return turf.polygon([ring]);
  }
  if (poly?.type === 'Feature') return poly;
  if (poly?.type === 'Polygon') return turf.feature(poly);
  throw new TypeError('expected a ring, Polygon geometry, or Feature<Polygon>');
}

/**
 * Circle around a point as a GeoJSON polygon ring.
 * @param {{lat: number, lng: number}} center
 * @param {number} radiusMeters
 * @param {number} [steps=32] - number of circle vertices.
 * @returns {Array<[number, number]>} closed ring of [lng, lat] pairs
 *   (steps + 1 points, first === last).
 */
export function circlePolygon({ lat, lng }, radiusMeters, steps = 32) {
  const circle = turf.circle([lng, lat], radiusMeters / 1000, { steps, units: 'kilometers' });
  return circle.geometry.coordinates[0];
}

/**
 * Union of polygons. Overlapping inputs merge; disjoint inputs stay separate
 * (a MultiPolygon result is split into its member polygons).
 * Note: holes in the union result are dropped — only outer rings are returned,
 * which is what a map-area search shape needs.
 *
 * @param {Array<Array<[number, number]> | object>} polygons - each item a ring
 *   of [lng, lat] pairs, a GeoJSON Polygon geometry, or a Feature<Polygon>.
 * @returns {Array<Array<[number, number]>>} array of closed outer rings.
 */
export function unionPolygons(polygons) {
  if (!Array.isArray(polygons) || polygons.length === 0) return [];
  const features = polygons.map(toPolygonFeature);
  let merged = features[0];
  for (let i = 1; i < features.length; i++) {
    merged = turf.union(turf.featureCollection([merged, features[i]])) ?? merged;
  }
  const geom = merged.geometry;
  if (geom.type === 'MultiPolygon') {
    return geom.coordinates.map((polyCoords) => polyCoords[0]);
  }
  return [geom.coordinates[0]];
}

/**
 * Douglas-Peucker simplification of a polygon ring.
 * @param {Array<[number, number]> | object} poly - ring of [lng, lat] pairs
 *   (or Polygon geometry / Feature<Polygon>).
 * @param {number} [toleranceDeg=0.0004] - tolerance in degrees (~44 m of
 *   latitude).
 * @returns {Array<[number, number]>} simplified closed outer ring.
 */
export function simplifyPolygon(poly, toleranceDeg = 0.0004) {
  const feature = toPolygonFeature(poly);
  const simplified = turf.simplify(feature, { tolerance: toleranceDeg, highQuality: true });
  return simplified.geometry.coordinates[0];
}
