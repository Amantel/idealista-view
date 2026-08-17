import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const ROOT = root;

export function loadConfig() {
  return JSON.parse(readFileSync(path.join(root, 'config', 'default.json'), 'utf8'));
}

export function loadSearch(key) {
  return JSON.parse(readFileSync(path.join(root, 'config', 'searches', `${key}.json`), 'utf8'));
}

export function expandHome(p) {
  return p.startsWith('~') ? path.join(homedir(), p.slice(1)) : p;
}
