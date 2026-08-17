/* idealista-view — map page. Vanilla JS + Leaflet 1.9, no build step.
   Data: /api/map-data (zones + college) and /api/listings (dots). */

/* global L */

const state = {
  includeHidden: false, // «скрытые» checkbox — mirrors the list page toggle
  priceMax: null, // client-side refilter, same semantics as the list page
  rooms: null, // Set('estudio','1','2','3') or null = all — mirrors the list page
  listings: [],
  mapData: null,
};

/* Filter prefs are SHARED with the list page (same localStorage key):
   change a filter on either page, the other picks it up on load.
   Helpers mirror app.js — the pages are separate script files, no build step. */
const PREFS_KEY = 'idealista-view.filters.v1';

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function savePrefs(patch) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...(loadPrefs() ?? {}), ...patch }));
  } catch { /* storage unavailable — filters just won't persist */ }
}

function listingRoomsKey(listing) {
  const text = `${listing.title ?? ''} ${listing.features?.join(' ') ?? ''}`.toLowerCase();
  if (/studio|estudio/.test(text)) return 'estudio';
  const m = text.match(/(\d+)\s*(?:bed|dorm|hab)/);
  return m ? String(Math.min(Number(m[1]), 9)) : null;
}

let map;
let tiles;
let zonesLayer;
let markersLayer;

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

const cssVar = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const child of children) {
    if (child != null) node.append(child);
  }
  return node;
}

async function api(url) {
  const res = await fetch(url);
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch { /* keep status */ }
    throw new Error(msg);
  }
  return res.json();
}

/* ---------- geometry helpers ---------- */

/** Zone data may arrive as GeoJSON geometry, {coordinates} or a bare ring. */
function normalizeGeo(g) {
  if (!g) return null;
  if (g.type) return g;
  if (g.coordinates) return { type: 'Polygon', coordinates: g.coordinates };
  if (Array.isArray(g)) return { type: 'Polygon', coordinates: [g] };
  return null;
}

/* ---------- tiles: Carto Positron, «only the important things» ---------- */

function makeTiles() {
  const variant = darkQuery.matches ? 'dark_all' : 'light_all';
  return L.tileLayer(`https://{s}.basemaps.cartocdn.com/${variant}/{z}/{x}/{y}{r}.png`, {
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' +
      ' &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: 'abcd',
    maxZoom: 20,
  });
}

/* ---------- zones + college ---------- */

function drawZones() {
  zonesLayer?.remove();
  zonesLayer = L.featureGroup().addTo(map);
  const { polygons, walkZone, target } = state.mapData;

  const searchStyle = {
    color: cssVar('--terra'),
    weight: 1.2,
    opacity: 0.75,
    fillColor: cssVar('--terra'),
    fillOpacity: 0.04,
    interactive: false,
  };
  for (const p of polygons ?? []) {
    const geo = normalizeGeo(p);
    if (geo) L.geoJSON(geo, { style: searchStyle }).addTo(zonesLayer);
  }

  const wz = normalizeGeo(walkZone);
  if (wz) {
    L.geoJSON(wz, {
      style: {
        color: cssVar('--verd'),
        weight: 1.5,
        opacity: 0.85,
        dashArray: '5 4',
        fillColor: cssVar('--verd'),
        fillOpacity: 0.06,
        interactive: false,
      },
    }).addTo(zonesLayer);
  }

  if (target?.lat != null && target?.lng != null) {
    const label = (target.name ?? 'колледж').split(',')[0];
    L.marker([target.lat, target.lng], {
      icon: L.divIcon({
        className: 'college-icon',
        html:
          '<span class="college-dot"></span>' +
          `<span class="college-label">${label.replace(/</g, '&lt;')}</span>`,
        iconSize: null,
        iconAnchor: [8, 8],
      }),
      zIndexOffset: 1000,
      interactive: false,
    }).addTo(zonesLayer);
  }
}

/* ---------- listing dots ---------- */

function isNew(listing) {
  const ts = Date.parse(listing.firstSeen);
  return Number.isFinite(ts) && Date.now() - ts < 24 * 3600 * 1000;
}

function tierColor(listing) {
  const min = listing.commute?.totalMin;
  if (typeof min !== 'number') return cssVar('--muted');
  if (min <= 15) return cssVar('--verd');
  if (min <= 25) return cssVar('--amber');
  return cssVar('--rust');
}

function passesFilters(listing) {
  if (listing.hidden && !state.includeHidden) return false;
  if (state.priceMax != null && listing.price != null && listing.price > state.priceMax) {
    return false;
  }
  if (state.rooms && state.rooms.size > 0) {
    const key = listingRoomsKey(listing);
    if (key != null && !state.rooms.has(key)) return false;
  }
  return true;
}

