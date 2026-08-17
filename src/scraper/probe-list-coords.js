/**
 * Probe: does the search-results LIST page embed per-listing coordinates?
 * If yes, the scraper can skip the per-listing /mapa page entirely.
 * Also lets the user clear a DataDome captcha manually if one appears.
 */
import { chromium } from 'patchright';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, expandHome, ROOT } from '../lib/config.js';

const cfg = loadConfig();
const searches = JSON.parse(readFileSync(path.join(ROOT, 'data', 'searches.json'), 'utf8'));
const mainUrl = [...searches[0].idealistaUrls].sort((a, b) => b.length - a.length)[0];

const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
  headless: false,
  viewport: null,
});
const page = ctx.pages()[0] || (await ctx.newPage());
await page.goto(mainUrl, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000);

const blocked = await page.evaluate(() =>
  /captcha-delivery|Desliza/i.test(document.documentElement.innerHTML.slice(0, 20000))
);
if (blocked) {
  console.log('CAPTCHA SHOWN — пройди слайдер в окне, жду до 3 минут…');
  await page.waitForFunction(
    () => !/captcha-delivery|Desliza/i.test(document.documentElement.innerHTML.slice(0, 20000)),
    null,
    { timeout: 300000 }
  );
  console.log('captcha cleared');
  await page.waitForTimeout(3000);
}

const info = await page.evaluate(() => {
  const out = { articles: document.querySelectorAll('article.item, article[data-element-id]').length };
  const a = document.querySelector('article.item, article[data-element-id]');
  out.articleAttrs = a ? [...a.attributes].map((x) => `${x.name}=${x.value.slice(0, 60)}`) : null;
  const html = document.documentElement.innerHTML;
  const patterns = {
    latitude: /latitude['"]?\s*[:=]\s*['"]?-?\d+\.\d{4,}/g,
    latLngPairs: /-?4[00]\.\d{4,}\s*,\s*-?3\.\d{4,}/g,
    jsonCoords: /"(lat|latitude|y)"\s*:\s*-?\d+\.\d{4,}/g,
  };
  out.hits = {};
  for (const [k, re] of Object.entries(patterns)) out.hits[k] = (html.match(re) || []).slice(0, 4);
  const scripts = [...document.scripts].map((s) => s.textContent).filter((t) => /items|listings|markers/.test(t) && /-?3\.\d{4,}/.test(t));
  out.scriptCandidates = scripts.map((t) => t.slice(0, 200));
  return out;
});
console.log(JSON.stringify(info, null, 1).slice(0, 2500));
await ctx.close();
