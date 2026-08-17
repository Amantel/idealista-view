import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const ROOT = root;

export function loadConfig() {
  const cfg = JSON.parse(readFileSync(path.join(root, 'config', 'default.json'), 'utf8'));
  // Escape hatch for a DataDome-flagged browser profile: point the scraper at
  // a fresh one without touching the config (solve the first captcha via
  // `npm run scrape -- --login`).
  if (process.env.IDEALISTA_PROFILE) cfg.scraper.profileDir = process.env.IDEALISTA_PROFILE;
  return cfg;
}

export function loadSearch(key) {
  return JSON.parse(readFileSync(path.join(root, 'config', 'searches', `${key}.json`), 'utf8'));
}

export function expandHome(p) {
  return p.startsWith('~') ? path.join(homedir(), p.slice(1)) : p;
}
