import test from 'node:test';
import assert from 'node:assert/strict';
import {brandKey, checksOf, pick, sales, scoreOf, tabOf, tally, youtube, SCORED} from '../src/data.js';

const P = 'gid://shopify/Product/';
const order = (createdAt, items, extra = {}) => ({createdAt, test: false, cancelledAt: null, displayFinancialStatus: 'PAID', ...extra,
  lineItems: {nodes: items.map(([id, n]) => ({currentQuantity: n, product: id ? {id: P + id} : null}))}});

test('youtube links in every shape', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3s', 'youtu.be/dQw4w9WgXcQ?si=x', 'https://m.youtube.com/live/dQw4w9WgXcQ']) assert.equal(youtube(u).url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(youtube('https://youtube.com/shorts/dQw4w9WgXcQ?feature=share').url, 'https://www.youtube.com/shorts/dQw4w9WgXcQ');
  for (const u of ['', 'hello', 'https://vimeo.com/1', 'https://youtube.com/@dry', 'https://notyoutube.com/watch?v=dQw4w9WgXcQ']) assert.equal(youtube(u), null);
});

test('checks come from the store, back label is not scored', () => {
  const img = (alt) => ({type: 'IMAGE', alt});
  const p = {media: [img('X – bottle photo'), img('X – front label'), img('X – back label'), img('X – origin map')], story: 's', recipe: '', quote: 'q', short: ''};
  const c = checksOf(p, {vlog: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'});
  assert.equal(c.back, true);
  assert.equal(scoreOf(c), 6);
  assert.equal(SCORED.length, 8);
  assert.equal(checksOf({media: [img('')]}).bottle, true);
  assert.equal(checksOf({media: [img('X – origin map')]}).bottle, false);
  assert.equal(checksOf({media: [{type: 'EXTERNAL_VIDEO', alt: ''}]}).short, true);
});

test('brand keys are valid and shared', () => {
  assert.equal(brandKey('Drømme Ænd'), brandKey('drømme ænd'));
  assert.equal(brandKey("Do'Mo"), 'b-do-mo');
  assert.equal(brandKey('Yu'), 'b-yu');
  assert.ok(brandKey('x'.repeat(200)).length <= 64);
});

test('tabs', () => {
  assert.equal(tabOf({vendor: 'Ghia', status: 'ACTIVE'}), 'live');
  assert.equal(tabOf({vendor: 'Ghia', status: 'ARCHIVED'}), 'archived');
  assert.equal(tabOf({vendor: 'Bottlerocket Dry', status: 'ACTIVE'}), null);
});

test('tally skips tests, cancelled, unpaid and refunded items, and counts an order once', () => {
  const t = tally([order('a', [['1', 2], ['1', 3], ['2', 0], [null, 1]]), order('b', [['1', 9]], {test: true}), order('b', [['1', 9]], {cancelledAt: 'x'}), order('b', [['1', 9]], {displayFinancialStatus: 'PENDING'}), order('c', [['1', 1]], {displayFinancialStatus: 'PARTIALLY_REFUNDED'})]);
  assert.deepEqual(t, {1: [6, 2]});
});

test('older sales are saved once and never counted twice', () => {
  const all = [order('2026-12-16T00:00:00Z', [['1', 5]]), order('2027-01-20T00:00:00Z', [['1', 1], ['2', 2]]), order('2027-02-20T00:00:00Z', [['2', 4]])];
  let now = Date.parse('2026-12-22T00:00:00Z'), saved = null;
  let r = sales(saved, all.slice(0, 1), now);
  assert.equal(r.save, null);
  assert.deepEqual(r.totals, {1: [5, 1]});
  now = Date.parse('2027-02-01T00:00:00Z');
  r = sales(saved, all.slice(0, 2), now);
  assert.deepEqual(r.totals, {1: [6, 2], 2: [2, 1]});
  saved = r.save;
  assert.deepEqual(saved.t, {1: [5, 1]});
  // Dec 16 order is now outside Shopify's 60 days; the total still has it.
  now = Date.parse('2027-02-25T00:00:00Z');
  r = sales(saved, all.slice(1), now);
  assert.deepEqual(r.totals, {1: [6, 2], 2: [6, 2]});
  assert.equal(r.since, '2026-12-16T00:00:00Z');
  assert.equal(r.gap, false);
  assert.equal(sales(r.save, [], now + 90 * 86400e3).gap, true);
});

test('most sold first, then orders, then name; filters', () => {
  const row = (title, sold, x = {}) => ({title, vendor: 'V', productType: 'Tea', tab: 'live', createdAt: '', score: 1, checks: {}, sold, ...x});
  const rows = [row('B', [4, 1]), row('A', [4, 1]), row('C', [4, 2]), row('D', [9, 1]), row('E', [0, 0], {tab: 'draft'}), row('Drømme Rosé', [0, 0], {checks: {short: true}})];
  assert.deepEqual(pick(rows, {tab: 'live'}).map((r) => r.title), ['D', 'C', 'A', 'B', 'Drømme Rosé']);
  assert.deepEqual(pick(rows, {tab: 'live', q: 'rose v'}).map((r) => r.title), ['Drømme Rosé']);
  assert.equal(pick(rows, {tab: 'live', missing: 'short'}).length, 4);
});
