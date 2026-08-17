# idealista-view — design spec

Date: 2026-08-17. Status: approved by user (brainstorm session).

## Problem

Short-term apartment hunt in Madrid, constrained by commute to Colegio Santa María de Yermo FESD (C. de Gaztambide 91, Chamberí — 40.444309, -3.716918). Idealista has no public API access for us, hides exact listing addresses, and every candidate currently requires a manual Google Maps route check. We build a local two-part service: a one-time search-zone builder and a daily listing collector + enriched list viewer.

## Constraints and decisions

- Commute modes: walk ≤20 min, OR metro/bus ≤30 min door-to-door (walk to stop ≤10 min + ride + walk from stop). 0–1 transfers allowed if within budget; transfers shown in route text. No scooter mode.
- Routing stack: free only. OpenRouteService (walk isochrones, free API key) + Madrid GTFS feeds (CRTM: Metro, EMT buses, Cercanías). No Google APIs.
- Transit computed once: RAPTOR-lite over GTFS produces a `stop → minutes to college` table. Daily cycle uses zero external APIs.
- Scraping: Playwright with the user's persistent browser profile (idealista uses DataDome; a sandboxed browser gets an instant slider captcha — verified live). Polite pace, 2–3 tabs, random 2–5 s pauses. Captcha/ban markers → immediate stop, screenshot to `data/debug/`, non-zero exit.
- Storage: MongoDB in a dedicated container `idealista-view-mongo` on port 27018 with its own volume/compose. The work stack `brside-main-*` (Colima) must never be touched — its mongo owns 27017.
- Viewer: local web UI (express, :3333). List sorted by commute time; photos, price, route text, idealista link, liked/hidden flags. Idealista filter params (price, rooms) have config defaults but are user-editable in the UI → search links regenerate without rebuilding zones.
- All UI strings go through `src/lib/i18n.js` (ru only for now; en/es structure reserved).
- Out of scope (future stages): AI listing evaluation, custom minimal map, auto-reply via idealista contact form, full i18n.

## Idealista findings (verified live on inmueble/112300072, Aug 2026)

- Area search URL: `/en/areas/alquiler-viviendas/con-alquiler-temporal/mapa-google?shape=((...))` where shape is a Google encoded polyline (encode with `@mapbox/polyline`). `con-alquiler-temporal` path segment = short-term rental filter.
- Listing coordinates: most listings hide the exact address ("for privacy reasons..."). The detail page HTML embeds a Google Static Maps config — `map: {center: "lat,lng", zoom, ...}` near `referencePictures` — giving an approximate zone center for every listing. `window.mapConfig.markerVisible` is a precision enum (3 = approximate zone, no marker; other values = exact marker). `zoom` hints the zone size.
- Listing data: inline `var config` (propertyId, operation, typology) + `adMultimediasInfo` (title, price, features, photo URLs). The `*.properties` network requests are UI translation bundles — irrelevant.

## Architecture

One-time flow: GTFS + ORS → zone-builder → `data/searches.json` (polygons + idealista URLs).
Daily flow: scraper (Playwright) → Mongo :27018 → enricher → web UI :3333.

### Components

1. **gtfs-loader** (`src/gtfs/load-gtfs.js`) — download CRTM/EMT GTFS feeds (URLs in config), stream-parse stops/routes/trips/stop_times into Mongo. Idempotent.
2. **zone-builder** (`src/zones/build-zones.js --search <key>`) — reads `config/searches/<key>.json` (college point, mode preset, minute limits, idealista filter defaults). Steps: college-side stops via ORS 10-min walk isochrone; RAPTOR-lite (0–1 transfer, configurable transfer penalty, default 4 min) → `stop_college_times`; select stops fitting the 30-min budget; per-stop walk isochrones with remaining budget (ORS batched within free limits; fallback: radius circles at 80 m/min × 0.75); plus the 20-min walk isochrone around the college; turf union + simplify → polygons; polyline-encode → search URLs with filters. Output: `data/searches.json` + `searches` collection.
3. **scraper** (`src/scraper/scrape.js`) — persistent Playwright context (`~/.idealista-view-profile`, manual first login). Walk each search URL with pagination; new/changed ids → detail page; extract `map.center`, `markerVisible`, `zoom`, config + adMultimediasInfo, description, photos. Upsert `listings`; missing ids → `status: gone`. Selector breakage → dump html+screenshot to `data/debug/`, log, continue.
4. **enricher** (`src/enrich/enrich.js`) — for listings lacking `commute` (or with changed loc): `$nearSphere` stops within 900 m (≤5), walk minutes = distance / (80 m/min × 0.75); direct-walk option if ≤25 min; best = min total. Route text like «6 мин пешком → L4 ×3 → пересадка → 4 мин пешком = 17 мин», `~` prefix when `locPrecision: approx`.
5. **web UI** (`src/web/server.js`, :3333) — express + vanilla client. Sorting (commute/price/date), `new` badge (<24 h), liked/hidden PATCH, filter panel → link regeneration from stored polygons.

### Data model (Mongo `idealista_view`)

- `stops {stopId, name, loc: Point(2dsphere), modes[]}`
- `stop_college_times {stopId, rideMin, transfers, legs[], walkFromMin, totalFromStopMin}`
- `searches {key, config, polygons, idealistaUrls[], builtAt}`
- `listings {idealistaId, searchKey, url, title, price, rooms, baths, sizeM2, photos[], description, loc, locPrecision, zoomHint, firstSeen, lastSeen, status, liked, hidden, commute{totalMin, legs[], text}}`

## Testing

- `node --test`: RAPTOR on a mini GTFS fixture; geo math; idealista detail parser on saved HTML fixtures; shape encode/decode round-trip.
- Accuracy gate (manual, key): 3 control addresses (inside walk zone / near far stop / outside) — enricher time vs Google Maps, ±5 min tolerance.
- Generated search links opened in a real browser must show the intended drawn zones on idealista's map.
- Full cycle smoke: build-zones → scrape → enrich → UI.
