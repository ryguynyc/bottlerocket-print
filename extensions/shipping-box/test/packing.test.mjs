import assert from 'node:assert/strict';
import {planBoxes} from '../src/packing.js';
const b = (n, w = 3.5) => ({title: 'Wine', quantity: n, weightLb: w});
const names = (p) => p.boxes.map((x) => x.name).join('+');
assert.equal(names(planBoxes([b(1)])), '1-bottle shipper');
assert.equal(planBoxes([b(1)]).totalLb, 5);
assert.equal(names(planBoxes([b(2)])), '2-bottle shipper');
assert.equal(names(planBoxes([b(3)])), '3-bottle shipper');
assert.equal(names(planBoxes([b(4)])), '6-bottle shipper');
assert.equal(names(planBoxes([b(6)])), '6-bottle shipper');
assert.equal(names(planBoxes([b(7)])), '12-bottle shipper');
assert.equal(planBoxes([b(12)]).totalLb, 42);
assert.equal(planBoxes([b(2)]).totalLb, 8);
assert.equal(planBoxes([b(3)]).totalLb, 12);
assert.equal(planBoxes([b(6)]).totalLb, 21);
assert.equal(names(planBoxes([b(13)])), '12-bottle shipper+1-bottle shipper');
const six = {title: 'Athletic IPA 6-Pack', quantity: 1, weightLb: 6};
assert.equal(names(planBoxes([six])), 'Small items box (6)');
assert.equal(names(planBoxes([{...six, quantity: 2}])), 'Small items box (24)');
assert.equal(names(planBoxes([{...six, quantity: 4}])), 'Small items box (24)');
assert.equal(names(planBoxes([{...six, quantity: 5}])), 'Small items box (24)+Small items box (6)');
assert.equal(names(planBoxes([six, b(1)])), '1-bottle shipper+Small items box (6)');
assert.equal(names(planBoxes([b(3), {title: 'Tangry', quantity: 2, weightLb: 0.75}])), '3-bottle shipper+Small items box (6)');
assert.equal(names(planBoxes([{title: 'Voss Still 6-Pack', quantity: 1, weightLb: 21}])), '6-bottle shipper');
assert.deepEqual(planBoxes([{title: 'X', quantity: 1, weightLb: 0}]).missing, ['X']);
const mix = planBoxes([{key: 'a', title: 'Wine', quantity: 14, weightLb: 3.5}, {key: 'c', title: 'Tangry', quantity: 2, weightLb: 0.75}]);
assert.equal(names(mix), '12-bottle shipper+2-bottle shipper+Small items box (6)');
assert.deepEqual(mix.boxes.map((x) => x.items.map((r) => r.quantity)), [[12], [2], [2]]);
const voss = planBoxes([{key: 'v', title: 'Voss Still 6-Pack', quantity: 3, weightLb: 21}]);
assert.equal(names(voss), '12-bottle shipper+6-bottle shipper');
console.log('packing tests passed');

// 30 small units fill a 24 box first, then the 6 box (order #1007).
{
  const p = planBoxes([
    {key: 'ft', title: 'Fever Tree Tonic Water 4-Pack', quantity: 2, weightLb: 3},
    {key: 'pe', title: 'Peroni 0.0 6-Pack', quantity: 3, weightLb: 6},
    {key: 'ta', title: 'Tangry Tangerine Tantrum', quantity: 4, weightLb: 0.75},
  ]);
  assert.deepEqual(p.boxes.map((x) => [x.name, x.holds]), [['Small items box (24)', 24], ['Small items box (6)', 6]]);
}
