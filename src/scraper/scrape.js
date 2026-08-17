// patchright: drop-in Playwright replacement with automation traces removed
// (CDP fingerprints, navigator.webdriver) — idealista runs DataDome
import { chromium } from 'patchright';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, expandHome, ROOT } from '../lib/config.js';
import { getDb, closeMongo } from '../lib/mongo.js';
import { isBlocked, extractSearchPage } from './extract.js';
import { parseDetailHtml, parseMapaHtml } from './parse-html.js';
import { extractPins, isPinsAjaxUrl } from './map-pins.js';
import { decodeShape } from '../lib/shape.js';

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
 * Load the map view of each search URL once and harvest ALL listing pins from
 * the listingmapajaxgrouped ajax the page fires to draw its markers. One page
 * load replaces up to hundreds of per-listing /mapa fetches; ids missing here
 * (e.g. clustered away at the served zoom) fall back to /mapa in scrapeDetail.
 */
export async function captureMapPins(page, search) {
  const pins = new Map();
  let ajaxUrl = null; // page's own pins-ajax URL — the param template (uid + filters)
  const merge = (json) => {
    let added = 0;
    for (const [id, coords] of extractPins(json)) {
      if (!pins.has(id)) { pins.set(id, coords); added += 1; }
    }
    return added;
  };
  const onResponse = async (res) => {
    if (!isPinsAjaxUrl(res.url()) || res.status() !== 200) return;
    ajaxUrl = res.url();
    try {
      merge(JSON.parse(await res.text()));
    } catch { /* non-JSON or stream already closed */ }
  };

  const shapeUrls = search.idealistaUrls.filter((u) => u.includes('/?shape='));
  if (shapeUrls.length === 0) return pins;

  // Step 1: obtain the ajax template. Filters are identical across a search's
  // URLs, so ONE map page firing its pins ajax is enough. The ajax fires only
  // on zoom/move (verified live) — load a map view and nudge until it lands.
  page.on('response', onResponse);
  try {
    for (const startUrl of shapeUrls) {
      if (ajaxUrl != null) break;
      const mapUrl = startUrl.replace('/?shape=', '/mapa-google?shape=');
      await page.goto(mapUrl, { waitUntil: 'domcontentloaded' });
      await pause();
      await guard(page, `map-${search.key}`);
      await page.waitForTimeout(8000);
      for (let nudge = 0; nudge < 4 && ajaxUrl == null; nudge += 1) {
        try {
          const vp = page.viewportSize() || { width: 1280, height: 800 };
          await page.mouse.move(vp.width * 0.6, vp.height * 0.5);
          await page.mouse.wheel(0, nudge % 2 === 0 ? -300 : 300);
        } catch { /* window resized/closed mid-nudge */ }
        await page.waitForTimeout(6000);
      }
    }

    if (ajaxUrl == null) {
      console.warn('  no pins ajax observed on any map view — no template');
      return pins;
    }

    // Step 2: fetch every polygon's markers directly through the template:
    // swap `shape`, set a bbox covering the whole ring (the endpoint returns
    // shape ∩ bbox — verified live, ~1100 markers in one payload, no zoom
    // clustering, no result cap).
    for (const startUrl of shapeUrls) {
      const rawShape = new URL(startUrl).searchParams.get('shape'); // decoded ((polyline))
      const ring = decodeShape(rawShape);
      const lats = ring.map(([, lat]) => lat);
      const lngs = ring.map(([lng]) => lng);
      const pad = 0.01;
      try {
        const body = await page.evaluate(async ({ u, shape, ne, sw }) => {
          const url = new URL(u, location.origin);
          url.searchParams.set('shape', shape);
          url.searchParams.set('zoom', '16');
          url.searchParams.set('northEast', ne);
          url.searchParams.set('southWest', sw);
          const r = await fetch(url, { headers: { accept: '*/*' } });
          return r.ok ? await r.json() : { result: `http ${r.status}` };
        }, {
          u: ajaxUrl,
          shape: rawShape,
          ne: `${Math.max(...lats) + pad}, ${Math.max(...lngs) + pad}`,
          sw: `${Math.min(...lats) - pad}, ${Math.min(...lngs) - pad}`,
        });
        const added = merge(body);
        const items = body.data?.map?.items?.length ?? 'n/a';
        console.log(`  pins fetch: result=${body.result} items=${items} added=${added}`);
        if (body.result !== 'ok') {
          writeFileSync(
            path.join(DEBUG_DIR, `pins-fetch-fail-${Date.now()}.json`),
            JSON.stringify(body, null, 2)
          );
        }
      } catch (e) {
        console.warn(`  pins fetch failed: ${e.message.slice(0, 100)}`);
      }
      await pause();
    }
  } finally {
    page.off('response', onResponse);
  }
  console.log(`  map pins: ${pins.size}`);
  return pins;
}

