/**
 * Idealista map "shape" URL codec and search-URL builder.
 *
 * Idealista draw-on-map searches use URLs of the form:
 *   https://www.idealista.com/en/areas/alquiler-viviendas/con-alquiler-temporal/mapa-google?shape=((<polyline>))
 * where <polyline> is the Google encoded polyline (precision 5) of the polygon
 * ring, wrapped in double parentheses and percent-encoded (RFC 3986 strict:
 * "(", ")", "{", "}", "|", "@" etc. are all escaped, matching what idealista
 * itself emits, e.g. %28%28...%29%29).
 *
 * VERIFIED (live idealista URLs found via web search, 2026-08):
 *   - `?shape=((...))` on `/en/areas/<operation>/.../mapa-google` (reference
 *     sample provided from a live browser session).
 *   - Filters live in a single path segment prefixed `con-`, with multiple
 *     filter tokens comma-separated, e.g.:
 *       /alquiler-viviendas/madrid-madrid/con-alquiler-temporal/
 *       /geo/alquiler-viviendas/metro-delicias/con-de-dos-dormitorios/
 *   - Short-term rental token: `alquiler-temporal`.
 *   - Bedroom tokens: `de-dos-dormitorios` (and by the same family
 *     `de-un-dormitorio`, `de-tres-dormitorios`, ...).
 *
 * ASSUMED (well-known scraper conventions, not re-verified against a live
 * page in this session):
 *   - Max-price token: `precio-hasta_<N>`.
 *   - Bathroom tokens: `un-bano`, `dos-banos-o-mas`, `tres-banos-o-mas`
 *     (seen in third-party idealista scraper docs).
 *   - Studio token: `estudios`; 4+ bedrooms: `de-cuatro-cinco-habitaciones-o-mas`.
 *   - Token order inside the `con-` segment is not significant.
 */

import polyline from '@mapbox/polyline';

const BASE_URL = 'https://www.idealista.com';

/**
 * RFC 3986 strict percent-encoding: everything except unreserved characters
 * (A-Z a-z 0-9 - _ . ~) is escaped. Unlike bare encodeURIComponent this also
 * escapes ( ) ! * ' — matching idealista's own shape params (%28%28...%29%29).
 * @param {string} s
 * @returns {string}
 */
