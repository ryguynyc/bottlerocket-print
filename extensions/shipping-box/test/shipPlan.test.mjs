import test from 'node:test';
import assert from 'node:assert/strict';
import {isOpen, planShipments, splitsFor, wantOf, matchShipments, labelInput, itemsOf, orderKind} from '../src/shipPlan.js';

const w = (value) => ({inventoryItem: {measurement: {weight: {value, unit: 'POUNDS'}}}});
const foLine = (id, li, title, q, lb) => ({id, remainingQuantity: q, lineItem: {id: li, title, requiresShipping: true, variant: w(lb)}});

// Order #1006 exactly as the live Admin API returned it (Dec 16 2026, read-only query).
const ORDER_1006 = {id: 'gid://shopify/FulfillmentOrder/22551069786416', status: 'OPEN', lineItems: {nodes: [
  foLine('gid://shopify/FulfillmentOrderLineItem/51397643501872', 'gid://shopify/LineItem/51365742182704', 'Tangry Tangerine Tantrum', 3, 0.75),
  foLine('gid://shopify/FulfillmentOrderLineItem/51397643534640', 'gid://shopify/LineItem/51365742215472', 'Asahi 0.0 6-Pack', 2, 6),
  foLine('gid://shopify/FulfillmentOrderLineItem/51397643567408', 'gid://shopify/LineItem/51365742248240', 'Saicho Jasmine Sparkling Tea', 4, 0.75),
]}};

// Fake Shopify split: moves the given quantities to a new shipment with new shipment line ids.
let n = 0;
function split(fos, {id, items}) {
  const fo = fos.find((f) => f.id === id);
  const moved = items.map(({id: lid, quantity}) => {
    const line = fo.lineItems.nodes.find((l) => l.id === lid);
    line.remainingQuantity -= quantity;
    return {...structuredClone(line), id: `new-line-${++n}`, remainingQuantity: quantity};
  });
  fos.push({id: `new-fo-${++n}`, status: 'OPEN', lineItems: {nodes: moved}});
}
function run(fos) {
  const boxes = planShipments(fos.filter(isOpen));
  const want = wantOf(boxes);
  for (const sp of splitsFor(boxes)) split(fos, sp);
  return matchShipments(want, fos.filter(isOpen));
}

test('order #1006: one small-items-24 box, no split, label = 22x18x11 at 20.25 lb UPS Ground', () => {
  const fos = [structuredClone(ORDER_1006)];
  const boxes = planShipments(fos);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].type, 'Small items box – up to 24');
  assert.equal(splitsFor(boxes).length, 0);
  const todo = run(fos);
  assert.equal(todo[0].fo.id, ORDER_1006.id);
  const input = labelInput(todo[0], new Date('2026-12-16T15:00:00Z'));
  assert.deepEqual(input.packageInfo.customPackage.dimensions, {length: 22, width: 18, height: 11, unit: 'INCHES'});
  assert.deepEqual(input.totalWeight, {value: 20.25, unit: 'POUNDS'});
  assert.deepEqual(input.preferredRateSelection, {carrierCode: 'ups_shipping', serviceCode: '03'});
});

test('3 wines + Fever-Tree 4-pack + 2 Saicho: split once, 2 labels with the right boxes', () => {
  const fos = [{id: 'fo-1', status: 'OPEN', lineItems: {nodes: [
    foLine('l-w', 'li-w', 'Society Neue Brut', 3, 3.5), foLine('l-f', 'li-f', 'Fever-Tree Ginger Beer 4-Pack', 1, 3), foLine('l-s', 'li-s', 'Saicho Jasmine', 2, 0.75)]}}];
  const todo = run(fos);
  assert.equal(fos.filter(isOpen).length, 2);
  assert.deepEqual(todo.map((t) => [t.type, t.lb]), [['Shipper – 3 bottle', 12], ['Small items box – up to 6', 6.5]]);
  assert.equal(new Set(todo.map((t) => t.fo.id)).size, 2);
  assert.deepEqual(itemsOf(todo[1].fo).map((i) => i.title).sort(), ['Fever-Tree Ginger Beer 4-Pack', 'Saicho Jasmine']);
});

test('24 wines: two identical 12-bottle boxes each get their own shipment', () => {
  const fos = [{id: 'fo-1', status: 'OPEN', lineItems: {nodes: [foLine('l-w', 'li-w', 'Society Neue Brut', 24, 3.5)]}}];
  const todo = run(fos);
  assert.deepEqual(todo.map((t) => t.type), ['Shipper – 12 bottle', 'Shipper – 12 bottle']);
  assert.notEqual(todo[0].fo.id, todo[1].fo.id);
  assert.deepEqual(todo.map((t) => t.lb), [42, 42]);
});

test('14 wines + 2 Saicho: 3 boxes (12 + 2 + small), 2 splits', () => {
  const fos = [{id: 'fo-1', status: 'OPEN', lineItems: {nodes: [foLine('l-w', 'li-w', 'Wine', 14, 3.5), foLine('l-s', 'li-s', 'Saicho', 2, 0.75)]}}];
  const boxes = planShipments(fos);
  assert.equal(splitsFor(boxes).length, 2);
  const todo = run(fos);
  assert.deepEqual(todo.map((t) => t.type), ['Shipper – 12 bottle', 'Shipper – 2 bottle', 'Small items box – up to 6']);
  assert.ok(todo.every((t) => t.fo));
});

test('paid service from the shipping line code picks the UPS label service', async () => {
  const {paidPlan, orderKind, labelInput} = await import('../src/shipPlan.js');
  assert.deepEqual(paidPlan(['br_2day_2box_v2026-12-16']), {service: '2day', boxes: 2});
  assert.deepEqual(paidPlan([null, 'br_ground_1box_v2026-12-15']), {service: 'ground', boxes: 1});
  assert.deepEqual(paidPlan(['custom']), {service: 'ground', boxes: 0});
  const t = {fo: {id: 'fo1'}, type: 'Shipper – 1 bottle', lb: 5};
  assert.equal(labelInput(t, new Date(), '2day').preferredRateSelection.serviceCode, '02');
  assert.equal(labelInput(t).preferredRateSelection.serviceCode, '03');
});

test('order type: pickup, Manhattan delivery, ship', () => {
  assert.deepEqual(orderKind(['5 west 19th street'], [{deliveryMethod: {methodType: 'PICK_UP'}}]), {kind: 'pickup'});
  assert.deepEqual(orderKind(['br_delivery_below_59'], [{deliveryMethod: {methodType: 'SHIPPING'}}]), {kind: 'delivery', zone: 'Below 59th St'});
  assert.deepEqual(orderKind(['br_delivery_59_125'], []), {kind: 'delivery', zone: '59th to 125th St'});
  assert.deepEqual(orderKind([], [{deliveryMethod: {methodType: 'LOCAL'}}]), {kind: 'delivery', zone: null});
  assert.deepEqual(orderKind(['br_ground_2box_v2026-12-16'], [{deliveryMethod: {methodType: 'SHIPPING'}}]), {kind: 'ship'});
  assert.deepEqual(orderKind([], []), {kind: 'ship'});
});
