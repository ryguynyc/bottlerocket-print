import test from 'node:test';
import assert from 'node:assert/strict';
import {costPerItem, costUpdates, orderingMetafields, rowBottles, rowFromPoLine, summarize, transferPlan, transferProblem, openTransfer, toMoney} from '../src/cases.js';

const fjellLine = {
  id: 'gid://shopify/InventoryPurchaseOrderLineItem/1', title: 'FJELL 01', variantTitle: 'Default Title', supplierSku: 'VLB-FJ-750',
  totalQuantity: 2, unitCost: {amount: '96.00'},
  inventoryItem: {id: 'gid://shopify/InventoryItem/11', unitCost: {amount: '7.50'}, variants: {nodes: [{id: 'v', o_qty: {value: '12'}, product: {id: 'gid://shopify/Product/1', title: 'FJELL 01'}}]}},
};

test('1 case of FJELL 01 = 12 bottles at $8.00 each', () => {
  const r = rowFromPoLine(fjellLine);
  assert.equal(r.unit, 'Case');
  assert.equal(r.qty, '12');
  assert.equal(r.cost, '96.00');
  assert.equal(r.received, '2');
  assert.equal(rowBottles(r), 24);
  assert.equal(rowBottles({...r, received: '1'}), 12);
  assert.equal(costPerItem(r.cost, r.qty), 8);
});

test('no saved pack size means bottles', () => {
  const line = {...fjellLine, inventoryItem: {...fjellLine.inventoryItem, variants: {nodes: [{id: 'v2', product: {id: 'p'}}]}}};
  const r = rowFromPoLine(line);
  assert.equal(r.unit, 'Bottle');
  assert.equal(rowBottles(r), 2);
});

test('money and rounding', () => {
  assert.equal(toMoney('$1,096.50'), 1096.5);
  assert.equal(costPerItem('57.72', '4'), 14.43);
  assert.equal(costPerItem('10', '3'), 3.33);
  assert.equal(costPerItem('', '3'), null);
  assert.equal(costPerItem('10', '0'), null);
});

test('summarize flags bad input', () => {
  const r = rowFromPoLine(fjellLine);
  assert.deepEqual(summarize([r]).bottles, 24);
  assert.equal(summarize([{...r, qty: 'x'}]).problems.length, 1);
  assert.equal(summarize([{...r, received: '-1'}]).problems.length, 1);
});

test('transfer plan sets bottles and drops lines that did not arrive', () => {
  const r1 = rowFromPoLine(fjellLine);
  const r2 = {...r1, key: 'k2', inventoryItemId: 'gid://shopify/InventoryItem/22', received: '0'};
  const t = {id: 'T', status: 'DRAFT', lineItems: {nodes: [
    {id: 'L1', inventoryItem: {id: 'gid://shopify/InventoryItem/11'}, totalQuantity: 2},
    {id: 'L2', inventoryItem: {id: 'gid://shopify/InventoryItem/22'}, totalQuantity: 1},
  ]}};
  const p = transferPlan(t, [r1, r2]);
  assert.deepEqual(p.set, [{inventoryItemId: 'gid://shopify/InventoryItem/11', quantity: 24}]);
  assert.deepEqual(p.remove, ['L2']);
  assert.deepEqual(costUpdates([r1]), [{id: 'gid://shopify/InventoryItem/11', cost: 8}]);
});

test('transfer checks', () => {
  assert.equal(openTransfer({transfers: {nodes: [{status: 'TRANSFERRED'}]}}), null);
  assert.equal(transferProblem({receivedQuantity: 0, lineItems: {nodes: [{shippedQuantity: 0}]}}), '');
  assert.match(transferProblem({receivedQuantity: 3, lineItems: {nodes: []}}), /already received/);
  assert.match(transferProblem({receivedQuantity: 0, lineItems: {nodes: [{shippedQuantity: 2}]}}), /shipment/);
});

test('metafields skip blanks and use the right types', () => {
  const m = orderingMetafields('P', {unit: 'Case', qty: '12', cost: '96', upc: '', supplier: 'Less Than 0.5%', supplierSku: ' VLB-FJ-750 '});
  assert.deepEqual(m.map((x) => [x.key, x.type, x.value]), [
    ['order_unit', 'single_line_text_field', 'Case'],
    ['order_qty_per_unit', 'number_integer', '12'],
    ['order_unit_cost', 'number_decimal', '96.00'],
    ['order_supplier', 'single_line_text_field', 'Less Than 0.5%'],
    ['order_supplier_sku', 'single_line_text_field', 'VLB-FJ-750'],
  ]);
});
