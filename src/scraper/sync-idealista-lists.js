/**
 * Pull the user's idealista Favourites / Discarded lists into local flags:
 * favourites → liked=true, discarded → hidden=true (one-way, idealista → us).
 * List URLs are discovered from the homepage nav (locale-proof).
 *
 * Usage: node src/scraper/sync-idealista-lists.js
 */
import { chromium } from 'patchright';
import { loadConfig, expandHome } from '../lib/config.js';
import { getDb, closeMongo } from '../lib/mongo.js';

const cfg = loadConfig();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function collectIds(page, startUrl, tag) {
  const ids = new Set();
  let url = startUrl;
  let guard = 0;
  while (url && guard < 20) {
    guard += 1;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await sleep(2500 + Math.random() * 2000);
    const { pageIds, next, blocked } = await page.evaluate(() => {
      const html = document.documentElement.innerHTML;
      if (/captcha-delivery|Desliza hacia/i.test(html.slice(0, 20000))) {
        return { pageIds: [], next: null, blocked: true };
      }
      const pageIds = [
        ...new Set(
          [...document.querySelectorAll('article[data-element-id], article[data-adid], a[href*="/inmueble/"]')]
            .map((el) => el.dataset?.elementId || el.dataset?.adid ||
              (el.getAttribute?.('href')?.match(/inmueble\/(\d+)/) || [])[1])
            .filter(Boolean)
        ),
      ];
      const next = document.querySelector('.pagination .next a')?.getAttribute('href') || null;
      return { pageIds, next, blocked: false };
    });
    if (blocked) throw new Error(`BLOCKED on ${tag} — stopping sync`);
    for (const id of pageIds) ids.add(id);
    console.log(`  ${tag}: +${pageIds.length} (total ${ids.size})`);
    url = next ? new URL(next, 'https://www.idealista.com').href : null;
  }
  return ids;
}

async function main() {
  const db = await getDb();
  const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
    headless: false,
    viewport: null,
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  try {
    await page.goto('https://www.idealista.com/en/', { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    const nav = await page.evaluate(() => {
      const links = [...document.querySelectorAll('a')].map((a) => ({
        href: a.getAttribute('href') || '',
        text: (a.textContent || '').trim().toLowerCase(),
      }));
      const fav = links.find((l) => /favou?rite|favorito/.test(l.href + ' ' + l.text))?.href || null;
      const disc = links.find((l) => /discard|descartad/.test(l.href + ' ' + l.text))?.href || null;
      return { fav, disc };
    });
    console.log('nav:', JSON.stringify(nav));

    let liked = 0;
    let hidden = 0;
    if (nav.fav) {
      const favIds = await collectIds(page, new URL(nav.fav, 'https://www.idealista.com').href, 'favourites');
      if (favIds.size) {
        const r = await db.collection('listings').updateMany(
          { idealistaId: { $in: [...favIds] } },
          { $set: { liked: true, likedSource: 'idealista' } }
        );
        liked = r.modifiedCount;
        console.log(`favourites on idealista: ${favIds.size}, marked liked here: ${liked}`);
      }
    } else console.warn('favourites link not found in nav');

    if (nav.disc) {
      const discIds = await collectIds(page, new URL(nav.disc, 'https://www.idealista.com').href, 'discarded');
      if (discIds.size) {
        const r = await db.collection('listings').updateMany(
          { idealistaId: { $in: [...discIds] } },
          { $set: { hidden: true, hiddenSource: 'idealista' } }
        );
        hidden = r.modifiedCount;
        console.log(`discarded on idealista: ${discIds.size}, hidden here: ${hidden}`);
      }
    } else console.warn('discarded link not found in nav');

    console.log(`sync done: liked ${liked}, hidden ${hidden}`);
  } finally {
    await ctx.close();
    await closeMongo();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