/**
 * Fetch detail + /mapa as raw HTML via same-origin fetch from the page
 * context — no page renders, no subresource storms. Coordinates live in the
 * static-map URL inside the raw /mapa HTML (see parse-html.js).
 */
async function scrapeDetail(page, id, searchKey, db, pin) {
  const url = `https://www.idealista.com/en/inmueble/${id}/`;
  // With a map pin in hand the /mapa fetch is redundant — halves the traffic.
  const { detailHtml, mapaHtml } = await page.evaluate(async ({ listingId, wantMapa }) => {
    const get = async (u) => {
      const r = await fetch(u);
      return { status: r.status, text: await r.text() };
    };
    const d = await get(`/en/inmueble/${listingId}/`);
    const m = wantMapa ? await get(`/en/inmueble/${listingId}/mapa`) : null;
    return { detailHtml: d, mapaHtml: m };
  }, { listingId: id, wantMapa: pin == null });
  await pause();

  for (const [tag, res] of [['detail', detailHtml], ['mapa', mapaHtml]]) {
    if (res && (res.status === 403 || /captcha-delivery|Desliza hacia/i.test(res.text.slice(0, 20000)))) {
      throw new Error(`BLOCKED by anti-bot on ${tag}-${id} — stopping.`);
    }
  }

  const detail = parseDetailHtml(detailHtml.text);
  const coords = pin != null
    ? { lat: pin.lat, lng: pin.lng, markerVisible: null, zoomHint: null, precision: 'approx', pinType: pin.type ?? null }
    : parseMapaHtml(mapaHtml.text);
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
        locPinType: coords.pinType ?? null,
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
      // Pins first: one map view per ring yields ALL ids + coords in one ajax
      // (no zoom clustering, no result cap — verified live). List pagination
      // only remains as a fallback when the map yields nothing.
      const pins = await captureMapPins(page, search);
      let liveIds;
      if (pins.size > 0) {
        liveIds = new Set(pins.keys());
      } else {
        console.warn('  no pins captured — falling back to list pagination');
        liveIds = await scrapeSearch(page, search, db);
      }

      const known = new Set(
        (await db.collection('listings')
          .find({ searchKey: search.key, status: 'active' }, { projection: { idealistaId: 1 } })
          .toArray()).map((d) => d.idealistaId)
      );
      const fresh = [...liveIds].filter((id) => !known.has(id));
      console.log(`  ${liveIds.size} live, ${fresh.length} new`);

      // Refresh coords of already-known listings from the pins: /mapa center
      // coords are blurred (street/district) and drift outside the small
      // transit-island polygons; pin coords match what idealista itself
      // draws. Exact coords stay untouched.
      if (pins.size > 0) {
        const ops = [...pins]
          .filter(([id]) => known.has(id))
          .map(([id, p]) => ({
            updateOne: {
              filter: { idealistaId: id, locPrecision: { $ne: 'exact' } },
              update: {
                $set: {
                  loc: { type: 'Point', coordinates: [p.lng, p.lat] },
                  locPrecision: 'approx',
                  locPinType: p.type ?? null,
                },
                // Moved point => stale commute; enrich.js recomputes.
                $unset: { commute: '' },
              },
            },
          }));
        if (ops.length > 0) {
          const res = await db.collection('listings').bulkWrite(ops, { ordered: false });
          console.log(`  coords refreshed from pins: ${res.modifiedCount}`);
        }
      }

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
                  await scrapeDetail(tab, id, search.key, db, pins.get(id) ?? null);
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
      // Sanity brake: a run that sees less than half of the known listings is
      // far more likely a broken capture than a mass delisting. Don't turn a
      // scraper bug into mass gone-marking (happened once: viewport-cropped
      // pins ajax yielded 37 liveIds and wrongly buried 745 listings).
      if (goneIds.length > 0 && liveIds.size < known.size * 0.5) {
        console.warn(`  SUSPICIOUS: only ${liveIds.size} live vs ${known.size} known — skipping gone-marking`);
      } else if (goneIds.length) {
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

import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
