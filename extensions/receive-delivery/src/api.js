// Admin API calls for Receive delivery and the Ordering by the case card.
import {ORDERING_FIELDS, key, orderingMetafields} from './cases.js';

export async function admin(query, variables) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}

function check(payload, what) {
  const errs = payload?.userErrors || [];
  if (errs.length) throw new Error(`${what}: ${errs.map((e) => e.message).join('; ')}`);
  return payload;
}

export const PO_LIST = `query POs { inventoryPurchaseOrders(first: 50) { nodes {
  id name status dateCreated
  origin { supplierName }
  destination { name location { id } }
  transfers(first: 5) { nodes { id name status } }
} } }`;

export const PO_DETAIL = `query PO($id: ID!) { inventoryPurchaseOrder(id: $id) {
  id name status currency
  origin { supplierName }
  destination { name location { id } }
  lineItems(first: 100) { nodes {
    id title variantTitle supplierSku totalQuantity unitCost { amount }
    inventoryItem { id unitCost { amount } variants(first: 1) { nodes { id ${ORDERING_FIELDS} product { id title featuredMedia { preview { image { url } } } } } } }
  } }
  transfers(first: 5) { nodes {
    id name status receivedQuantity totalQuantity
    lineItems(first: 100) { nodes { id totalQuantity shippedQuantity pickedForShipmentQuantity inventoryItem { id } } }
  } }
} }`;

const SET_ITEMS = `mutation S($input: InventoryTransferSetItemsInput!, $k: String!) {
  inventoryTransferSetItems(input: $input) @idempotent(key: $k) { userErrors { message } } }`;
const REMOVE_ITEMS = `mutation R($input: InventoryTransferRemoveItemsInput!) {
  inventoryTransferRemoveItems(input: $input) { userErrors { message } } }`;
const READY = `mutation M($id: ID!) { inventoryTransferMarkAsReadyToShip(id: $id) { inventoryTransfer { status } userErrors { message } } }`;
const SHIP = `mutation C($input: InventoryShipmentCreateInput!, $k: String!) {
  inventoryShipmentCreateInTransit(input: $input) @idempotent(key: $k) { inventoryShipment { id } userErrors { message } } }`;
const RECEIVE = `mutation V($id: ID!, $k: String!) {
  inventoryShipmentReceive(id: $id, bulkReceiveAction: ACCEPTED) @idempotent(key: $k) {
    inventoryShipment { status totalAcceptedQuantity } userErrors { message } } }`;
const ADJUST = `mutation A($input: InventoryAdjustQuantitiesInput!, $k: String!) {
  inventoryAdjustQuantities(input: $input) @idempotent(key: $k) { userErrors { message } } }`;
const COST = `mutation U($id: ID!, $cost: Decimal!) { inventoryItemUpdate(id: $id, input: {cost: $cost}) { userErrors { message } } }`;
const SET_META = `mutation F($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`;

/** Receive through the purchase order's own transfer, so Shopify's records show the delivery. */
export async function receiveViaTransfer(transfer, plan, log) {
  if (plan.remove.length) {
    log('Removing items that did not arrive');
    const d = await admin(REMOVE_ITEMS, {input: {id: transfer.id, transferLineItemIds: plan.remove}});
    check(d.inventoryTransferRemoveItems, 'Remove items');
  }
  log('Setting bottle counts on the transfer');
  let d = await admin(SET_ITEMS, {input: {id: transfer.id, lineItems: plan.set}, k: key('set')});
  check(d.inventoryTransferSetItems, 'Set bottle counts');
  if (transfer.status === 'DRAFT') {
    log('Marking the transfer ready');
    d = await admin(READY, {id: transfer.id});
    check(d.inventoryTransferMarkAsReadyToShip, 'Mark ready');
  }
  log('Creating the shipment');
  d = await admin(SHIP, {input: {movementId: transfer.id, lineItems: plan.set}, k: key('ship')});
  const shipment = check(d.inventoryShipmentCreateInTransit, 'Create shipment').inventoryShipment;
  log('Receiving the bottles');
  d = await admin(RECEIVE, {id: shipment.id, k: key('recv')});
  return check(d.inventoryShipmentReceive, 'Receive').inventoryShipment;
}

/** Fallback when a purchase order has no transfer: add the bottles straight to Available. */
export async function receiveDirect(po, plan, locationId, log) {
  log('Adding bottles to stock');
  const d = await admin(ADJUST, {
    k: key('adj'),
    input: {
      name: 'available',
      reason: 'received',
      referenceDocumentUri: `gid://bottlerocket-print/ReceiveDelivery/${po.id.split('/').pop()}`,
      changes: plan.set.map((s) => ({inventoryItemId: s.inventoryItemId, locationId, delta: s.quantity})),
    },
  });
  check(d.inventoryAdjustQuantities, 'Add to stock');
}

export async function setCosts(updates, log) {
  for (const u of updates) {
    log('Updating cost per bottle');
    const d = await admin(COST, {id: u.id, cost: u.cost.toFixed(2)});
    check(d.inventoryItemUpdate, 'Cost per item');
  }
}

export async function saveOrdering(variantId, o) {
  const m = orderingMetafields(variantId, o);
  if (!m.length) return;
  const d = await admin(SET_META, {m});
  check(d.metafieldsSet, 'Save ordering');
}
