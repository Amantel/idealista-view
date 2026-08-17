/** Find the XHR that delivers coordinates on the /mapa subpage. */
import { chromium } from 'patchright';
import { loadConfig, expandHome } from '../lib/config.js';

const cfg = loadConfig();
const ctx = await chromium.launchPersistentContext(expandHome(cfg.scraper.profileDir), {
  headless: false,
  viewport: null,
});
const page = ctx.pages()[0] || (await ctx.newPage());

const responses = [];
page.on('response', async (res) => {
  const u = res.url();
  if (!/idealista\.com/.test(u)) return;
  if (/\.(png|jpg|jpeg|webp|css|js|svg|woff|gif|ico)(\?|$)/.test(u)) return;
  if (/tracking|utag|datadome|consent|toto|properties\?/.test(u)) return;
  try {
    const text = await res.text();
    if (/-?3\.\d{4,}/.test(text) && /4[00]\.\d{4,}/.test(text)) {
      responses.push({ url: u.slice(0, 160), snippet: text.slice(0, 300) });
    }
  } catch { /* binary/stream */ }
});

await page.goto('https://www.idealista.com/en/inmueble/112296589/mapa', { waitUntil: 'networkidle' });
await page.waitForTimeout(4000);

console.log('RESPONSES WITH MADRID COORDS:');
for (const r of responses) console.log('\n==', r.url, '\n', r.snippet.replace(/\s+/g, ' '));
await ctx.close();
