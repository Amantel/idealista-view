/**
 * One-off probe: open the (verified working) map-view search, observe how
 * idealista itself loads results — list links and XHR endpoints — so the
 * scraper can use the same mechanism.
 */
import { chromium } from 'patchright';
import { loadConfig, expandHome } from '../lib/config.js';

const cfg = loadConfig();
const MAP_URL =
  'https://www.idealista.com/en/areas/alquiler-viviendas/con-alquiler-temporal/mapa-google?shape=%28%28%7B_%7CuFhyaV%7DP%7DDcEqd%40Xc%7C%40lLiw%40fnAdkAmdAvsA%29%29';

const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
  headless: false,
  viewport: null,
});
const page = ctx.pages()[0] || (await ctx.newPage());

const xhrs = [];
page.on('request', (req) => {
  const u = req.url();
  if (/idealista\.com/.test(u) && !/\.(png|jpg|jpeg|webp|css|js|svg|woff|gif)(\?|$)/.test(u) && !/tracking|analytics|consent|utag|datadome/.test(u)) {
    xhrs.push(`${req.method()} ${u.slice(0, 180)}`);
  }
});

await page.goto(MAP_URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(6000);

const info = await page.evaluate(() => {
  const anchors = [...document.querySelectorAll('a')]
    .map((a) => ({ href: a.getAttribute('href'), text: (a.textContent || '').trim().slice(0, 50) }))
    .filter((a) => a.href && /alquiler|result|list|anuncio/i.test(a.href + a.text))
    .slice(0, 20);
  const buttons = [...document.querySelectorAll('button, [role=button]')]
    .map((b) => (b.textContent || '').trim().slice(0, 60))
    .filter((t) => t)
    .slice(0, 20);
  const counters = [...document.querySelectorAll('*')]
    .map((el) => (el.childElementCount === 0 ? (el.textContent || '').trim() : ''))
    .filter((t) => /\d+\s*(results?|anuncios?|homes?|properties)/i.test(t))
    .slice(0, 5);
  return { anchors, buttons, counters, title: document.title.slice(0, 60) };
});

console.log('TITLE:', info.title);
console.log('COUNTERS:', JSON.stringify(info.counters));
console.log('ANCHORS:');
for (const a of info.anchors) console.log(' ', a.text, '→', a.href?.slice(0, 140));
console.log('BUTTONS:', JSON.stringify(info.buttons));
console.log('XHRS:');
for (const x of xhrs.slice(0, 30)) console.log(' ', x);

await ctx.close();
