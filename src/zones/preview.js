/**
 * Generate data/zones-preview.html — search zones on a real OSM map (Leaflet).
 * Usage: node src/zones/preview.js [--search yermo]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/config.js';

const searches = JSON.parse(readFileSync(path.join(ROOT, 'data', 'searches.json'), 'utf8'));
const s = searches[0];
const target = s.config.target;

const geojson = {
  type: 'FeatureCollection',
  features: s.polygons.map((p, i) => ({ type: 'Feature', properties: { i }, geometry: p })),
};

const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Зоны поиска — ${s.key}</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>html,body,#map{margin:0;height:100%}</style>
</head><body><div id="map"></div><script>
const map = L.map('map').setView([${target.lat}, ${target.lng}], 12);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {attribution: '© OpenStreetMap'}).addTo(map);
const zones = ${JSON.stringify(geojson)};
L.geoJSON(zones, {style: {color: '#6d28d9', weight: 2, fillOpacity: 0.25}}).addTo(map);
L.circleMarker([${target.lat}, ${target.lng}], {radius: 9, color: '#dc2626', fillColor: '#dc2626', fillOpacity: 1})
  .addTo(map).bindPopup(${JSON.stringify(target.name)});
</script></body></html>`;

const out = path.join(ROOT, 'data', 'zones-preview.html');
writeFileSync(out, html);
console.log('written:', out);