function strictEncode(s) {
  return encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

/**
 * Encode a GeoJSON polygon ring as an idealista `shape` query-param value.
 *
 * @param {Array<[number, number]>} polygonCoords - ring of [lng, lat] pairs
 *   (GeoJSON order). May be open or closed; encoded as given.
 * @returns {string} URL-encoded shape param value, e.g. `%28%28{...}%29%29`,
 *   ready to append as `?shape=<value>`.
 */
export function encodeShape(polygonCoords) {
  if (!Array.isArray(polygonCoords) || polygonCoords.length < 3) {
    throw new TypeError('encodeShape: expected a polygon ring of >= 3 [lng,lat] pairs');
  }
  // @mapbox/polyline expects [lat, lng] order.
  const latLng = polygonCoords.map(([lng, lat]) => [lat, lng]);
  const encoded = polyline.encode(latLng); // precision 5 (Google default)
  return strictEncode(`((${encoded}))`);
}

/**
 * Decode an idealista `shape` param back into a GeoJSON polygon ring.
 * Accepts raw or URL-encoded input, with or without the `((` `))` wrapper.
 *
 * @param {string} shapeParam - e.g. `%28%28{_|uFhyaV...%29%29`, `(({_|uF...))`,
 *   or the bare polyline.
 * @returns {Array<[number, number]>} ring of [lng, lat] pairs (GeoJSON order).
 */
export function decodeShape(shapeParam) {
  if (typeof shapeParam !== 'string' || shapeParam.length === 0) {
    throw new TypeError('decodeShape: expected a non-empty string');
  }
  let s = shapeParam;
  if (s.includes('%')) s = decodeURIComponent(s);
  s = s.replace(/^\(+/, '').replace(/\)+$/, '');
  const latLng = polyline.decode(s); // [[lat, lng], ...]
  return latLng.map(([lat, lng]) => [lng, lat]);
}

const OPERATION_PATHS = {
  rent: 'alquiler-viviendas',
  sale: 'venta-viviendas',
};

const ROOM_TOKENS = {
  0: 'estudios',
  1: 'de-un-dormitorio',
  2: 'de-dos-dormitorios',
  3: 'de-tres-dormitorios',
  4: 'de-cuatro-cinco-habitaciones-o-mas',
  studio: 'estudios',
};

const BATH_TOKENS = {
  1: 'un-bano',
  2: 'dos-banos-o-mas',
  3: 'tres-banos-o-mas',
};

/**
 * Compose a full idealista draw-on-map search URL.
 *
 * @param {object} opts
 * @param {string | Array<[number, number]>} opts.shape - either a ring of
 *   [lng, lat] pairs, or a shape param string (raw or already URL-encoded).
 * @param {object} [opts.filters]
 * @param {'rent' | 'sale' | string} [opts.filters.operation='rent'] - 'rent' /
 *   'sale', or a raw idealista path segment like 'alquiler-viviendas'.
 * @param {boolean} [opts.filters.shortTerm] - short-term rental
 *   (`alquiler-temporal`, verified).
 * @param {number} [opts.filters.priceMax] - max price (`precio-hasta_<N>`, assumed).
 * @param {Array<number | string>} [opts.filters.rooms] - bedroom counts
 *   (0 = studio, 4 = 4-5+); mapped to `estudios`, `de-un-dormitorio`, ...
 * @param {number} [opts.filters.bathsMin] - min bathrooms (1..3+), mapped to
 *   `un-bano` / `dos-banos-o-mas` / `tres-banos-o-mas` (assumed).
 * @param {string} [opts.locale='en'] - URL locale prefix ('' for Spanish).
 * @param {'list' | 'map'} [opts.view='list'] - 'map' appends the `mapa-google`
 *   segment (map-only page, results drawn as pins via JS — NO server-rendered
 *   listing articles, so scrapers must use 'list'); 'list' returns the normal
 *   paginated results page.
 * @returns {string} full URL.
 */
export function buildSearchUrl({ shape, filters = {}, locale = 'en', view = 'list' }) {
  if (shape == null) throw new TypeError('buildSearchUrl: shape is required');

  const shapeParam = Array.isArray(shape)
    ? encodeShape(shape)
    : shape.includes('%')
      ? shape
      : strictEncode(shape.startsWith('((') ? shape : `((${shape}))`);

  const { operation = 'rent', shortTerm, priceMax, rooms, bathsMin } = filters;
  const operationPath = OPERATION_PATHS[operation] ?? operation;

  const tokens = [];
  if (shortTerm) tokens.push('alquiler-temporal');
  if (priceMax != null) tokens.push(`precio-hasta_${priceMax}`);
  if (Array.isArray(rooms)) {
    for (const r of rooms) {
      const token = ROOM_TOKENS[r];
      if (!token) throw new RangeError(`buildSearchUrl: unknown rooms value ${r}`);
      if (!tokens.includes(token)) tokens.push(token);
    }
  }
  if (bathsMin != null) {
    const token = BATH_TOKENS[Math.min(Math.max(bathsMin, 1), 3)];
    tokens.push(token);
  }

  const parts = [BASE_URL];
  if (locale) parts.push(locale);
  parts.push('areas', operationPath);
  if (tokens.length > 0) parts.push(`con-${tokens.join(',')}`);
  if (view === 'map') parts.push('mapa-google');

  // The trailing slash is mandatory for the list view: without it idealista
  // redirects to the homepage (verified live). The map view works without it.
  const trail = view === 'map' ? '' : '/';
  return `${parts.join('/')}${trail}?shape=${shapeParam}`;
}
