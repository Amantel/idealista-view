// patchright: drop-in Playwright replacement with automation traces removed
// (CDP fingerprints, navigator.webdriver) — idealista runs DataDome
import { chromium } from 'patchright';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, expandHome, ROOT } from '../lib/config.js';
import { getDb, closeMongo } from '../lib/mongo.js';
import { isBlocked, extractSearchPage } from './extract.js';
import { parseDetailHtml, parseMapaHtml } from './parse-html.js';

const cfg = loadConfig();
const DEBUG_DIR = path.join(ROOT, 'data', 'debug');
mkdirSync(DEBUG_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () =>
  sleep(cfg.scraper.pauseMsMin + Math.random() * (cfg.scraper.pauseMsMax - cfg.scraper.pauseMsMin));

async function dumpDebug(page, tag) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try {
    writeFileSync(path.join(DEBUG_DIR, `${tag}-${stamp}.html`), await page.content());
    await page.screenshot({ path: path.join(DEBUG_DIR, `${tag}-${stamp}.png`), fullPage: false });
  } catch (e) {
    console.error('debug dump failed:', e.message);
  }
}

async function guard(page, tag) {
  if (await isBlocked(page)) {
    await dumpDebug(page, `blocked-${tag}`);
    throw new Error(`BLOCKED by anti-bot on ${tag} — stopping. Debug dump in data/debug/`);
  }
}

async function scrapeSearch(page, search, db) {
  const seen = new Set();
  for (const startUrl of search.idealistaUrls) {
    let url = startUrl;
    let pageNum = 1;
    while (url) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await pause();
      await guard(page, `search-${search.key}-p${pageNum}`);
      let parsed;
      try {
        parsed = await extractSearchPage(page);
      } catch (e) {
        await dumpDebug(page, `parse-fail-search-${search.key}`);
        console.error(`search parse failed (${search.key} p${pageNum}):`, e.message);
        break;
      }
      if (parsed.items.length === 0 && pageNum === 1) {
        await dumpDebug(page, `empty-search-${search.key}`);
        console.warn(`search ${search.key}: 0 items on first page — selectors may have changed`);
      }
      for (const it of parsed.items) seen.add(it.id);
      console.log(`  ${search.key} p${pageNum}: ${parsed.items.length} items`);
      url = parsed.next ? new URL(parsed.next, 'https://www.idealista.com').href : null;
      pageNum += 1;
    }
  }
  return seen;
}

/**
 * Fetch detail + /mapa as raw HTML via same-origin fetch from the page
 * context — no page renders, no subresource storms. Coordinates live in the
 * static-map URL inside the raw /mapa HTML (see parse-html.js).
 */
async function scrapeDetail(page, id, searchKey, db) {
  const url = `https://www.idealista.com/en/inmueble/${id}/`;
  const { detailHtml, mapaHtml } = await page.evaluate(async (listingId) => {
    const get = async (u) => {
      const r = await fetch(u);
      return { status: r.status, text: await r.text() };
    };
    const d = await get(`/en/inmueble/${listingId}/`);
    const m = await get(`/en/inmueble/${listingId}/mapa`);
    return { detailHtml: d, mapaHtml: m };
  }, id);
  await pause();

  for (const [tag, res] of [['detail', detailHtml], ['mapa', mapaHtml]]) {
    if (res.status === 403 || /captcha-delivery|Desliza hacia/i.test(res.text.slice(0, 20000))) {
      throw new Error(`BLOCKED by anti-bot on ${tag}-${id} — stopping.`);
    }
  }

  const detail = parseDetailHtml(detailHtml.text);
  const coords = parseMapaHtml(mapaHtml.text);
  if (coords.lat == null) {
    writeFileSync(path.join(DEBUG_DIR, `no-coords-${id}.html`), mapaHtml.text);
  }

  const now = new Date();
  await db.collection('listings').updateOne(
    { idealistaId: id },
    {
      $set: {
        searchKey,
        url,
        title: detail.title,
        price: detail.price,
        features: detail.features,
        photos: detail.photos,
        description: detail.description,
        locationLines: detail.locationLines,
        loc: coords.lat != null ? { type: 'Point', coordinates: [coords.lng, coords.lat] } : null,
        locPrecision: coords.precision,
        markerVisible: coords.markerVisible,
        zoomHint: coords.zoomHint,
        lastSeen: now,
        status: 'active',
      },
      $setOnInsert: { idealistaId: id, firstSeen: now, liked: false, hidden: false },
      $unset: { commute: '' },
    },
    { upsert: true }
  );
  console.log(`  saved ${id}: ${detail.title?.slice(0, 50)} (${coords.precision})`);
}

async function loginMode() {
  const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
    headless: false,
    viewport: null, // real window size — resizable, cookie banners fit
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://www.idealista.com/en/');
  console.log('Окно открыто. Залогинься на idealista (и пройди капчу, если появится).');
  console.log('Когда закончишь — просто закрой окно браузера.');
  await new Promise((resolve) => ctx.on('close', resolve));
  console.log('Профиль сохранён.');
}

async function main() {
  if (process.argv.includes('--login')) return loginMode();
  const db = await getDb();
  const searchesPath = path.join(ROOT, 'data', 'searches.json');
  const searches = existsSync(searchesPath)
    ? JSON.parse(readFileSync(searchesPath, 'utf8'))
    : await db.collection('searches').find().toArray();
  if (!searches.length) throw new Error('No searches defined — run zone-builder first');

  const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
    headless: false,
    viewport: null, // real window size — resizable, cookie banners fit
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  try {
    for (const search of searches) {
      console.log(`search: ${search.key}`);
      const liveIds = await scrapeSearch(page, search, db);

      const known = new Set(
        (await db.collection('listings')
          .find({ searchKey: search.key, status: 'active' }, { projection: { idealistaId: 1 } })
          .toArray()).map((d) => d.idealistaId)
      );
      const fresh = [...liveIds].filter((id) => !known.has(id));
      console.log(`  ${liveIds.size} live, ${fresh.length} new`);

      // Details in parallel tabs — each worker owns one page, pulls from a
      // shared queue. Politeness pauses stay per-tab.
      const queue = [...fresh];
      const nTabs = Math.max(1, Math.min(cfg.scraper.maxTabs, queue.length));
      const workers = [];
      for (let w = 0; w < nTabs; w += 1) {
        workers.push(
          (async () => {
            const tab = w === 0 ? page : await page.context().newPage();
            try {
              for (let id = queue.shift(); id != null; id = queue.shift()) {
                try {
                  await scrapeDetail(tab, id, search.key, db);
                } catch (e) {
                  if (/BLOCKED/.test(e.message)) throw e;
                  console.error(`  detail ${id} failed: ${e.message.slice(0, 120)}`);
                }
              }
            } finally {
              if (w !== 0) await tab.close();
            }
          })()
        );
      }
      await Promise.all(workers);

      const goneIds = [...known].filter((id) => !liveIds.has(id));
      if (goneIds.length) {
        await db.collection('listings').updateMany(
          { idealistaId: { $in: goneIds } },
          { $set: { status: 'gone', goneAt: new Date() } }
        );
        console.log(`  marked gone: ${goneIds.length}`);
      }
    }
  } finally {
    await ctx.close();
    await closeMongo();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
