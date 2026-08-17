// AI listing review — headless Claude Code CLI (`claude -p --output-format json`).
// Usage: node src/ai/review.js [--all] [--limit N] [--id <idealistaId>]
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDb, closeMongo } from '../lib/mongo.js';
import { ROOT } from '../lib/config.js';

const MAX_PHOTOS = 6;
const TIMEOUT_MS = 120_000;
const CONCURRENCY = 2;
const DEFAULT_LIMIT = 20;
const VERDICTS = new Set(['good', 'ok', 'bad', 'suspicious']);

// ---------- pure parts (unit-tested) ----------

export function descHash(description) {
  return createHash('sha1').update(String(description ?? '')).digest('hex');
}

/**
 * Does this listing need a (re-)review?
 * - no `ai` at all → yes
 * - previous run errored → no (retry only via --all)
 * - price or description changed since ai.checkedAt → yes
 */
export function needsReview(listing) {
  const ai = listing.ai;
  if (!ai) return true;
  if (ai.verdict === 'error') return false;
  if (ai.priceAtCheck !== listing.price) return true;
  if (ai.descHashAtCheck !== descHash(listing.description)) return true;
  return false;
}

export const DEFAULT_PROFILE =
  'Краткосрочная аренда ~2 месяца с 1 сентября; нужна тихая квартира; дорога до школы в Chamberí критична.';

export function buildPrompt(listing, profile = DEFAULT_PROFILE) {
  const photos = (listing.photos ?? []).slice(0, MAX_PHOTOS);
  const lines = [
    `Ты оцениваешь объявление аренды квартиры в Мадриде. Наш кейс: ${profile.trim()}`,
    '',
    'Объявление:',
    `Заголовок: ${listing.title ?? '—'}`,
    `Цена: ${listing.price ?? '—'} €/мес`,
    `Адрес: ${(listing.locationLines ?? []).join(', ') || '—'}`,
    `Дорога до школы: ${listing.commute?.text ?? 'не посчитана'}`,
    `Характеристики: ${(listing.features ?? []).join('; ') || '—'}`,
    `Описание: ${String(listing.description ?? '—').slice(0, 2500)}`,
  ];
  if (photos.length) {
    lines.push('', `Фото (${photos.length} шт.) — посмотри их по ссылкам (можешь скачивать/открывать URL); если фото недоступны, оцени только по тексту и отметь это в summary:`);
    photos.forEach((u, i) => lines.push(`${i + 1}. ${u}`));
  } else {
    lines.push('', 'Фото в объявлении нет — это само по себе настораживает.');
  }
  lines.push(
    '',
    'ОБЯЗАТЕЛЬНО оцени адекватность цены для этого района Мадрида (август 2026, рынок краткосрочной аренды): явно ниже рынка — красный флаг (палево), явно выше — отметь переплату; в summary одной фразой дай вердикт по цене (например «цена по рынку для Chamberí» / «подозрительно дёшево для Almagro»).',
    '',
    'Проверь признаки скама и качества: подозрительно низкая цена для района; стоковые или чужие фото; просьбы писать в WhatsApp/Telegram или на внешнюю почту; требование депозита/оплаты до просмотра; несоответствие фото и описания; признаки скрытых дефектов (нет фото ключевых комнат, тёмные/размытые снимки, уклончивые формулировки). Отдельно оцени пригодность под наш кейс (описан выше).',
    '',
    'Ответь СТРОГО одним JSON-объектом без пояснений и без markdown-ограждений:',
    '{"verdict": "good"|"ok"|"bad"|"suspicious", "score": <целое 1-10>, "summary": "<1-2 фразы по-русски>", "redFlags": ["<по-русски>", ...]}',
  );
  return lines.join('\n');
}

/**
 * Extract the model's JSON verdict from raw model text.
 * Tolerates ```json fences, prose around the object, trailing noise.
 */
export function extractModelJson(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('empty model result');
  const candidates = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1]);
  candidates.push(text);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    let obj;
    try {
      obj = JSON.parse(c.trim());
    } catch { continue; /* try next candidate */ }
    if (obj && typeof obj === 'object') return validateVerdict(obj); // validation errors propagate
  }
  throw new Error(`no parseable JSON in model result: ${text.slice(0, 200)}`);
}

function validateVerdict(obj) {
  if (!VERDICTS.has(obj.verdict)) throw new Error(`bad verdict: ${JSON.stringify(obj.verdict)}`);
  const score = Number(obj.score);
  if (!Number.isFinite(score) || score < 1 || score > 10) throw new Error(`bad score: ${obj.score}`);
  return {
    verdict: obj.verdict,
    score: Math.round(score),
    summary: String(obj.summary ?? ''),
    redFlags: Array.isArray(obj.redFlags) ? obj.redFlags.map(String) : [],
  };
}

