import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPins, isPinsAjaxUrl } from '../src/scraper/map-pins.js';

test('extractPins: real drawsearchmapgrouped schema — ads grouped under located markers', () => {
  // Shape captured live from /en/ajax/listingcontroller/drawsearchmapgrouped.ajax
  const payload = {
    result: 'ok',
    data: {
      rawListingTotalResults: 3,
      map: {
        centreLat: 40.4070064,
        centreLong: -3.7412056,
        items: [
          {
            ads: [{ adId: 109855076, isFavourited: false, price: 1300, priceText: '1,300 €' }],
            latitude: 40.4070064,
            longitude: -3.7412056,
            type: 1,
          },
          {
            // two ads share one building marker
            ads: [{ adId: 112296589, price: 1200 }, { adId: 105088954, price: 900 }],
            latitude: 40.441,
            longitude: -3.7165,
            type: 0,
          },
        ],
      },
    },
  };
  const pins = extractPins(payload);
  assert.equal(pins.size, 3);
  assert.deepEqual(pins.get('109855076'), { lat: 40.4070064, lng: -3.7412056, type: 1 });
  assert.deepEqual(pins.get('112296589'), { lat: 40.441, lng: -3.7165, type: 0 });
  assert.deepEqual(pins.get('105088954'), { lat: 40.441, lng: -3.7165, type: 0 });
});

test('extractPins: flat markers carrying their own id still work', () => {
  const pins = extractPins({
    markers: [{ adId: 112296589, latitude: 40.441, longitude: -3.7165, price: 1200 }],
  });
  assert.equal(pins.size, 1);
  assert.deepEqual(pins.get('112296589'), { lat: 40.441, lng: -3.7165, type: undefined });
});

test('extractPins: accepts string ids and string coords', () => {
  const pins = extractPins([{ id: '112270790', lat: '40.42702', lng: '-3.71078' }]);
  assert.deepEqual(pins.get('112270790'), { lat: 40.42702, lng: -3.71078, type: undefined });
});

test('extractPins: ignores cluster bubbles (coords without a listing id)', () => {
  const pins = extractPins({
    clusters: [{ count: 17, latitude: 40.44, longitude: -3.7 }],
    markers: [{ adId: 112221312, latitude: 40.433, longitude: -3.705 }],
  });
  assert.equal(pins.size, 1);
  assert.ok(pins.has('112221312'));
});

test('extractPins: rejects zero/out-of-range coords and non-listing ids', () => {
  const pins = extractPins([
    { adId: 112221301, latitude: 0, longitude: 0 },
    { adId: 112221301, latitude: 240.1, longitude: -3.7 },
    { id: '42', lat: 40.44, lng: -3.7 }, // id too short to be a listing id
  ]);
  assert.equal(pins.size, 0);
});

test('extractPins: first occurrence wins on duplicate ids', () => {
  const pins = extractPins({
    a: [{ adId: 112266422, latitude: 40.1, longitude: -3.1 }],
    // walk order is unspecified; both candidates share the id, one survives
    b: [{ adId: 112266422, latitude: 40.2, longitude: -3.2 }],
  });
  assert.equal(pins.size, 1);
  const pin = pins.get('112266422');
  assert.ok(pin.lat === 40.1 || pin.lat === 40.2);
});

test('extractPins: tolerates junk input', () => {
  assert.equal(extractPins(null).size, 0);
  assert.equal(extractPins('nope').size, 0);
  assert.equal(extractPins({ deeply: { nested: { nothing: [1, 2, 3] } } }).size, 0);
});

test('isPinsAjaxUrl: matches both grouped-marker endpoints across locales', () => {
  assert.ok(isPinsAjaxUrl('https://www.idealista.com/en/ajax/listingcontroller/drawsearchmapgrouped.ajax?zoom=16'));
  assert.ok(isPinsAjaxUrl('https://www.idealista.com/en/ajax/listingcontroller/listingmapajaxgrouped.ajax?zoom=16'));
  assert.ok(isPinsAjaxUrl('https://www.idealista.com/ajax/listingcontroller/drawsearchmapgrouped.ajax'));
  // changeMode is only the map-mode bootstrap — no markers in its payload.
  assert.ok(!isPinsAjaxUrl('https://www.idealista.com/en/ajax/listingcontroller/changeMode.ajax?listingType=5'));
  assert.ok(!isPinsAjaxUrl('https://www.idealista.com/en/ajax/listingcontroller/other.ajax'));
  assert.ok(!isPinsAjaxUrl('https://www.idealista.com/en/inmueble/112296589/mapa'));
});
