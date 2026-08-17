/** Run captureMapPins alone (no DB writes) to debug pin coverage. */
import { chromium } from 'patchright';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, expandHome, ROOT } from '../lib/config.js';
import { captureMapPins } from './scrape.js';

const cfg = loadConfig();
const searches = JSON.parse(readFileSync(path.join(ROOT, 'data', 'searches.json'), 'utf8'));

const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
  headless: false,
  viewport: null,
});
const page = ctx.pages()[0] || (await ctx.newPage());
const pins = await captureMapPins(page, searches[0]);
console.log('TOTAL PINS:', pins.size);
await ctx.close();
