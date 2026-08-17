/* idealista-view client. Vanilla JS, no build step. All strings via /api/i18n. */

let STRINGS = {};
const t = (key) => STRINGS[key] ?? key;

const state = {
  sort: 'commute',
  includeHidden: false,
  priceMax: null, // live filter on the displayed list
  rooms: null, // Set('estudio','1','2','3') or null = all
  target: null, // {lat, lng} of the college, from /api/searches
};

/* ---------- filter prefs (localStorage) ----------
   The saved choice wins over the search's own filters: the reader tweaks these
   every visit, and re-unchecking «studio» each time is the annoyance. Any read
   failure (private mode, cleared storage) falls back to the search defaults. */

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

function passesLiveFilters(listing) {
  if (state.priceMax != null && listing.price != null && listing.price > state.priceMax) return false;
  if (state.rooms && state.rooms.size > 0) {
    const key = listingRoomsKey(listing);
    if (key != null && !state.rooms.has(key)) return false;
  }
  return true;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const child of children) {
    if (child != null) node.append(child);
  }
  return node;
}

async function api(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch { /* keep status */ }
    throw new Error(msg);
  }
  return res.json();
}

/* ---------- listings ---------- */

/**
 * One badge per commute option: the fastest is the primary badge, any other
 * mode follows as a secondary chip. Both expand the same route detail, which
 * swaps to the clicked option's text so the chips stay meaningful.
 */
function commuteBadges(listing, routeDetail, routeText) {
  const c = listing.commute;
  if (!c || typeof c.totalMin !== 'number') {
    return [el('span', { class: 'badge badge-muted', text: t('listing.noCommute') })];
  }
  const approx = listing.locPrecision !== 'exact' ? '~' : '';
  const opts = c.alternatives?.length ? c.alternatives : [c];
  return opts.map((o, i) => {
    const label = o.shortText ?? `${approx}${o.totalMin} ${t('listing.min')}`;
    // color tier by door-to-door minutes; walk-only routes get their own glyph
    const tier = o.totalMin <= 15 ? 'c-near' : o.totalMin <= 25 ? 'c-mid' : 'c-far';
    const kind = o.kind === 'walk' ? 'k-walk' : 'k-transit';
    const glyph = o.kind === 'walk' ? '🚶' : 'Ⓜ';
    const secondary = i > 0 ? ' badge-alt' : '';
    return el('button', {
      class: `badge badge-commute badge-clickable ${tier} ${kind}${secondary}`,
      title: o.text ?? t('listing.showRoute'),
      'aria-expanded': String(i === 0),
      onclick: (e) => {
        // Clicking the option already shown collapses; otherwise show this one.
        const showing = !routeDetail.hidden && routeText.textContent === (o.text ?? '');
        routeText.textContent = o.text ?? '';
        routeDetail.hidden = showing;
        for (const b of e.currentTarget.parentElement.querySelectorAll('.badge-commute')) {
          b.setAttribute('aria-expanded', String(b === e.currentTarget && !routeDetail.hidden));
        }
      },
    },
      el('span', { class: 'badge-glyph', 'aria-hidden': 'true', text: glyph }),
      el('span', { text: label })
    );
  });
}

function isNew(listing) {
  const ts = Date.parse(listing.firstSeen);
  return Number.isFinite(ts) && Date.now() - ts < 24 * 3600 * 1000;
}

