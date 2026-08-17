/**
 * Extraction helpers for idealista pages.
 * All selectors verified against live pages Aug 2026; idealista may change them.
 * On breakage scrape.js dumps html+screenshot to data/debug/.
 */

/** Detect DataDome captcha / ban interstitial. */
export async function isBlocked(page) {
  return page.evaluate(() => {
    const t = document.body?.textContent || '';
    return /geo\.captcha-delivery\.com|Desliza hacia la derecha|peticiones tuyas en poco tiempo/i.test(
      document.documentElement.innerHTML.slice(0, 20000) + t.slice(0, 2000)
    );
  });
}

/** Parse one search-results page: listing cards + next-page url. */
export async function extractSearchPage(page) {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll('article.item, article[data-element-id]')].map((el) => {
      const id =
        el.dataset.elementId ||
        (el.querySelector('a[href*="/inmueble/"]')?.getAttribute('href')?.match(/inmueble\/(\d+)/) || [])[1];
      const price = parseInt(
        (el.querySelector('.item-price')?.textContent || '').replace(/[^\d]/g, ''),
        10
      );
      return {
        id,
        title: el.querySelector('.item-link')?.textContent.trim(),
        price: Number.isFinite(price) ? price : null,
        rooms: el.querySelector('.item-detail')?.textContent.trim() || null,
      };
    }).filter((x) => x.id);
    const next = document.querySelector('.pagination .next a, a.icon-arrow-right-after')?.getAttribute('href') || null;
    return { items, next };
  });
}

/** Parse detail page: inline config + adMultimediasInfo + description. */
export async function extractDetail(page) {
  return page.evaluate(() => {
    const html = document.documentElement.innerHTML;
    const cfg = {};
    const idM = html.match(/propertyId\s*:\s*(\d+)/);
    if (idM) cfg.propertyId = idM[1];
    const mm = window.adMultimediasInfo || {};
    const pics = (mm.fullScreenGalleryPics || []).map((p) => p.imageDataService || p.src).filter(Boolean);
    const features = [...document.querySelectorAll('.details-property_features li, .info-features > span')].map(
      (el) => el.textContent.replace(/\s+/g, ' ').trim()
    );
    const priceRaw = document.querySelector('.info-data-price, .price')?.textContent || String(mm.price || '');
    const price = parseInt(priceRaw.replace(/[^\d]/g, ''), 10);
    return {
      propertyId: cfg.propertyId,
      title: (mm.title || document.querySelector('h1')?.textContent || '').trim(),
      price: Number.isFinite(price) ? price : null,
      features,
      photos: pics,
      description: document.querySelector('.comment, [class*=comment] p')?.textContent.replace(/\s+/g, ' ').trim() || '',
      locationLines: [...document.querySelectorAll('#headerMap li')].map((el) => el.textContent.trim()),
    };
  });
}

/**
 * Extract coordinates from the rendered /mapa subpage.
 * Coordinates are JS-injected there (absent from raw HTML): a Google Static
 * Maps config with `center`. markerVisible enum: 2 = street known (no number),
 * 3 = district zone only. Lower values presumed exact marker.
 */
export async function extractMapCoords(page) {
  return page.evaluate(() => {
    const html = document.documentElement.innerHTML;
    const nums = [
      ...new Set([...html.matchAll(/(-?\d{1,2}\.\d{5,})/g)].map((m) => m[1])),
    ].map(Number);
    const lat = nums.find((n) => n > 39.5 && n < 41.5);
    const lng = nums.find((n) => n < -2.5 && n > -4.8);
    const mv = window.mapConfig ? Number(window.mapConfig.markerVisible) : null;
    const zoom = Number((html.match(/"zoom"\s*:\s*"?(\d+)/) || [])[1]) || null;
    return {
      lat: lat ?? null,
      lng: lng ?? null,
      markerVisible: mv,
      zoomHint: zoom,
      precision: mv != null && mv >= 3 ? 'district' : mv === 2 ? 'street' : 'exact',
    };
  });
}
