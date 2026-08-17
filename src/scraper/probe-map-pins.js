/**
 * Probe the map-view pins XHR for an area (shape) search.
 *
 * Known endpoint (captured from a live browser session, location-based search):
 *   /en/ajax/listingcontroller/listingmapajaxgrouped.ajax
 *     ?typology=1&operation=2&...&zoom=16&northEast=lat,lng&southWest=lat,lng
 *     &locationShortUris=...&shape=&uid=...
 * Questions this probe answers for the shape-search variant:
 *   1. What params does the page itself send (shape=? uid=? zoom=?)
 *   2. Response schema: id + lat/lng per pin, or clusters at low zoom?
 * Dumps everything to data/debug/pins-*.txt.
 */
import { chromium } from 'patchright';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, expandHome, ROOT } from '../lib/config.js';

const cfg = loadConfig();
const DEBUG_DIR = path.join(ROOT, 'data', 'debug');
mkdirSync(DEBUG_DIR, { recursive: true });

const searches = JSON.parse(readFileSync(path.join(ROOT, 'data', 'searches.json'), 'utf8'));
const listUrl = searches[0].idealistaUrls[0];
const mapUrl = listUrl.replace('/?shape=', '/mapa-google?shape=');
console.log('map url:', mapUrl);

const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
  headless: false,
  viewport: null,
});
const page = ctx.pages()[0] || (await ctx.newPage());

let n = 0;
const dump = (tag, body) => {
  n += 1;
  const file = path.join(DEBUG_DIR, `pins-${String(n).padStart(2, '0')}.txt`);
  writeFileSync(file, body);
  console.log(`[${n}] ${tag} -> ${path.basename(file)}`);
};

page.on('response', async (res) => {
  const u = res.url();
  if (!/idealista\.com.*(listingcontroller|\.ajax)/.test(u)) return;
  try {
    const text = await res.text();
    dump(`sniff ${res.status()} len=${text.length} ${u.slice(0, 180)}`, `URL: ${u}\nSTATUS: ${res.status()}\n\n${text}`);
  } catch { /* binary/stream */ }
});

await page.goto(mapUrl, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(12000);

// What uid does the page hold? (seen as a query param in live captures)
const uid = await page.evaluate(() => {
  const html = document.documentElement.innerHTML;
  const m = html.match(/uid['"=:\s]+([a-z0-9]{30,50})/i);
  return (window.config && (window.config.uid || window.config.userId)) || (m && m[1]) || null;
});
console.log('uid from page:', uid);

// Direct same-origin fetch of the grouped endpoint with our shape, wide bbox,
// at several zooms — shows whether low zoom clusters pins away.
const shapeParam = new URL(mapUrl).searchParams.get('shape'); // decoded by URL API
for (const zoom of [16, 13]) {
  try {
    const body = await page.evaluate(async ({ shapeParam, zoom, uid }) => {
      const qs = new URLSearchParams({
        typology: '1', operation: '2', freeText: '', locationUri: '',
        adfilter_pricemin: 'default', adfilter_price: 'default',
        adfilter_area: 'default', adfilter_areamax: 'default', adfilter_amenity: 'default',
        adfilter_published: 'default',
        device: 'desktop', zoom: String(zoom),
        northEast: '40.55, -3.55', southWest: '40.33, -3.85',
        locationShortUris: '', liveSearch: 'false',
        shape: shapeParam, uid: uid || '',
      });
      const r = await fetch(`/en/ajax/listingcontroller/listingmapajaxgrouped.ajax?${qs}`, {
        headers: { accept: '*/*', 'content-type': 'application/json' },
      });
      return { status: r.status, text: await r.text() };
    }, { shapeParam, zoom, uid });
    dump(`direct zoom=${zoom} status=${body.status} len=${body.text.length}`,
      `DIRECT zoom=${zoom} status=${body.status}\n\n${body.text}`);
  } catch (e) {
    console.log(`direct fetch zoom=${zoom} failed:`, e.message);
  }
  await page.waitForTimeout(3000);
}

console.log(`\ndumped ${n} responses to data/debug/pins-*.txt`);
await ctx.close();
