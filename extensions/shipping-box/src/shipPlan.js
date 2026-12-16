// Pure logic for the Shipping box card (tested in test/shipPlan.test.mjs): which boxes each open
// shipment needs, matching boxes to shipments after splitting, and the label request per box.
import {planBoxes, toPounds} from './packing.js';

// The saved packages in Settings > Shipping and delivery > Packages (Dec 15 2026): inches and empty weight.
export const PACKAGES = {
  'Shipper – 1 bottle': {dims: [15, 7, 5], tare: 1.5},
  'Shipper – 2 bottle': {dims: [15, 11, 5], tare: 1},
  'Shipper – 3 bottle': {dims: [20, 12, 6], tare: 1.5},
  'Shipper – 4 bottle': {dims: [15, 11, 8], tare: 0},
  'Shipper – 6 bottle': {dims: [20, 12, 9], tare: 0},
  'Shipper – 12 bottle': {dims: [20, 14, 12], tare: 0},
  'Small items box – up to 6': {dims: [14, 11, 11], tare: 2},
  'Small items box – up to 24': {dims: [22, 18, 11], tare: 3},
};
export const PKG_FOR = {'1-bottle shipper': 'Shipper – 1 bottle', '2-bottle shipper': 'Shipper – 2 bottle', '3-bottle shipper': 'Shipper – 3 bottle',
  '6-bottle shipper': 'Shipper – 6 bottle', '12-bottle shipper': 'Shipper – 12 bottle',
  'Small items box (6)': 'Small items box – up to 6', 'Small items box (24)': 'Small items box – up to 24'};
export const UPS_GROUND = {carrierCode: 'ups_shipping', serviceCode: '03'};
// Checkout service (from the rate app's code "br_<code>_<n>box_v...") -> UPS label service.
export const SERVICES = {ground: {name: 'UPS Ground', serviceCode: '03'}, '2day': {name: 'UPS 2nd Day Air', serviceCode: '02'}};
export function paidPlan(codes = []) {
  for (const c of codes) {
    const m = /^br_([a-z0-9]+)_(\d+)box/.exec(c || '');
    if (m && SERVICES[m[1]]) return {service: m[1], boxes: Number(m[2])};
  }
  return {service: 'ground', boxes: 0};
}

// Order type (RyanG, Dec 16 2026): the card shows only the step that fits.
// pickup = Shopify pickup (fulfillment order deliveryMethod PICK_UP); delivery = our same-day Manhattan
// rate (code br_delivery_*) or Shopify local delivery (LOCAL); everything else ships with UPS.
export const DELIVERY_ZONES = {below_59: 'Below 59th St', '59_125': '59th to 125th St'};
export function orderKind(codes = [], fulfillmentOrders = []) {
  const types = fulfillmentOrders.map((fo) => fo.deliveryMethod?.methodType).filter(Boolean);
  if (types.includes('PICK_UP')) return {kind: 'pickup'};
  for (const c of codes) {
    const m = /^br_delivery_(.+)$/.exec(c || '');
    if (m) return {kind: 'delivery', zone: DELIVERY_ZONES[m[1]] || null};
  }
  if (types.includes('LOCAL')) return {kind: 'delivery', zone: null};
  return {kind: 'ship'};
}

// Label cost estimate (RyanG, Dec 16 2026): Shopify gives apps no label price, but its UPS checkout
// quote for the same billed weight to the same address matches the label within cents. The quote
// uses the hidden "Rate probe" product (0.5 lb each; UPS is enabled only for it) in the default
// 1.5 lb package, so the probe count is the box's billed weight (actual or size-based, whichever is
// more, as UPS bills it) less that package.
export const PROBE_VARIANT = 'gid://shopify/ProductVariant/68892752675120';
export function billedLb(type, lb) {
  const [l, w, h] = PACKAGES[type].dims;
  return Math.max(Math.ceil(lb), Math.ceil((l * w * h) / 139));
}
// Per-box cost added on top of UPS in checkout prices (RyanG, Dec 16 2026; replaced the flat $2/$5).
// Keep in step with "buffer" in delivery/src/prices.json. (4-bottle orders pack in the 6-bottle box.)
export const BUFFER = {'Shipper – 1 bottle': 4, 'Shipper – 2 bottle': 5, 'Shipper – 3 bottle': 6, 'Shipper – 4 bottle': 8,
  'Shipper – 6 bottle': 8, 'Shipper – 12 bottle': 12, 'Small items box – up to 6': 4, 'Small items box – up to 24': 6};
