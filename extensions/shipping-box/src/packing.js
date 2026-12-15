// Picks the shipper box for an order from RyanG's UPS Shipping Cheat Sheet (Dec 2026 rules):
// - Regular bottles: 1, 2, 3 bottle boxes; 4-6 bottles go in the 6-bottle box (no 4-bottle box);
//   7-12 in the 12-bottle box; over 12 starts another box.
// - Items under 375 mL with no big bottles: small items boxes (see below).
// - Mixed: a pack of small items fills 2 bottle slots, a single small item 1 slot.
// Product weights are the full pack; a unit weighing 2 lb or more is a "big bottle".
// Dec 15 2026 (RyanG's packed-weight chart): every 375 mL-1 L bottle weighs 3.5 lb, and the empty box
// weights below make full boxes land on the chart: 1 = 5 lb, 2 = 8, 3 = 12, 6 = 21 (chart 20), 12 = 42.

export const BOXES = {
  1: {name: '1-bottle shipper', size: '15 x 7 x 5', tare: 1.5},
  2: {name: '2-bottle shipper', size: '15 x 11 x 5', tare: 1},
  3: {name: '3-bottle shipper', size: '20 x 12 x 6', tare: 1.5},
  6: {name: '6-bottle shipper', size: '20 x 12 x 9', tare: 0},
  12: {name: '12-bottle shipper', size: '20 x 14 x 12', tare: 0},
};
// Under 375 mL (RyanG Dec 15 2026): up to 6 items in the 11 x 11 x 14 box, up to 24 in the
// 11 x 18 x 22 box; the 25th item starts a new box.
export const CAN_BOX = {name: 'Small items box (6)', size: '11 x 11 x 14', tare: 2};
export const BIG_CAN_BOX = {name: 'Small items box (24)', size: '11 x 18 x 22', tare: 3};

export function packCount(title = '') {
  const m = String(title).match(/(\d+)\s*-?\s*pack/i);
  return m ? Math.max(1, parseInt(m[1], 10)) : 1;
}

export function toPounds(w) {
  if (!w || !w.value) return 0;
  const f = {POUNDS: 1, OUNCES: 1 / 16, KILOGRAMS: 2.20462, GRAMS: 0.00220462}[w.unit] ?? 1;
  return w.value * f;
}

function bottleBox(slots) {
  for (const k of [1, 2, 3, 6, 12]) if (slots <= k) return BOXES[k];
  return BOXES[12];
}

/** items: [{title, quantity, weightLb}] where weightLb is one product (the whole pack). */
export function planBoxes(items) {
  let bottles = 0, smallUnits = 0, smallSlots = 0, productLb = 0;
  const missing = [];
  for (const it of items) {
    const q = it.quantity || 0;
    if (!q) continue;
    const units = packCount(it.title);
    if (!it.weightLb) missing.push(it.title);
    productLb += (it.weightLb || 0) * q;
    const perUnit = (it.weightLb || 0) / units;
    if (perUnit >= 2) bottles += units * q;
    else { smallUnits += units * q; smallSlots += (units > 1 ? 2 : 1) * q; }
  }
  const boxes = [];
  if (bottles === 0 && smallUnits > 0) {
    let left = smallUnits;
    while (left > 24) { boxes.push(BIG_CAN_BOX); left -= 24; }
    if (left > 0) boxes.push(left <= 6 ? CAN_BOX : BIG_CAN_BOX);
  } else {
    let slots = bottles + smallSlots;
    while (slots > 12) { boxes.push(BOXES[12]); slots -= 12; }
    if (slots > 0) boxes.push(bottleBox(slots));
  }
  const totalLb = productLb + boxes.reduce((s, b) => s + b.tare, 0);
  return {boxes, bottles, smallUnits, productLb, totalLb: Math.round(totalLb * 4) / 4, missing};
}
