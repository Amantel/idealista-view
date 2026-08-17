/**
 * Pin extraction from the map-view listing ajax
 * (/en/ajax/listingcontroller/listingmapajaxgrouped.ajax — the endpoint the
 * mapa-google page calls to draw ALL result markers in one go; captured from
 * a live browser session Aug 2026).
 *
 * The exact response schema is not pinned down (endpoint is DataDome-guarded,
 * schema may also drift), so extraction is a tolerant recursive walk: collect
 * every object that carries a numeric listing id plus a plausible lat/lng
 * pair. Cluster bubbles (count without id) are ignored on purpose — callers
 * fall back to the per-listing /mapa fetch for ids without a pin.
 */

const LAT_KEYS = ['latitude', 'lat', 'y'];
const LNG_KEYS = ['longitude', 'lng', 'lon', 'long', 'x'];
const ID_KEYS = ['adId', 'id', 'propertyCode', 'elementId', 'assetId'];

const looksLikeLat = (v) => typeof v === 'number' && v >= -90 && v <= 90 && v !== 0;
const looksLikeLng = (v) => typeof v === 'number' && v >= -180 && v <= 180 && v !== 0;

const num = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
};

function pickKey(obj, keys, pred) {
  for (const k of keys) {
    if (k in obj) {
      const v = num(obj[k]);
      if (v != null && pred(v)) return v;
    }
  }
  return null;
}

function pickId(obj) {
  for (const k of ID_KEYS) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isInteger(v) && v > 0) return String(v);
    if (typeof v === 'string' && /^\d{6,12}$/.test(v)) return v;
  }
  return null;
}

/**
 * Walk arbitrary JSON, harvest {id, lat, lng} pin objects.
 *
 * Verified schema (drawsearchmapgrouped.ajax, live Aug 2026): coords sit on
 * the MARKER, ids on the ads grouped under it (several ads share a building):
 *   data.map.items: [{ ads: [{adId, price, ...}], latitude, longitude, type }]
 * The walk handles that shape explicitly (every ad inherits the item's
 * coords + type) and falls back to any object carrying id + lat/lng itself,
 * in case the schema drifts.
 *
 * @param {*} root - parsed ajax response (any shape).
 * @returns {Map<string, {lat: number, lng: number, type?: number}>}
 *   listing id -> coords (+ marker `type` — idealista's precision enum).
 */
export function extractPins(root) {
  const pins = new Map();
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node == null || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
      continue;
    }
    const lat = pickKey(node, LAT_KEYS, looksLikeLat);
    const lng = pickKey(node, LNG_KEYS, looksLikeLng);
    if (lat != null && lng != null) {
      const type = typeof node.type === 'number' ? node.type : undefined;
      // Grouped-marker shape: ads array under a located marker.
      if (Array.isArray(node.ads)) {
        for (const ad of node.ads) {
          const adId = ad != null && typeof ad === 'object' ? pickId(ad) : null;
          if (adId != null && !pins.has(adId)) pins.set(adId, { lat, lng, type });
        }
      }
      // Flat shape: the located object carries its own id.
      const id = pickId(node);
      if (id != null && !pins.has(id)) pins.set(id, { lat, lng, type });
    }
    for (const v of Object.values(node)) {
      if (v != null && typeof v === 'object') stack.push(v);
    }
  }
  return pins;
}

/**
 * Matches the marker-payload ajax URLs. Verified live Aug 2026:
 * - drawsearchmapgrouped.ajax — shape (draw-your-area) searches;
 * - listingmapajaxgrouped.ajax — location-based searches.
 * (changeMode.ajax is only the map-mode bootstrap: it returns the
 * listingAjaxUrl template, never the markers themselves.)
 */
export function isPinsAjaxUrl(url) {
  return /idealista\.com\/(?:[a-z]{2}\/)?ajax\/listingcontroller\/(drawsearchmapgrouped|listingmapajaxgrouped)\.ajax/.test(url);
}
