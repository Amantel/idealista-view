import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPrompt,
  extractModelJson,
  parseCliOutput,
  needsReview,
  descHash,
  reviewListing,
  parseArgs,
} from '../src/ai/review.js';

const listing = {
  idealistaId: '103280996',
  title: 'Flat for rent in Calle de Sagasta',
  price: 1800,
  features: ['60 m²', '1 bedroom', 'Air conditioning'],
  description: 'Nice quiet flat near Chamberí.',
  locationLines: ['Calle de Sagasta', 'District Chamberí', 'Madrid'],
  commute: { text: '3 мин пешком → L4 ×2 → C1 ×5 = 28 мин' },
  photos: Array.from({ length: 9 }, (_, i) => `https://img4.idealista.com/p${i}.jpg`),
};

describe('buildPrompt', () => {
  test('includes title, price, address, commute, features, description', () => {
    const p = buildPrompt(listing);
    assert.match(p, /Flat for rent in Calle de Sagasta/);
    assert.match(p, /1800 €\/мес/);
    assert.match(p, /District Chamberí/);
    assert.match(p, /28 мин/);
    assert.match(p, /Air conditioning/);
    assert.match(p, /Nice quiet flat/);
  });

  test('caps photos at 6 and lists their URLs', () => {
    const p = buildPrompt(listing);
    assert.match(p, /Фото \(6 шт\.\)/);
    assert.match(p, /https:\/\/img4\.idealista\.com\/p5\.jpg/);
    assert.doesNotMatch(p, /p6\.jpg/);
  });

  test('flags listings without photos', () => {
    const p = buildPrompt({ ...listing, photos: [] });
    assert.match(p, /Фото в объявлении нет/);
  });

  test('requests strict JSON with the verdict schema', () => {
    const p = buildPrompt(listing);
    assert.match(p, /"verdict": "good"\|"ok"\|"bad"\|"suspicious"/);
  });
});

describe('extractModelJson', () => {
  const good = { verdict: 'ok', score: 7, summary: 'Норм', redFlags: ['цена низкая'] };

  test('parses plain JSON', () => {
    assert.deepEqual(extractModelJson(JSON.stringify(good)), good);
  });

  test('parses fenced ```json block', () => {
    const text = 'Вот ответ:\n```json\n' + JSON.stringify(good) + '\n```\nГотово.';
    assert.deepEqual(extractModelJson(text), good);
  });

  test('parses JSON buried in prose', () => {
    const text = 'Посмотрел фото. ' + JSON.stringify(good) + ' Надеюсь, помог!';
    assert.deepEqual(extractModelJson(text), good);
  });

  test('rejects invalid verdict and out-of-range score', () => {
    assert.throws(() => extractModelJson(JSON.stringify({ ...good, verdict: 'meh' })), /bad verdict/);
    assert.throws(() => extractModelJson(JSON.stringify({ ...good, score: 15 })), /bad score/);
  });

  test('throws on garbage', () => {
    assert.throws(() => extractModelJson('no json here'), /no parseable JSON/);
    assert.throws(() => extractModelJson(''), /empty/);
  });

  test('coerces missing redFlags and rounds score', () => {
    const r = extractModelJson('{"verdict":"good","score":8.6,"summary":"ок"}');
    assert.equal(r.score, 9);
    assert.deepEqual(r.redFlags, []);
  });
});

describe('parseCliOutput (claude CLI envelope)', () => {
  test('unwraps result field then parses model JSON', () => {
    const envelope = JSON.stringify({
      type: 'result', is_error: false,
      result: '```json\n{"verdict":"suspicious","score":3,"summary":"Скам-маркеры","redFlags":["депозит до просмотра"]}\n```',
    });
    const r = parseCliOutput(envelope);
    assert.equal(r.verdict, 'suspicious');
    assert.deepEqual(r.redFlags, ['депозит до просмотра']);
  });

  test('throws on is_error envelope and on non-JSON stdout', () => {
    assert.throws(() => parseCliOutput(JSON.stringify({ is_error: true, result: 'rate limited' })), /rate limited/);
    assert.throws(() => parseCliOutput('Segmentation fault'), /non-JSON/);
  });
});

describe('needsReview (change detection)', () => {
  const reviewed = {
    ...listing,
    ai: { verdict: 'good', score: 8, checkedAt: new Date(), priceAtCheck: 1800, descHashAtCheck: descHash(listing.description) },
  };

  test('true when ai missing', () => {
    assert.equal(needsReview(listing), true);
  });

  test('false when price and description unchanged', () => {
    assert.equal(needsReview(reviewed), false);
  });

  test('true when price changed since check', () => {
    assert.equal(needsReview({ ...reviewed, price: 1700 }), true);
  });

  test('true when description changed since check', () => {
    assert.equal(needsReview({ ...reviewed, description: 'Totally rewritten.' }), true);
  });

  test('false for previous error (retry only via --all)', () => {
    assert.equal(needsReview({ ...listing, ai: { verdict: 'error', error: 'timeout', checkedAt: new Date() } }), false);
  });
});

describe('reviewListing with injected exec (no real CLI)', () => {
  test('success: returns verdict plus check metadata', async () => {
    let seenPrompt;
    const exec = async (prompt) => {
      seenPrompt = prompt;
      return JSON.stringify({ is_error: false, result: '{"verdict":"good","score":9,"summary":"Отличный вариант","redFlags":[]}' });
    };
    const ai = await reviewListing(listing, exec);
    assert.equal(ai.verdict, 'good');
    assert.equal(ai.priceAtCheck, 1800);
    assert.equal(ai.descHashAtCheck, descHash(listing.description));
    assert.ok(ai.checkedAt instanceof Date);
    assert.match(seenPrompt, /Calle de Sagasta/);
  });

  test('failure: returns error verdict, does not throw', async () => {
    const ai = await reviewListing(listing, async () => { throw new Error('timeout after 120s'); });
    assert.equal(ai.verdict, 'error');
    assert.match(ai.error, /timeout/);
    assert.ok(ai.checkedAt instanceof Date);
  });
});

describe('parseArgs', () => {
  test('defaults, --all, --limit, --id', () => {
    assert.deepEqual(parseArgs([]), { all: false, limit: 20, id: null });
    assert.deepEqual(parseArgs(['--all', '--limit', '5']), { all: true, limit: 5, id: null });
    assert.deepEqual(parseArgs(['--id', '103280996']), { all: false, limit: 20, id: '103280996' });
    assert.equal(parseArgs(['--limit', 'nope']).limit, 20);
  });
});
