import test from 'node:test';
import assert from 'node:assert/strict';
import { csvText, dateRangeError, isHttpUrl, localDate, priceRangeError, skuInputError } from '../src/validation.ts';
import { rankingItems, rankingKey, rankingSourceUrl, rankingTitle } from '../src/ranking.ts';
import { imageVariants, productImageVariants } from '../src/imageSources.ts';

test('image variants preserve platform CDN order and signatures without mixing unrelated data', () => {
  const primary = 'https://p16.example/image?signature=abc%2Bdef&expires=123';
  const backup = 'https://p19.example/image?signature=abc%2Bdef&expires=123';
  assert.deepEqual(imageVariants({urls: [primary, backup], thumb_urls: [primary, 'https://p19.example/thumb'], uri: 'unrelated', avatar: {url: 'https://other.example/avatar'}}), [primary, backup, 'https://p19.example/thumb']);
  assert.deepEqual(imageVariants({url: 'javascript:alert(1)'}), []);
  assert.deepEqual(imageVariants(undefined), []);
  assert.deepEqual(imageVariants({urls: [{url: primary}]}), [primary]);
  assert.deepEqual(imageVariants({urls: [primary, backup], thumb_urls: ['https://p19.example/thumb']}, true), ['https://p19.example/thumb', primary, backup]);
});

test('product image fallbacks stay with the selected photo after a gallery reorder', () => {
  const a = 'https://cdn.example/a', b = 'https://cdn.example/b';
  const variants = productImageVariants({main_images: [
    {urls: [a, a + '?backup']}, {urls: [b], thumb_urls: [b + '?thumb']},
  ]});
  assert.deepEqual(variants.get(b), [b, b + '?thumb']);
  assert.deepEqual(variants.get(a + '?backup'), [a, a + '?backup']);
  assert.equal(variants.has('https://cdn.example/new-photo'), false);
  assert.equal(productImageVariants(null).size, 0);
});

test('ranking source links use exact video IDs and usernames rather than ambiguous nicknames', () => {
  assert.equal(rankingSourceUrl({id: '7628626385275325710'}, 'videos'), 'https://www.tiktok.com/player/v1/7628626385275325710?autoplay=0');
  assert.equal(rankingSourceUrl({user_name: '@creator.name', nick_name: 'Another person'}, 'creators'), 'https://www.tiktok.com/@creator.name');
  assert.equal(rankingSourceUrl({creator_name: 'creator_name'}, 'lives'), 'https://www.tiktok.com/@creator_name');
  for (const row of [{nick_name: 'Nickname'}, {user_name: 'https://example.com'}, {user_name: 'name/?redirect=evil'}]) {
    assert.equal(rankingSourceUrl(row, 'creators'), '');
  }
  for (const id of ['local-123', '123/?redirect=evil', 7628626385275325710]) {
    assert.equal(rankingSourceUrl({id}, 'videos'), '');
  }
  assert.equal(rankingSourceUrl({id: '7628626385275325710'}, 'products'), '');
});

test('ranking parsers accept empty lists and official creator names without treating nested metadata as rows', () => {
  assert.deepEqual(rankingItems({products: []}, 'products'), []);
  assert.equal(rankingItems({summary: {product_infos: [{id: 'wrong'}]}}, 'videos'), null);
  const row = {nick_name: 'Creator', product_infos: [{product_id: 'product'}]};
  assert.deepEqual(rankingItems({data: {videos: [row]}}, 'videos'), [row]);
  assert.equal(rankingTitle(row), 'Creator');
  assert.equal(rankingTitle({product_title: 'Existing product title'}), 'Existing product title');
  assert.equal(rankingKey(row, 'videos'), rankingKey({...row, view_count: 99}, 'videos'));
  assert.notEqual(rankingKey(row, 'videos'), rankingKey({...row, nick_name: 'Another creator'}, 'videos'));
});

test('SKU edits reject empty, negative, fractional or unsafe inventory without changing zero', () => {
  for (const stock of ['', ' ', '-1', '1.5', 'Infinity', '9007199254740992']) assert.ok(skuInputError('10', stock));
  for (const price of ['', ' ', '-1', 'Infinity', 'invalid']) assert.ok(skuInputError(price, '10'));
  assert.equal(skuInputError('0', '0'), '');
  assert.equal(skuInputError('12.50', '8'), '');
  assert.equal(skuInputError('', '8', false), '');
});

test('filters reject reversed prices and dates; open price bounds remain valid', () => {
  assert.ok(priceRangeError('20', '10'));
  assert.ok(priceRangeError('-1', ''));
  assert.equal(priceRangeError('', '0'), '');
  assert.equal(priceRangeError('10', ''), '');
  assert.ok(dateRangeError('2026-12-04', '2026-12-01'));
  assert.ok(dateRangeError('', '2026-12-01'));
  assert.equal(dateRangeError('2026-12-01', '2026-12-04'), '');
});

test('content URLs must be absolute HTTP(S) addresses', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,test', 'file:///secret', 'video.mp4', '']) assert.equal(isHttpUrl(url), false);
  assert.equal(isHttpUrl('https://example.com/video.mp4?version=2'), true);
});

test('calendar dates preserve the local day near midnight', () => {
  const d = new Date(2026, 11, 4, 0, 15);
  assert.equal(localDate(d), '2026-12-04');
});

test('CSV preserves unicode, quotes and newlines and neutralizes formulas in cells and headers', () => {
  const csv = csvText([{ '=header': '=HYPERLINK("https://example.com")', title: '商品,"新款"\n第二行', price: -2 }]);
  assert.ok(csv.startsWith('\uFEFF"\'=header"'));
  assert.ok(csv.includes('"\'=HYPERLINK(""https://example.com"")"'));
  assert.ok(csv.includes('"商品,""新款""\n第二行"'));
  assert.ok(csv.endsWith('"-2"'));
});
