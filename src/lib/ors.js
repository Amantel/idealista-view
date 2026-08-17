import { loadConfig } from './config.js';

const cfg = loadConfig();

function apiKey() {
  const key = process.env[cfg.ors.apiKeyEnv];
  if (!key) throw new Error(`Missing ${cfg.ors.apiKeyEnv} — put it in .env`);
  return key;
}

/**
 * ORS isochrones. locations: up to 5 [lng,lat] pairs; rangesSec: up to 10 values.
 * Returns GeoJSON FeatureCollection. Free tier: 500 req/day, 20/min.
 */
export async function isochrones(locations, rangesSec, profile = 'foot-walking') {
  const res = await fetch(`${cfg.ors.baseUrl}/v2/isochrones/${profile}`, {
    method: 'POST',
    headers: { Authorization: apiKey(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ locations, range: rangesSec, range_type: 'time' }),
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`ORS ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export const ORS_MAX_LOCATIONS = 5;