/** Parse the `claude --output-format json` envelope and then the model JSON inside it. */
export function parseCliOutput(stdout) {
  let envelope;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw new Error(`claude CLI returned non-JSON output: ${String(stdout).slice(0, 200)}`);
  }
  if (envelope.is_error) throw new Error(`claude CLI error: ${String(envelope.result).slice(0, 300)}`);
  if (typeof envelope.result !== 'string') throw new Error('claude CLI envelope has no `result` field');
  return extractModelJson(envelope.result);
}

/**
 * Review one listing. `exec` is injectable for tests:
 * async (prompt) => stdout of `claude -p <prompt> --output-format json`.
 * Returns the `ai` sub-document to store (success or error form).
 */
export async function reviewListing(listing, exec = runClaude) {
  const prompt = buildPrompt(listing, loadProfile());
  const base = { checkedAt: new Date(), priceAtCheck: listing.price, descHashAtCheck: descHash(listing.description) };
  try {
    const stdout = await exec(prompt);
    return { ...parseCliOutput(stdout), ...base };
  } catch (err) {
    return { verdict: 'error', error: String(err.message ?? err).slice(0, 500), checkedAt: base.checkedAt };
  }
}

// ---------- side-effectful parts ----------

/** User-editable review profile (config/ai-profile.txt); web UI edits it. */
export function profilePath() {
  return path.join(ROOT, 'config', 'ai-profile.txt');
}

export function loadProfile() {
  try {
    const text = readFileSync(profilePath(), 'utf8').trim();
    return text || DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function saveProfile(text) {
  writeFileSync(profilePath(), String(text).trim() + '\n');
}

/**
 * Review a single listing by idealistaId, store the result in listings.ai, return it.
 * Used by the CLI (--id) and the web endpoint POST /api/listings/:id/ai-review.
 */
export async function reviewOne(db, idealistaId, exec = runClaude) {
  const listing = await db.collection('listings').findOne({ idealistaId: String(idealistaId) });
  if (!listing) throw new Error(`listing ${idealistaId} not found`);
  const ai = await reviewListing(listing, exec);
  await db.collection('listings').updateOne({ idealistaId: listing.idealistaId }, { $set: { ai } });
  return ai;
}

function runClaude(prompt) {
  return new Promise((resolve, reject) => {
    execFile(
      'claude',
      ['-p', prompt, '--output-format', 'json', '--allowedTools', 'WebFetch'],
      { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => {
        if (err && !stdout) return reject(new Error(err.killed ? `timeout after ${TIMEOUT_MS / 1000}s` : err.message));
        resolve(stdout);
      },
    );
  });
}

export function parseArgs(argv) {
  const args = { all: false, limit: DEFAULT_LIMIT, id: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--all') args.all = true;
    else if (argv[i] === '--limit') args.limit = Number(argv[++i]);
    else if (argv[i] === '--id') args.id = String(argv[++i]);
  }
  if (!Number.isFinite(args.limit) || args.limit < 1) args.limit = DEFAULT_LIMIT;
  return args;
}

async function selectCandidates(db, args) {
  const all = await db.collection('listings')
    .find({ status: { $ne: 'gone' } })
    .project({ idealistaId: 1, title: 1, price: 1, features: 1, description: 1, locationLines: 1, commute: 1, photos: 1, ai: 1 })
    .toArray();
  const due = args.all ? all : all.filter(needsReview);
  return due.slice(0, args.limit);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const db = await getDb();
  if (args.id) {
    const ai = await reviewOne(db, args.id);
    console.log(JSON.stringify(ai, null, 2));
    await closeMongo();
    if (ai.verdict === 'error') process.exit(1);
    return;
  }
  const candidates = await selectCandidates(db, args);
  console.log(`ai-review: ${candidates.length} listing(s) to review (limit ${args.limit}${args.all ? ', --all' : ''})`);

  let done = 0, errors = 0;
  const queue = [...candidates];
  async function worker() {
    for (let l = queue.shift(); l; l = queue.shift()) {
      const ai = await reviewListing(l);
      await db.collection('listings').updateOne({ idealistaId: l.idealistaId }, { $set: { ai } });
      done++;
      if (ai.verdict === 'error') {
        errors++;
        console.error(`  [${done}/${candidates.length}] ${l.idealistaId} ERROR: ${ai.error}`);
      } else {
        console.log(`  [${done}/${candidates.length}] ${l.idealistaId} ${ai.verdict} ${ai.score}/10 — ${ai.summary}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  console.log(`ai-review done: ${done - errors} ok, ${errors} errors`);
  await closeMongo();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(async (err) => {
    console.error('ai-review failed:', err.message);
    await closeMongo();
    process.exit(1);
  });
}