export const probeQty = (billed) => Math.max(1, Math.round((billed - 1.5) / 0.5));
export const SERVICE_TITLE = {ground: /UPS\W*Ground/i, '2day': /2nd\W*Day/i};

export const isOpen = (fo) => ['OPEN', 'IN_PROGRESS'].includes(fo.status) && itemsOf(fo).length > 0;

export function itemsOf(fo) {
  return fo.lineItems.nodes.filter((n) => n.lineItem?.requiresShipping && n.remainingQuantity > 0).map((n) => ({
    key: n.id, li: n.lineItem.id, title: n.lineItem.title, quantity: n.remainingQuantity,
    weightLb: toPounds(n.lineItem.variant?.inventoryItem?.measurement?.weight),
  }));
}

// What's in a shipment, by order line item, so boxes can be matched to shipments after splitting.
export const sigOf = (pairs) => pairs.filter(([, q]) => q > 0).map(([li, q]) => `${li}:${q}`).sort().join('|');

// Suggested boxes for every open shipment: [{fo, type, qty: {foLineItemId: n}, byKey}]
export function planShipments(open) {
  return open.flatMap((fo) => {
    const items = itemsOf(fo);
    const byKey = Object.fromEntries(items.map((it) => [it.key, it]));
    return planBoxes(items).boxes.map((b) => ({
      fo, type: PKG_FOR[b.name] || 'Shipper – 1 bottle',
      qty: Object.fromEntries(items.map((it) => [it.key, b.items.filter((r) => r.key === it.key).reduce((n, r) => n + r.quantity, 0)])),
      byKey,
    }));
  });
}

export const lbOf = (b) => Math.round((Object.entries(b.qty).reduce((s, [k, n]) => s + (b.byKey[k]?.weightLb || 0) * n, 0) + PACKAGES[b.type].tare) * 4) / 4;

// Splits needed: every box after the first in its shipment moves to a new shipment.
export function splitsFor(boxes) {
  const byFo = new Map();
  for (const b of boxes) byFo.set(b.fo.id, [...(byFo.get(b.fo.id) || []), b]);
  return [...byFo].flatMap(([foId, list]) => list.slice(1).map((box) => ({
    id: foId, items: Object.entries(box.qty).filter(([, n]) => n > 0).map(([id, quantity]) => ({id, quantity})),
  })));
}

export const wantOf = (boxes) => boxes.map((b) => ({type: b.type, lb: lbOf(b), sig: sigOf(Object.entries(b.qty).map(([k, n]) => [b.byKey[k].li, n]))}));

// After splitting: each box takes the shipment with exactly its contents (identical boxes each take their own).
export function matchShipments(want, shipments) {
  const pool = [...shipments];
  return want.map((w) => {
    const i = pool.findIndex((fo) => sigOf(itemsOf(fo).map((it) => [it.li, it.quantity])) === w.sig);
    return {...w, fo: i < 0 ? null : pool.splice(i, 1)[0]};
  });
}

export function labelInput(t, now = new Date(), service = 'ground') {
  const [length, width, height] = PACKAGES[t.type].dims;
  return {
    fulfillmentOrderId: t.fo.id, shippingDatetime: now.toISOString(), notifyCustomer: true,
    packageInfo: {customPackage: {type: 'BOX', dimensions: {length, width, height, unit: 'INCHES'}, weight: {value: PACKAGES[t.type].tare || 0.1, unit: 'POUNDS'}}},
    totalWeight: {value: t.lb, unit: 'POUNDS'}, preferredRateSelection: {carrierCode: 'ups_shipping', serviceCode: (SERVICES[service] || SERVICES.ground).serviceCode},
  };
}
