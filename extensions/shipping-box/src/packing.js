// Picks the shipper box for an order from RyanG's UPS Shipping Cheat Sheet (Dec 2026 rules):
// - Regular bottles: 1, 2, 3 bottle boxes; 4-6 bottles go in the 6-bottle box (no 4-bottle box);
//   7-12 in the 12-bottle box; over 12 starts another box.
// - Items under 375 mL with no big bottles: small items boxes (see below).
// - Mixed orders: bottles and small items go in separate boxes (one label each).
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

/**
 * items: [{key?, title, quantity, weightLb}] where weightLb is one product (the whole pack).
 * Fills boxes product by product (a pack is never split), bottles and small items separately.
 * Each box lists the items in it ({key, title, quantity}) so the order can be split one box per label.
 */
export function planBoxes(items) {
  let bottles = 0, smallUnits = 0, productLb = 0;
  const missing = [];
  const groups = {bottles: [], small: []};
  for (const it of items) {
    const q = it.quantity || 0;
    if (!q) continue;
    const units = packCount(it.title);
    if (!it.weightLb) missing.push(it.title);
    productLb += (it.weightLb || 0) * q;
    const big = (it.weightLb || 0) / units >= 2;
    if (big) bottles += units * q; else smallUnits += units * q;
    groups[big ? 'bottles' : 'small'].push({...it, units});
  }
  const boxes = [];
  // Biggest packs first, each into the first box with room (a pack is never split), so boxes fill
  // up before a new one starts: e.g. 30 cans = 24 + 6, not 20 + 10.
  const fill = (list, cap, kind, pick) => {
    const mine = [];
    const packs = list.flatMap((it) => Array.from({length: it.quantity}, () => it)).sort((a, b) => b.units - a.units);
    for (const it of packs) {
      let cur = mine.find((b) => b.holds + it.units <= cap);
      if (!cur) { cur = {holds: 0, kind, items: []}; mine.push(cur); boxes.push(cur); }
      cur.holds += it.units;
      const row = cur.items.find((r) => r.key === it.key && r.title === it.title);
      if (row) row.quantity += 1; else cur.items.push({key: it.key, title: it.title, quantity: 1});
    }
    for (const b of mine) Object.assign(b, pick(b.holds), {holds: b.holds, kind, items: b.items});
  };
  fill(groups.bottles, 12, 'bottles', bottleBox);
  fill(groups.small, 24, 'small', (n) => (n <= 6 ? CAN_BOX : BIG_CAN_BOX));
  const totalLb = productLb + boxes.reduce((s, b) => s + b.tare, 0);
  return {boxes, bottles, smallUnits, productLb, totalLb: Math.round(totalLb * 4) / 4, missing};
}
