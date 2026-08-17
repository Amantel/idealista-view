import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDetailHtml, parseMapaHtml } from '../src/scraper/parse-html.js';

test('parseDetailHtml photos: unquoted keys (live format), quoted, and escaped all collected', () => {
  const html = `
    <script>
      var gallery = [{imageUrl:"/inmueble/1/foto/1/",imageDataServiceWebp:"https://img4.idealista.com/blur/WEB_DETAIL/0/x/1.webp",imageDataService:"https://img4.idealista.com/blur/WEB_DETAIL/0/x/1.jpg",hoverText:"Surroundings"}];
      var a = {"src":"https://img4.idealista.com/blur/WEB_DETAIL/0/x/2.jpg"};
      var b = {\\"src\\":\\"https:\\/\\/img3.idealista.com\\/blur\\/WEB_DETAIL\\/0\\/x\\/3.jpg\\"};
      var dup = {src:"https://img4.idealista.com/blur/WEB_DETAIL/0/x/2.jpg"};
      var notOurs = {"src":"https://cdn.example.com/pic.jpg"};
    </script>`;
  const { photos } = parseDetailHtml(html);
  assert.deepEqual(photos, [
    'https://img4.idealista.com/blur/WEB_DETAIL/0/x/1.jpg',
    'https://img4.idealista.com/blur/WEB_DETAIL/0/x/2.jpg',
    'https://img3.idealista.com/blur/WEB_DETAIL/0/x/3.jpg',
  ]);
});

test('parseDetailHtml photos: webp duplicates excluded, multi-digit img host kept', () => {
  const html = '{imageDataServiceWebp:"https://img12.idealista.com/a/b.webp",imageDataService:"https://img12.idealista.com/a/b.jpg"}';
  assert.deepEqual(parseDetailHtml(html).photos, ['https://img12.idealista.com/a/b.jpg']);
});

test('parseDetailHtml photos: size variants of one image dedupe to the WEB_DETAIL one', () => {
  const html = `
    {imageDataService:"https://img4.idealista.com/blur/WEB_DETAIL-M-L/0/x/10/5f/73/1465118537.jpg"}
    {imageDataService:"https://img4.idealista.com/blur/WEB_DETAIL/0/x/10/5f/73/1465118537.jpg"}
    {imageDataService:"https://img4.idealista.com/blur/WEB_DETAIL_TOP/0/x/10/5f/73/1465118537.jpg"}`;
  assert.deepEqual(parseDetailHtml(html).photos, [
    'https://img4.idealista.com/blur/WEB_DETAIL/0/x/10/5f/73/1465118537.jpg',
  ]);
});

test('parseMapaHtml: static-map center + markerVisible + zoom', () => {
  const html = 'staticmap?center=40.4410303%2C-3.7165381&zoom=15" markerVisible: "2"';
  const c = parseMapaHtml(html);
  assert.equal(c.lat, 40.4410303);
  assert.equal(c.lng, -3.7165381);
  assert.equal(c.markerVisible, 2);
  assert.equal(c.zoomHint, 15);
  assert.equal(c.precision, 'street');
});
