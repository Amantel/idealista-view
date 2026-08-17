/** Check whether the list-page "next" link keeps the shape param. */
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
await page.waitForTimeout(3000);

const info = await page.evaluate(() => {
  const count = (document.querySelector('h1')?.textContent || '').trim().slice(0, 100);
  const next = document.querySelector('.pagination .next a, a.icon-arrow-right-after')?.getAttribute('href');
  const pageLinks = [...document.querySelectorAll('.pagination a')].map((a) => a.getAttribute('href')).slice(0, 5);
  const articles = document.querySelectorAll('article.item, article[data-element-id]').length;
  return { count, articles, next, pageLinks };
});
console.log('h1:', info.count);
console.log('articles on p1:', info.articles);
console.log('next href:', info.next);
console.log('next has shape:', info.next ? info.next.includes('shape=') : null);
console.log('pagination links:', JSON.stringify(info.pageLinks, null, 1));
await ctx.close();
