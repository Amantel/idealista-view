/**
 * Generate data/zones-preview.html — search zones on a real OSM map (Leaflet).
 * Layers: search zones, walk-only zone, origin stops (labeled, with route and
 * a Google Maps transit-directions link).
 * Usage: node src/zones/preview.js
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/config.js';
import { titleCaseName } from '../lib/text.js';

const searches = JSON.parse(readFileSync(path.join(ROOT, 'data', 'searches.json'), 'utf8'));
const s = searches[0];
const target = s.config.target;
for (const st of s.preview?.stops ?? []) st.name = titleCaseName(st.name);

const zonesGeo = {
  type: 'FeatureCollection',
  features: s.polygons.map((p, i) => ({ type: 'Feature', properties: { i }, geometry: p })),
};
const walkGeo = s.preview?.walkZone ?? null;
const stops = s.preview?.stops ?? [];

const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Зоны поиска — ${s.key}</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>html,body,#map{margin:0;height:100%}
.stop-label{background:rgba(255,255,255,.85);border:1px solid #999;border-radius:4px;padding:0 3px;font:11px sans-serif;white-space:nowrap}</style>
</head><body><div id="map"></div><script>
const map = L.map('map').setView([${target.lat}, ${target.lng}], 13);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {attribution: '© OpenStreetMap'}).addTo(map);

const zonesLayer = L.geoJSON(${JSON.stringify(zonesGeo)}, {style: {color: '#6d28d9', weight: 2, fillOpacity: 0.18}}).addTo(map);
const walkLayer = ${walkGeo ? `L.geoJSON(${JSON.stringify(walkGeo)}, {style: {color: '#059669', weight: 2, fillOpacity: 0.25}}).addTo(map)` : 'L.layerGroup()'};

const target = [${target.lat}, ${target.lng}];
L.circleMarker(target, {radius: 9, color: '#dc2626', fillColor: '#dc2626', fillOpacity: 1})
  .addTo(map).bindPopup(${JSON.stringify(target.name ?? s.config.target.name)});

const MODE_COLOR = {metro: '#2563eb', bus: '#d97706', rail: '#7c3aed'};
const stops = ${JSON.stringify(stops)};
const stopsLayer = L.layerGroup();
const labelsLayer = L.layerGroup();
for (const st of stops) {
  const gmaps = 'https://www.google.com/maps/dir/?api=1&origin=' + st.lat + ',' + st.lng +
    '&destination=${target.lat},${target.lng}&travelmode=transit';
  const html = '<b>' + st.name + '</b> (' + st.mode + ')<br>' +
    'до колледжа: <b>' + st.totalMin + ' мин</b>' + (st.transfers ? ' (1 пересадка)' : '') + '<br>' +
    st.route + '<br>круг у дома: ' + st.budgetMin + ' мин пешком<br>' +
    '<a href="' + gmaps + '" target="_blank">маршрут в Google Maps</a>';
  L.circleMarker([st.lat, st.lng], {radius: 5, color: MODE_COLOR[st.mode] || '#666', fillOpacity: 0.9})
    .bindPopup(html).addTo(stopsLayer);
  L.marker([st.lat, st.lng], {icon: L.divIcon({className: 'stop-label', html: st.name.slice(0, 22) + ' · ' + Math.round(st.totalMin) + 'м', iconAnchor: [-6, 8]}), interactive: false}).addTo(labelsLayer);
}
stopsLayer.addTo(map);
map.on('zoomend', () => {
  if (map.getZoom() >= 14) { labelsLayer.addTo(map); } else { map.removeLayer(labelsLayer); }
});

L.control.layers(null, {
  'Зоны поиска': zonesLayer,
  'Пешеходная зона': walkLayer,
  'Остановки (время)': stopsLayer,
  'Подписи остановок': labelsLayer,
}, {collapsed: false}).addTo(map);
</script></body></html>`;

const out = path.join(ROOT, 'data', 'zones-preview.html');
writeFileSync(out, html);
console.log('written:', out, `(${stops.length} stops)`);