function popupCard(listing) {
  const body = el('div', { class: 'popup-body' });

  body.append(
    el('a', {
      class: 'popup-title',
      href: listing.url ?? '#',
      target: '_blank',
      rel: 'noopener',
      text: listing.title ?? listing.idealistaId,
    })
  );

  if (listing.price != null) {
    body.append(
      el('span', { class: 'popup-price', text: `${listing.price.toLocaleString('ru-RU')} €` })
    );
  }

  // one line per commute option (fastest first), same data as the list badges
  const c = listing.commute;
  const opts = c?.alternatives?.length ? c.alternatives : c ? [c] : [];
  const commute = el('div', { class: 'popup-commute' });
  if (opts.length && typeof opts[0].totalMin === 'number') {
    for (const o of opts) {
      commute.append(el('span', { text: o.shortText ?? `${o.totalMin} мин`, title: o.text ?? null }));
    }
  } else {
    commute.append(el('span', { class: 'popup-muted', text: 'маршрут не рассчитан' }));
  }
  body.append(commute);

  const target = state.mapData?.target;
  if (target && listing.loc?.coordinates) {
    const [lng, lat] = listing.loc.coordinates;
    const gmaps =
      `https://www.google.com/maps/dir/?api=1&origin=${lat},${lng}` +
      `&destination=${target.lat},${target.lng}&travelmode=transit`;
    body.append(
      el('a', {
        class: 'popup-gmaps',
        href: gmaps,
        target: '_blank',
        rel: 'noopener',
        text: '🗺 маршрут в Google Maps',
      })
    );
  }

  const card = el('div', { class: 'popup-card' });
  if (listing.photos?.[0]) {
    card.append(
      el('img', {
        class: 'popup-photo',
        src: listing.photos[0],
        referrerpolicy: 'no-referrer',
        loading: 'lazy',
        alt: '',
      })
    );
  }
  card.append(body);
  return card;
}

function renderMarkers() {
  markersLayer?.remove();
  markersLayer = L.layerGroup().addTo(map);
  let shown = 0;

  for (const listing of state.listings) {
    if (!listing.loc?.coordinates || !passesFilters(listing)) continue;
    const [lng, lat] = listing.loc.coordinates;
    const color = tierColor(listing);

    // hidden → 40% hollow; new (<24h) → white ring; otherwise solid tier dot
    const style = listing.hidden
      ? { radius: 6, color, weight: 1.5, opacity: 0.4, fillColor: color, fillOpacity: 0 }
      : isNew(listing)
        ? { radius: 7, color: '#ffffff', weight: 2.5, opacity: 1, fillColor: color, fillOpacity: 0.9 }
        : { radius: 6, color, weight: 1, opacity: 0.9, fillColor: color, fillOpacity: 0.8 };

    const marker = L.circleMarker([lat, lng], style).addTo(markersLayer);
    marker.bindPopup(() => popupCard(listing), {
      className: 'listing-popup',
      minWidth: 232,
      maxWidth: 232,
    });

    if (listing.liked) {
      L.marker([lat, lng], {
        icon: L.divIcon({
          className: 'heart-icon',
          html: '♥',
          iconSize: [12, 12],
          iconAnchor: [-2, 14], // sits top-right of the dot
        }),
        interactive: false,
      }).addTo(markersLayer);
    }
    shown++;
  }

  document.getElementById('shownCount').textContent = String(shown);
}

/* ---------- init ---------- */

async function init() {
  const [mapData, listings] = await Promise.all([
    api('/api/map-data'),
    api('/api/listings?sort=commute&includeHidden=1'),
  ]);
  state.mapData = mapData;
  state.listings = listings;

  map = L.map('map', { zoomControl: false });
  L.control.zoom({ position: 'topright' }).addTo(map);
  tiles = makeTiles().addTo(map);

  drawZones();

  const fitToZones = () => {
    const bounds = zonesLayer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 15 });
    else if (mapData.target) map.setView([mapData.target.lat, mapData.target.lng], 14);
    else map.setView([40.4410303, -3.7165381], 13);
  };
  map.invalidateSize();
  fitToZones();

  // If the page loaded in a hidden/zero-sized container (background tab,
  // preview pane), fitBounds computed the zoom against a 0×0 viewport.
  // Re-fit once the container gets its real size; stop after the user
  // starts interacting so we never fight their pan/zoom.
  let userMoved = false;
  map.once('zoomstart dragstart', () => { userMoved = true; });
  const mapEl = document.getElementById('map');
  let lastW = mapEl.clientWidth;
  const ro = new ResizeObserver(() => {
    map.invalidateSize();
    const w = mapEl.clientWidth;
    if (w > 0 && lastW === 0 && !userMoved) fitToZones();
    lastW = w;
  });
  ro.observe(mapEl);

  renderMarkers();

  document.getElementById('showHidden').addEventListener('change', (e) => {
    state.includeHidden = e.target.checked;
    renderMarkers();
  });

  // Seed price + rooms from the shared prefs, then keep them in sync on edit.
  const prefs = loadPrefs();
  const priceInput = document.getElementById('priceMax');
  const roomBoxes = [...document.querySelectorAll('#roomsBoxes input')];
  if (prefs?.priceMax != null) {
    priceInput.value = prefs.priceMax;
    state.priceMax = prefs.priceMax;
  }
  if (Array.isArray(prefs?.rooms) && prefs.rooms.length) {
    for (const box of roomBoxes) box.checked = prefs.rooms.includes(box.value);
    state.rooms = new Set(prefs.rooms);
  }
  renderMarkers();

  priceInput.addEventListener('input', (e) => {
    state.priceMax = e.target.value === '' ? null : Number(e.target.value);
    savePrefs({ priceMax: state.priceMax });
    renderMarkers();
  });
  for (const box of roomBoxes) {
    box.addEventListener('change', () => {
      const checked = roomBoxes.filter((b) => b.checked).map((b) => b.value);
      state.rooms = checked.length ? new Set(checked) : null;
      savePrefs({ rooms: checked });
      renderMarkers();
    });
  }

  // theme flip: swap Carto variant and repaint theme-colored layers
  darkQuery.addEventListener('change', () => {
    tiles.remove();
    tiles = makeTiles().addTo(map);
    drawZones();
    renderMarkers();
  });
}

init().catch((err) => {
  const map = document.getElementById('map');
  map.textContent = `Ошибка: ${err.message}`;
  map.style.display = 'grid';
  map.style.placeItems = 'center';
});
