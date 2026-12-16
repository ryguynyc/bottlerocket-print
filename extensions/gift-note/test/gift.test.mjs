import assert from 'node:assert/strict';
import {giftFromOrder, cardPayload} from '../src/gift.js';

const order = {name: '#1012', customAttributes: [{key: 'Gift', value: 'Yes'}, {key: 'Gift wrap', value: 'Gift bag'},
  {key: 'Gift to', value: ' Sam '}, {key: 'Gift from', value: 'Alex'}, {key: 'Gift note', value: 'Cheers!'}],
  lineItems: {nodes: [{title: 'Gift wrap', variantTitle: 'Gift bag', currentQuantity: 2, product: {handle: 'gift-wrap'}},
    {title: 'Ghia Aperitivo', variantTitle: null, currentQuantity: 1, product: {handle: 'ghia'}}]}};
const g = giftFromOrder(order);
assert.equal(g.to, 'Sam'); assert.equal(g.from, 'Alex'); assert.equal(g.message, 'Cheers!');
assert.equal(g.wrap, 'Gift bag × 2'); assert.equal(g.found, true); assert.equal(g.order, '#1012');

const none = giftFromOrder({name: '#1', customAttributes: [{key: 'Gift wrap', value: 'None'}], lineItems: {nodes: []}});
assert.equal(none.wrap, ''); assert.equal(none.found, false);

const refunded = giftFromOrder({name: '#2', customAttributes: [{key: 'Gift wrap', value: 'Gift bag'}],
  lineItems: {nodes: [{title: 'Gift wrap', variantTitle: 'Gift bag', currentQuantity: 0, product: {handle: 'gift-wrap'}}]}});
assert.equal(refunded.wrap, 'Gift bag');

assert.deepEqual(cardPayload({to: 'a', size: 'x'}), {t: 'a', f: '', m: '', o: '', w: '', s: '4x6'});
assert.equal(cardPayload({message: 'x'.repeat(700), size: 'letter'}).m.length, 600);
console.log('gift tests ok');
