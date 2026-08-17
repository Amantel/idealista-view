/**
 * Probe the map-view pins XHR for an area (shape) search — passive variant.
 * Loads the mapa-google page and only *observes*: which listingcontroller
 * ajax the page fires on its own, with which params (shape, uid, zoom), and
 * what comes back. No hand-made fetches — after a DataDome 'bv' block those
 * make things worse. Dumps to data/debug/pins-*.txt + screenshot.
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
page.on('response', async (res) => {
  const u = res.url();
  if (!/idealista\.com\/[^?]*\.ajax/.test(u)) return;
  try {
    const text = await res.text();
    n += 1;
    writeFileSync(path.join(DEBUG_DIR, `pins-${String(n).padStart(2, '0')}.txt`),
      `URL: ${u}\nSTATUS: ${res.status()}\n\n${text}`);
    console.log(`[${n}] ${res.status()} len=${text.length} ${u.slice(0, 160)}`);
  } catch { /* binary/stream */ }
});

// Warm up like a human: home page first, pause, then the map.
await page.goto('https://www.idealista.com/en/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(5000 + Math.random() * 3000);
await page.goto(mapUrl, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(15000);

await page.screenshot({ path: path.join(DEBUG_DIR, 'pins-page.png') });
const blocked = await page.evaluate(() =>
  /geo\.captcha-delivery\.com|Desliza hacia la derecha|peticiones tuyas en poco tiempo/i
    .test(document.documentElement.innerHTML.slice(0, 20000)));
console.log('page blocked:', blocked, '| title:', await page.title());
console.log(`dumped ${n} ajax responses`);
await ctx.close();
