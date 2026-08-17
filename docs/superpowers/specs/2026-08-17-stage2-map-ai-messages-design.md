# idealista-view stage 2 — map, AI review, messaging

Date: 2026-08-17. Status: draft, awaiting user review.
Builds on `2026-08-17-idealista-view-design.md` (stage 1 shipped: zones, scraper, enricher, web viewer).

## Scope

Three features, in delivery order:

1. **Map view** — the listings on our own minimal map inside the web UI.
2. **AI review** — Claude evaluates each listing (text + photos): good / bad / suspicious.
3. **Messaging** — compose and send contact messages to advertisers from our UI; track conversations from idealista in an inbox.

Out of scope: two-way favourites sync, auto-sending without a click, i18n en/es.

## 1. Map view (`/map` page in src/web)

- Leaflet + Carto Positron tiles (free, near-monochrome — streets barely visible, «only the important things»).
- Layers: search-zone polygons (from `searches.polygons`), walk-only zone, college marker, listings as dots.
- Listing dots colored by commute tier (≤15 verdigris / ≤25 amber / >25 muted red), ring for `new`, ♥ overlay for liked, hollow for hidden.
- Click dot → popup mini-card: photo, price, commute shortText, link to idealista + link to the list card.
- Filters shared with the list page (price, rooms, hidden) via query params; toggle in the topbar to switch list/map.
- Data: existing `/api/listings` (already returns `loc`) + `/api/searches` polygons. No new endpoints needed except maybe `/api/searches` exposing `preview.walkZone`.

## 2. AI review (`src/ai/review.js`, `npm run ai-review`)

- Runs locally via **Claude Code CLI headless** (`claude -p --output-format json`) — uses the user's existing subscription, no API key.
- Input per listing: title, price, features, description, locationLines, commute, first N=6 photo URLs (Claude fetches/views images).
- Output stored as `listings.ai`: `{verdict: 'good'|'ok'|'bad'|'suspicious', score: 1..10, summary: <1-2 фразы по-русски>, redFlags: [..], checkedAt}`.
- Heuristics prompt covers: scam markers (too-cheap, stock photos, «write to whatsapp», deposit-before-visit), quality (photos vs description mismatch, hidden defects), suitability (short-term, kid-friendly area noted).
- Batch: only listings without `ai` or with changed price/description; concurrency 2; resumable; failures logged, listing skipped (no retry storm).
- UI: verdict badge on card (colored), click → summary + red flags in the route-detail style block. Filter «только good/ok».
- Cost control: user runs it manually (`npm run ai-review`), not part of `daily` by default.

## 3. Messaging

### 3.1 Compose & send (explicit click only)

- Card gets «✉ Написать» → opens compose panel: template text (config `config/message-templates.json`, ru/es variants) + optional «AI-черновик» button (headless Claude drafts a short Spanish message from listing data; editable).
- Send path: idealista contact form endpoint, discovered via the scraper session (candidate seen live: `adContactInfoForDetail.ajax`; the real POST target needs one probe on a listing with the form open). Sent through the persistent-profile browser context (same-origin fetch), never raw curl.
- **Send happens only on the user's click in the UI.** No auto-send anywhere. One send per listing guarded (`messages` collection unique index) — repeat requires explicit override.
- Stored: `messages {idealistaId, text, sentAt, status: sent|failed, response?}`.

### 3.2 Conversation tracking (inbox)

- idealista chat lives at `/en/conversations/<id>` (verified: user's own chat URLs). Sync script `src/scraper/sync-conversations.js` (extends daily chain, same politeness/captcha rules): conversations list → threads → messages into `conversations {convId, idealistaId?, advertiser, lastMessageAt, unread}` + `conversation_messages {convId, from, text, at}`.
- UI «Входящие»: thread list with unread badge, thread view; «ответить» composes via the same send path (explicit click). Listing card links to its thread when matched.
- Matching thread→listing by ad reference in the conversation page; unmatched threads still shown.

## Data model additions

- `listings.ai {verdict, score, summary, redFlags[], checkedAt}`
- `messages {idealistaId (unique), text, sentAt, status}`
- `conversations {convId (unique), idealistaId, advertiser, lastMessageAt, unread}`
- `conversation_messages {convId, from: me|them, text, at}`

## Risks / unknowns

- Contact-form POST target and payload — needs one live probe (form on a detail page) before implementation; DataDome watches POSTs, so sends go through the real browser context with human-triggered cadence (they are rare by nature).
- Conversations page markup unknown — same probe-then-parse approach as the rest of the scraper; selector breakage → debug dumps.
- Headless Claude on photos: passes image URLs; if fetch-blocked, falls back to text-only review (noted in `ai.summary`).
- Browser profile is a single-user resource: sync/AI/scrape must not run simultaneously with each other (existing pgrep guard pattern).

## Verification

- Map: dots match list counts and filters; college & zones render; popup links work.
- AI: run on 10 known listings, verdicts eyeballed by user; suspicious catches at least the obvious scam patterns on a synthetic fixture.
- Messaging: dry-run mode (`--dry`) renders the final payload without POSTing; first real send done on a listing the user picks, confirmed visible in idealista's own sent-messages; inbox shows the thread after next sync.
- `npm test` green throughout; parser fixtures for conversations page.