function renderCard(listing) {
  // Photo block: fixed 3:2 frame; hovering swaps to the second photo when the
  // listing has one (a free extra glance without opening idealista).
  const photo = listing.photos[0]
    ? el('img', {
        class: 'card-photo',
        src: listing.photos[0],
        loading: 'lazy',
        referrerpolicy: 'no-referrer',
        alt: '',
      })
    : el('div', { class: 'card-photo card-photo-empty' });
  const photoAlt = listing.photos[1]
    ? el('img', {
        class: 'card-photo photo-alt',
        src: listing.photos[1],
        loading: 'lazy',
        referrerpolicy: 'no-referrer',
        alt: '',
        'aria-hidden': 'true',
      })
    : null;

  // In-card photo cycling: ‹ › arrows walk all photos without leaving the list.
  let photoIdx = 0;
  const cyclePhoto = (dir) => {
    const n = listing.photos.length;
    photoIdx = (photoIdx + dir + n) % n;
    photo.src = listing.photos[photoIdx];
    if (photoAlt) photoAlt.src = listing.photos[(photoIdx + 1) % n];
  };
  const photoNav = listing.photos.length > 1
    ? [
        el('button', {
          class: 'photo-nav photo-prev', text: '‹', 'aria-label': 'prev',
          onclick: (e) => { e.preventDefault(); cyclePhoto(-1); },
        }),
        el('button', {
          class: 'photo-nav photo-next', text: '›', 'aria-label': 'next',
          onclick: (e) => { e.preventDefault(); cyclePhoto(1); },
        }),
      ]
    : [];

  const routeText = el('span', { text: listing.commute?.text ?? '' });
  const routeDetail = el('div', { class: 'route-detail' }, routeText);
  if (state.target && listing.loc?.coordinates) {
    const [lng, lat] = listing.loc.coordinates;
    const gmaps =
      `https://www.google.com/maps/dir/?api=1&origin=${lat},${lng}` +
      `&destination=${state.target.lat},${state.target.lng}&travelmode=transit`;
    routeDetail.append(
      el('a', { class: 'gmaps-link', href: gmaps, target: '_blank', rel: 'noopener', text: '🗺 Google Maps' })
    );
  }
  // open by default — route + map link visible at a glance; hide only if empty
  routeDetail.hidden = !listing.commute?.text && !routeDetail.querySelector('a');

  const badges = el('div', { class: 'badges' }, ...commuteBadges(listing, routeDetail, routeText));
  if (isNew(listing)) badges.append(el('span', { class: 'badge badge-new', text: t('listing.new') }));
  if (listing.status === 'gone') {
    badges.append(el('span', { class: 'badge badge-muted', text: t('listing.gone') }));
  }
  if (listing.locPrecision && listing.locPrecision !== 'exact') {
    badges.append(el('span', { class: 'badge badge-muted', text: t('listing.approx') }));
  }

  // Favourites live on idealista and arrive via one-way sync: ♥ is a pure
  // indicator (shown only when the listing is favourited there), not a control.
  const likeBtn = listing.liked
    ? el('span', { class: 'icon-btn like active like-indicator', title: t('actions.like'), text: '♥' })
    : null;

  // AI review: on-demand per listing (headless Claude server-side, no queue —
  // the reader just waits). Stored verdicts render permanently; a small
  // «обновить» link re-orders a fresh review.
  const aiBlock = el('div', { class: 'ai-block' });
  const runReview = async (trigger) => {
    const restore = trigger.textContent;
    // Live progress: elapsed seconds + rotating stage hints. The server call is
    // a single blocking request (no queue), so the stages are honest theatre —
    // they mirror what the model actually does, just not synchronised.
    const stages = [
      t('ai.stage.read'),
      t('ai.stage.photos'),
      t('ai.stage.compare'),
      t('ai.stage.verdict'),
    ];
    const stageEl = el('span', { class: 'ai-stage', text: stages[0] });
    const clockEl = el('span', { class: 'ai-clock', text: '0:00' });
    aiBlock.replaceChildren(
      el('div', { class: 'ai-progress' },
        el('span', { class: 'ai-pulse', 'aria-hidden': 'true' }),
        stageEl,
        clockEl,
        el('span', { class: 'ai-eta', text: t('ai.eta') })
      )
    );
    const started = Date.now();
    const timer = setInterval(() => {
      const s = Math.floor((Date.now() - started) / 1000);
      clockEl.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      stageEl.textContent = stages[Math.min(Math.floor(s / 20), stages.length - 1)];
    }, 1000);
    try {
      const ai = await api(`/api/listings/${listing.idealistaId}/ai-review`, { method: 'POST' });
      if (ai.verdict === 'error') {
        renderAiError(ai.error, restore);
      } else {
        renderAi(ai);
      }
    } catch (err) {
      renderAiError(err.message, restore);
    } finally {
      clearInterval(timer);
    }
  };
  const orderButton = (label) =>
    el('button', {
      class: 'ai-order-btn',
      text: label,
      onclick: (e) => runReview(e.currentTarget),
    });
  const renderAiError = (msg, retryLabel) => {
    aiBlock.replaceChildren(
      el('div', { class: 'ai-error', text: `${t('ai.failed')}: ${msg}` }),
      orderButton(retryLabel || t('ai.review'))
    );
  };
  const renderAi = (ai) => {
    const cls = ai.verdict === 'good' ? 'c-near' : ai.verdict === 'ok' ? 'c-mid' : 'c-far';
    const redo = el('button', { class: 'ai-redo', text: t('ai.update'), onclick: (e) => runReview(e.currentTarget) });
    // Red flags fold behind «подробнее»: the verdict line + summary stay the
    // visible part, so a chatty review can't crush the card.
    const flags = ai.redFlags?.length
      ? el('details', { class: 'ai-flags-details' },
          el('summary', { class: 'ai-flags-summary', text: `${t('ai.details')} (${ai.redFlags.length})` }),
          el('ul', { class: 'ai-flags' }, ...ai.redFlags.map((f) => el('li', { text: f })))
        )
      : null;
    aiBlock.replaceChildren(
      el('div', { class: 'ai-result' },
        el('div', { class: 'ai-head' },
          el('span', { class: `badge badge-commute ${cls}`, text: `🤖 ${ai.verdict} · ${ai.score}/10` }),
          redo
        ),
        el('div', { class: 'ai-summary', text: ai.summary ?? '' }),
        flags
      )
    );
  };
  if (listing.ai && listing.ai.verdict !== 'error') renderAi(listing.ai);
  else aiBlock.append(orderButton(`🤖 ${t('ai.review')} · ${t('ai.takesTime')}`));

  const hideBtn = el('button', {
    class: `icon-btn hide ${listing.hidden ? 'active' : ''}`,
    title: listing.hidden ? t('actions.unhide') : t('actions.hide'),
    text: '✕',
    onclick: async () => {
      await api(`/api/listings/${listing.idealistaId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden: !listing.hidden }),
      });
      loadListings();
    },
  });

  // idealista titles end in boilerplate («… — idealista») — trim it so the
  // clamped two lines carry actual information.
  const cleanTitle = (listing.title ?? String(listing.idealistaId)).replace(/\s*[—–-]\s*idealista\s*$/i, '');

  const foot = listing.features?.length || listing.description
    ? el(
        'div',
        { class: 'card-foot' },
        listing.features?.length
          ? el('div', { class: 'features', text: listing.features.join(' · ') })
          : null,
        listing.description
          ? el('p', { class: 'description', text: listing.description })
          : null
      )
    : null;

  return el(
    'article',
    { class: `card ${listing.hidden ? 'is-hidden' : ''}` },
    el('div', { class: 'card-media' }, photo, photoAlt, ...photoNav, el('div', { class: 'card-actions' }, likeBtn, hideBtn)),
    el(
      'div',
      { class: 'card-body' },
      el(
        'div',
        { class: 'card-meta' },
        listing.price != null
          ? el('span', { class: 'price', text: `${listing.price.toLocaleString('ru-RU')} €` })
          : null,
        badges
      ),
      el('a', {
        class: 'card-title',
        href: listing.url ?? '#',
        target: '_blank',
        rel: 'noopener',
        title: t('actions.openIdealista'),
        text: cleanTitle,
      }),
      routeDetail,
      aiBlock,
      foot
    )
  );
}

async function loadListings() {
  const list = document.getElementById('list');
  const params = new URLSearchParams({
    sort: state.sort,
    includeHidden: state.includeHidden ? '1' : '0',
  });
  const listings = (await api(`/api/listings?${params}`)).filter(passesLiveFilters);
  list.replaceChildren();
  if (listings.length === 0) {
    list.append(el('p', { class: 'empty', text: t('list.empty') }));
    return;
  }
  for (const listing of listings) list.append(renderCard(listing));
}

/* ---------- filters panel ---------- */

const ROOM_OPTIONS = ['estudio', '1', '2', '3'];

function roomChecked(rooms, value) {
  if (!Array.isArray(rooms)) return false;
  const norm = (r) =>
    r === 'estudio' || r === 'studio' || r === 0 || r === '0' ? 'estudio' : String(r);
  return rooms.map(norm).includes(value);
}

function renderSearch(search) {
  // Inputs filter the displayed list immediately; the rebuild button
  // additionally regenerates the idealista search URLs with these values.
  const prefs = loadPrefs();
  // Seed state from the restored inputs so the first render is already filtered
  // (renderSearch runs before the initial loadListings).
  if (prefs) {
    state.priceMax = prefs.priceMax ?? null;
    state.rooms = Array.isArray(prefs.rooms) && prefs.rooms.length ? new Set(prefs.rooms) : null;
  }

  const syncLiveFilters = () => {
    state.priceMax = priceInput.value === '' ? null : Number(priceInput.value);
    const checked = roomBoxes
      .map((label) => label.querySelector('input'))
      .filter((box) => box.checked)
      .map((box) => box.value);
    state.rooms = checked.length ? new Set(checked) : null;
    savePrefs({ priceMax: priceInput.value === '' ? null : Number(priceInput.value), rooms: checked });
    loadListings();
  };

  const priceInput = el('input', {
    type: 'number',
    min: '0',
    step: '50',
    value: prefs?.priceMax ?? search.idealistaFilters?.priceMax ?? '',
    oninput: () => syncLiveFilters(),
  });

  const roomBoxes = ROOM_OPTIONS.map((value) => {
    const box = el('input', { type: 'checkbox', value, onchange: () => syncLiveFilters() });
    // An empty saved array is a real choice ("all unchecked"), so only fall
    // back to the search defaults when nothing was ever saved.
    box.checked = Array.isArray(prefs?.rooms)
      ? prefs.rooms.includes(value)
      : roomChecked(search.idealistaFilters?.rooms, value);
    return el(
      'label',
      { class: 'room-box' },
      box,
      el('span', { text: value === 'estudio' ? t('filters.rooms.studio') : value })
    );
  });

  // URLs are huge polygon links — collapse them into numbered chips.
  const urlChips = el('div', { class: 'url-chips' });
  const urlSummary = el('summary', { class: 'url-summary' });
  const showUrls = (urls) => {
    const list = urls ?? [];
    urlSummary.textContent = `${t('filters.urls')} (${list.length})`;
    urlChips.replaceChildren();
    list.forEach((url, i) => {
      urlChips.append(
        el('a', {
          class: 'url-chip',
          href: url,
          target: '_blank',
          rel: 'noopener',
          title: url,
          text: String(i + 1),
        })
      );
    });
  };
  showUrls(search.idealistaUrls);

  const status = el('span', { class: 'filter-status' });

  const rebuildBtn = el('button', {
    class: 'rebuild-btn',
    text: t('filters.rebuild'),
    onclick: async () => {
      status.textContent = '…';
      const rooms = roomBoxes
        .map((label) => label.querySelector('input'))
        .filter((box) => box.checked)
        .map((box) => box.value);
      try {
        const body = { rooms };
        if (priceInput.value !== '') body.priceMax = Number(priceInput.value);
        const result = await api(`/api/searches/${encodeURIComponent(search.key)}/filters`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        showUrls(result.idealistaUrls);
        status.textContent = '';
      } catch (err) {
        status.textContent = `${t('filters.error')}: ${err.message}`;
      }
    },
  });

  return el(
    'section',
    { class: 'search-block' },
    el('h2', { text: `${t('filters.title')} — ${search.key}` }),
    el(
      'div',
      { class: 'filter-row' },
      el('label', { class: 'price-label' }, el('span', { text: t('filters.priceMax') }), priceInput),
      el('span', { class: 'rooms-label', text: t('filters.rooms') }),
      ...roomBoxes,
      rebuildBtn,
      status
    ),
    el('details', { class: 'url-details' }, urlSummary, urlChips)
  );
}

/** Editable AI-review profile («наш кейс» в промпте). */
function renderAiProfile(profile) {
  const area = el('textarea', { class: 'ai-profile-text', rows: '4' });
  area.value = profile.text ?? '';
  const status = el('span', { class: 'filter-status' });
  const saveBtn = el('button', {
    class: 'rebuild-btn',
    text: t('ai.profileSave'),
    onclick: async () => {
      status.textContent = '…';
      try {
        await api('/api/ai-profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: area.value }),
        });
        status.textContent = t('ai.profileSaved');
        setTimeout(() => { status.textContent = ''; }, 2000);
      } catch (err) {
        status.textContent = `${t('filters.error')}: ${err.message}`;
      }
    },
  });
  return el(
    'details',
    { class: 'url-details ai-profile' },
    el('summary', { class: 'url-summary', text: t('ai.profileTitle') }),
    area,
    el('div', { class: 'filter-row' }, saveBtn, status)
  );
}

async function loadSearches() {
  const container = document.getElementById('filters');
  const [searches, profile] = await Promise.all([api('/api/searches'), api('/api/ai-profile')]);
  state.target = searches[0]?.target ?? searches[0]?.config?.target ?? null;
  container.replaceChildren();
  for (const search of searches) container.append(renderSearch(search));
  container.append(renderAiProfile(profile));
}

/* ---------- init ---------- */

async function init() {
  STRINGS = await api('/api/i18n');
  document.title = t('list.title');
  document.getElementById('appTitle').textContent = t('list.title');
  document.getElementById('sortLabel').textContent = t('list.sortLabel');
  document.getElementById('showHiddenLabel').textContent = t('list.showHidden');
  for (const opt of document.querySelectorAll('[data-i18n]')) {
    opt.textContent = t(opt.dataset.i18n);
  }

  const prefs = loadPrefs();
  const sortSelect = document.getElementById('sortSelect');
  const showHidden = document.getElementById('showHidden');
  if (prefs?.sort) {
    // Ignore a saved value the <select> no longer offers.
    if ([...sortSelect.options].some((o) => o.value === prefs.sort)) {
      sortSelect.value = prefs.sort;
      state.sort = prefs.sort;
    }
  }
  if (typeof prefs?.includeHidden === 'boolean') {
    showHidden.checked = prefs.includeHidden;
    state.includeHidden = prefs.includeHidden;
  }

  sortSelect.addEventListener('change', (e) => {
    state.sort = e.target.value;
    savePrefs({ sort: state.sort });
    loadListings();
  });
  showHidden.addEventListener('change', (e) => {
    state.includeHidden = e.target.checked;
    savePrefs({ includeHidden: state.includeHidden });
    loadListings();
  });

  // loadSearches sets state.target (college coords) which renderCard needs
  // for the Google Maps link — so it must finish before listings render.
  await loadSearches();
  await loadListings();
}

init().catch((err) => {
  document.getElementById('list').textContent = String(err);
});
