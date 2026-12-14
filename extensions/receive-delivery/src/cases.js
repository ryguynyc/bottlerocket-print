// Ordering and receiving by the case, the way PayGo did it.
// A purchase order is entered in the supplier's units (for example 2 cases at $96.00).
// Each variant (one per size) remembers its Unit, Qty/Unit and Unit cost in brdry.order_* metafields.
// Receiving turns units into bottles for stock and sets Cost per item to the cost per bottle.

export const UNITS = ['Case', 'Pack', 'Bottle'];

export const ORDER_KEYS = {
  unit: 'order_unit',
  qty: 'order_qty_per_unit',
  cost: 'order_unit_cost',
  upc: 'order_case_upc',
  supplier: 'order_supplier',
  supplierSku: 'order_supplier_sku',
};

const TYPES = {
  order_unit: 'single_line_text_field',
  order_qty_per_unit: 'number_integer',
  order_unit_cost: 'number_decimal',
  order_case_upc: 'single_line_text_field',
  order_supplier: 'single_line_text_field',
  order_supplier_sku: 'single_line_text_field',
};

/** Whole number of at least 1, or null when blank or not a number. */
export function toQty(v) {
  const n = Math.round(Number(String(v ?? '').trim()));
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/** Money as a number, or null. Accepts "$96.00", "96", "1,096.50". */
export function toMoney(v) {
  const s = String(v ?? '').replace(/[$,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Cost per bottle, rounded to the cent. */
export function costPerItem(unitCost, qtyPerUnit) {
  const c = toMoney(unitCost);
  const q = toQty(qtyPerUnit);
  if (c == null || q == null) return null;
  return Math.round((c / q) * 100) / 100;
}

export function fmt(n) {
  return n == null ? '' : `$${Number(n).toFixed(2)}`;
}

/** Saved ordering settings from a variant's metafields (aliases o_unit etc. in the query). */
export function readOrdering(p) {
  const v = (k) => p?.[k]?.value ?? '';
  const qty = toQty(v('o_qty'));
  return {
    unit: v('o_unit') || (qty && qty > 1 ? 'Case' : ''),
    qty: qty ?? null,
    cost: toMoney(v('o_cost')),
    upc: v('o_upc'),
    supplier: v('o_supplier'),
    supplierSku: v('o_supplier_sku'),
  };
}

export const ORDERING_FIELDS = `
  o_unit: metafield(namespace: "brdry", key: "order_unit") { value }
  o_qty: metafield(namespace: "brdry", key: "order_qty_per_unit") { value }
  o_cost: metafield(namespace: "brdry", key: "order_unit_cost") { value }
  o_upc: metafield(namespace: "brdry", key: "order_case_upc") { value }
  o_supplier: metafield(namespace: "brdry", key: "order_supplier") { value }
  o_supplier_sku: metafield(namespace: "brdry", key: "order_supplier_sku") { value }`;

/** metafieldsSet inputs for one variant. Blank values are skipped (metafieldsDelete is not used). */
export function orderingMetafields(ownerId, o) {
  const vals = {
    order_unit: o.unit || '',
    order_qty_per_unit: toQty(o.qty) != null ? String(toQty(o.qty)) : '',
    order_unit_cost: toMoney(o.cost) != null ? toMoney(o.cost).toFixed(2) : '',
    order_case_upc: (o.upc || '').trim(),
    order_supplier: (o.supplier || '').trim(),
    order_supplier_sku: (o.supplierSku || '').trim(),
  };
  return Object.entries(vals)
    .filter(([, value]) => value !== '')
    .map(([key, value]) => ({ownerId, namespace: 'brdry', key, type: TYPES[key], value}));
}

/**
 * One row per purchase order line. The PO's quantity and cost are in the supplier's unit,
 * so a PO line "2 at $96.00" with Qty/Unit 12 means 24 bottles at $8.00.
 */
export function rowFromPoLine(line) {
  const variant = line.inventoryItem?.variants?.nodes?.[0];
  const product = variant?.product;
  const saved = readOrdering(variant);
  const qty = saved.qty ?? 1;
  const unit = saved.unit || (qty > 1 ? 'Case' : 'Bottle');
  const cost = line.unitCost?.amount != null ? Number(line.unitCost.amount) : saved.cost;
  return {
    key: line.id,
    inventoryItemId: line.inventoryItem?.id,
    variantId: variant?.id,
    title: [line.title || product?.title, line.variantTitle && line.variantTitle !== 'Default Title' ? line.variantTitle : ''].filter(Boolean).join(' · '),
    image: product?.featuredMedia?.preview?.image?.url || '',
    supplierSku: line.supplierSku || '',
    unit,
    qty: String(qty),
    cost: cost == null ? '' : Number(cost).toFixed(2),
    ordered: line.totalQuantity,
    received: String(line.totalQuantity),
    currentCost: line.inventoryItem?.unitCost?.amount != null ? Number(line.inventoryItem.unitCost.amount) : null,
    saved,
  };
}

/** Bottles a row adds to stock, or null when the row's numbers are not valid. */
export function rowBottles(row) {
  const q = toQty(row.qty);
  const r = Math.round(Number(String(row.received ?? '').trim() || 'NaN'));
  if (q == null || !Number.isFinite(r) || r < 0) return null;
  return q * r;
}

/** Totals and problems for the confirm button. */
export function summarize(rows) {
  let bottles = 0;
  const problems = [];
  for (const r of rows) {
    const b = rowBottles(r);
    if (b == null) problems.push(`${r.title}: check Qty/Unit and Units received`);
    else bottles += b;
    if (r.cost !== '' && toMoney(r.cost) == null) problems.push(`${r.title}: check Unit cost`);
    if (!r.inventoryItemId) problems.push(`${r.title}: not linked to a product`);
  }
  return {bottles, problems};
}

/** Pick the transfer to receive into: the first linked one that is not done or canceled. */
export function openTransfer(po) {
  const ts = po?.transfers?.nodes || [];
  return ts.find((t) => !['TRANSFERRED', 'CANCELED'].includes(t.status)) || null;
}

/** Can this app receive the transfer in one go? Only when nothing on it was shipped or received yet. */
export function transferProblem(t) {
  if (!t) return 'no-transfer';
  if ((t.receivedQuantity || 0) > 0) return 'Part of this delivery was already received in Shopify. Finish it on the transfer page in Shopify.';
  const shipped = (t.lineItems?.nodes || []).some((l) => (l.shippedQuantity || 0) > 0 || (l.pickedForShipmentQuantity || 0) > 0);
  if (shipped) return 'This transfer already has a shipment in Shopify. Receive it on the transfer page in Shopify.';
  return '';
}

/**
 * Plan the transfer edits: set each received item to its bottle count, remove lines that
 * got 0 or are not on the receipt. Returns {set: [{inventoryItemId, quantity}], remove: [transferLineItemId]}.
 */
export function transferPlan(transfer, rows) {
  const want = new Map();
  for (const r of rows) {
    const b = rowBottles(r) || 0;
    want.set(r.inventoryItemId, (want.get(r.inventoryItemId) || 0) + b);
  }
  const set = [];
  const remove = [];
  for (const l of transfer?.lineItems?.nodes || []) {
    const id = l.inventoryItem?.id;
    if (!want.get(id)) remove.push(l.id);
  }
  for (const [inventoryItemId, quantity] of want) if (quantity > 0) set.push({inventoryItemId, quantity});
  return {set, remove};
}

/** Cost per item updates: one per inventory item with a valid unit cost and qty. */
export function costUpdates(rows) {
  const out = new Map();
  for (const r of rows) {
    const c = costPerItem(r.cost, r.qty);
    if (c != null && r.inventoryItemId) out.set(r.inventoryItemId, c);
  }
  return [...out].map(([id, cost]) => ({id, cost}));
}

export function key(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
