/**
 * Re-fetch detail pages for already-stored listings and refresh their photos
 * (and description — same parse, same fetch). Needed once: the old photo regex
 * missed JSON-escaped gallery URLs, capping everything at ~3 photos.
 *
 *   node src/scraper/rescrape-photos.js --id 112296589   # single listing, verbose
 *   node src/scraper/rescrape-photos.js                  # all active with <= 3 photos
 *   node src/scraper/rescrape-photos.js --all            # all active
 *
 * Stops immediately on an anti-bot block (DataDome). Politeness pauses from
 * config/default.json apply per fetch.
 */
import { chromium } from 'patchright';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, expandHome, ROOT } from '../lib/config.js';
import { getDb, closeMongo } from '../lib/mongo.js';
import { parseDetailHtml } from './parse-html.js';

const cfg = loadConfig();
const DEBUG_DIR = path.join(ROOT, 'data', 'debug');
mkdirSync(DEBUG_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () =>
  sleep(cfg.scraper.pauseMsMin + Math.random() * (cfg.scraper.pauseMsMax - cfg.scraper.pauseMsMin));

const argId = (process.argv.indexOf('--id') + 1 || NaN) && process.argv[process.argv.indexOf('--id') + 1];
const all = process.argv.includes('--all');

const db = await getDb();
const query = argId
  ? { idealistaId: String(argId) }
  : all
    ? { status: 'active' }
    : { status: 'active', $expr: { $lte: [{ $size: { $ifNull: ['$photos', []] } }, 3] } };
const targets = await db.collection('listings')
  .find(query, { projection: { idealistaId: 1, photos: 1 } })
  .toArray();
console.log(`targets: ${targets.length}`);
if (targets.length === 0) {
  await closeMongo();
  process.exit(0);
}

const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
  headless: false,
  viewport: null,
});
const page = ctx.pages()[0] || (await ctx.newPage());

// Warm up on the home page — also our block canary.
await page.goto('https://www.idealista.com/en/', { waitUntil: 'domcontentloaded' });
await sleep(3000);
const blockedNow = await page.evaluate(() =>
  /geo\.captcha-delivery\.com|Desliza hacia la derecha|uso indebido|acceso se ha bloqueado/i
    .test(document.documentElement.innerHTML.slice(0, 20000)));
if (blockedNow) {
  console.error('STILL BLOCKED — home page shows the DataDome ban. Try later.');
  await ctx.close();
  await closeMongo();
  process.exit(2);
}

let updated = 0;
try {
  for (const t of targets) {
    const id = t.idealistaId;
    const res = await page.evaluate(async (listingId) => {
      const r = await fetch(`/en/inmueble/${listingId}/`);
      return { status: r.status, text: await r.text() };
    }, id);
    await pause();
    if (res.status === 403 || /captcha-delivery|Desliza hacia|uso indebido/i.test(res.text.slice(0, 20000))) {
      throw new Error(`BLOCKED by anti-bot on detail-${id} — stopping after ${updated} updates.`);
    }
    if (res.status !== 200) {
      console.warn(`  ${id}: HTTP ${res.status}, skipped`);
      continue;
    }
    const detail = parseDetailHtml(res.text);
    if (argId) {
      writeFileSync(path.join(DEBUG_DIR, `detail-${id}.html`), res.text);
      console.log(`  ${id}: photos ${t.photos?.length ?? 0} -> ${detail.photos.length}`);
      console.log(detail.photos.slice(0, 5));
      console.log(`  desc len: ${detail.description.length}; dump: data/debug/detail-${id}.html`);
    }
    if (detail.photos.length > (t.photos?.length ?? 0)) {
      await db.collection('listings').updateOne(
        { idealistaId: id },
        { $set: { photos: detail.photos, description: detail.description } }
      );
      updated += 1;
      if (!argId) console.log(`  ${id}: ${t.photos?.length ?? 0} -> ${detail.photos.length}`);
    } else if (!argId) {
      console.log(`  ${id}: no gain (${detail.photos.length})`);
    }
  }
} finally {
  console.log(`updated: ${updated}/${targets.length}`);
  await ctx.close();
  await closeMongo();
}
