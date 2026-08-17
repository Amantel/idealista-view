/**
 * Pure raw-HTML parsers for idealista pages (no DOM, testable on fixtures).
 * Verified live Aug 2026: coordinates hide inside the Google Static Maps URL
 * on the /mapa subpage HTML — `center=<lat>%2C<lng>` (URL-encoded comma).
 */

/** Detail page: title, price, features, photos, description, location lines. */
export function parseDetailHtml(html) {
  const out = {};
  out.propertyId = (html.match(/propertyId\s*:\s*(\d+)/) || [])[1] || null;
  out.title = decodeEntities(
    (html.match(/<title>([^<]+)/) || [])[1]?.replace(/\s*[—-]\s*idealista\s*$/i, '').trim() || ''
  );
  const priceRaw =
    (html.match(/class="info-data-price"[^>]*>([\s\S]{0,80}?)<\/span>/) || [])[1] ||
    (html.match(/"price"\s*:\s*"?([\d.,]+)/) || [])[1] ||
    '';
  const price = parseInt(String(priceRaw).replace(/[^\d]/g, ''), 10);
  out.price = Number.isFinite(price) && price > 0 ? price : null;

  // Gallery lives in an inline JS object literal (verified live on
  // /en/inmueble/112296589/, Aug 2026): keys may be UNQUOTED
  // (imageDataService:"https://img...") or quoted/escaped depending on the
  // blob ({"src":...}, {\"src\":\"https:\/\/img...\"}). Key must end right at
  // the colon so imageDataServiceWebp (webp duplicates) stays excluded.
  // The same image appears in several size variants (WEB_DETAIL,
  // WEB_DETAIL-M-L, WEB_DETAIL_TOP, ...) — dedupe by trailing filename,
  // preferring the full-size WEB_DETAIL variant, keeping first-seen order.
  const photoUrls = [...html.matchAll(/[{,\s]\\?"?(?:src|imageDataService)\\?"?\s*:\s*\\?"(https:(?:\\\/|\/){2}img\d*\.idealista\.com.*?)\\?"/g)]
    .map((m) => m[1].replace(/\\\//g, '/'));
  const byFile = new Map();
  for (const u of photoUrls) {
    const file = u.split('/').pop();
    const prev = byFile.get(file);
    if (prev == null || (!/\/blur\/WEB_DETAIL\//.test(prev) && /\/blur\/WEB_DETAIL\//.test(u))) {
      byFile.set(file, u);
    }
  }
  out.photos = [...byFile.values()].slice(0, 40);

  const featBlock = (html.match(/details-property_features[\s\S]{0,3000}?<\/ul>/) || [])[0] || '';
  out.features = [...featBlock.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)]
    .map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter(Boolean)
    .slice(0, 25);

  const comment = (html.match(/<div[^>]*class="comment"[^>]*>[\s\S]{0,6000}?<\/div>/) || [])[0] || '';
  out.description = decodeEntities(
    comment.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  ).slice(0, 4000);

  const headerMap = (html.match(/id="headerMap"[\s\S]{0,2000}?<\/ul>/) || [])[0] || '';
  out.locationLines = [...headerMap.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)]
    .map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter(Boolean);
  return out;
}

/** /mapa subpage: coordinates from the static map URL + precision enum. */
export function parseMapaHtml(html) {
  const center = html.match(/center=(-?\d+\.\d+)%2C(-?\d+\.\d+)/) || html.match(/center=(-?\d+\.\d+),(-?\d+\.\d+)/);
  const mv = (html.match(/markerVisible['"]?\s*[:=]\s*['"]?(\d+)/) || [])[1];
  const zoom = (html.match(/[?&]zoom=(\d+)/) || [])[1];
  const markerVisible = mv != null ? Number(mv) : null;
  return {
    lat: center ? Number(center[1]) : null,
    lng: center ? Number(center[2]) : null,
    markerVisible,
    zoomHint: zoom != null ? Number(zoom) : null,
    precision: markerVisible != null && markerVisible >= 3 ? 'district' : markerVisible === 2 ? 'street' : 'exact',
  };
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}
