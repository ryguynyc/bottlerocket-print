// One-time fill of "Ordering by the case" (brdry.order_* variant metafields) from the PayGo export
// (QtyPricing_QtyPerUnit, Vendor_Preferred, Vendor_SKU), matched by SKU. Never overwrites: a variant
// that already has a Qty / Unit is skipped, so staff edits win. Uses the app's client credentials.
import {readFileSync} from 'node:fs';

const {SHOP, CLIENT_ID, CLIENT_SECRET, DRY_RUN} = process.env;
if (!CLIENT_SECRET) throw new Error('Set SHOPIFY_CLIENT_SECRET.');
const seed = JSON.parse(readFileSync(new URL('./seed.json', import.meta.url)));

const tokenRes = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
  method: 'POST',
  headers: {'Content-Type': 'application/x-www-form-urlencoded'},
  body: new URLSearchParams({grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET}),
});
const tok = await tokenRes.json();
if (!tok.access_token) throw new Error(`Token request failed: ${JSON.stringify(tok)}`);
const gql = async (query, variables) => {
  const r = await fetch(`https://${SHOP}/admin/api/2026-07/graphql.json`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Shopify-Access-Token': tok.access_token},
    body: JSON.stringify({query, variables}),
  });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
};

const ids = seed.map((s) => s.variant);
const have = new Set();
for (let i = 0; i < ids.length; i += 100) {
  const d = await gql(`query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id q: metafield(namespace: "brdry", key: "order_qty_per_unit") { value } } } }`, {ids: ids.slice(i, i + 100)});
  for (const n of d.nodes) if (n?.q?.value) have.add(n.id);
}
const todo = seed.filter((s) => !have.has(s.variant));
const mf = [];
for (const s of todo) {
  const add = (key, type, value) => { if (value !== '' && value != null) mf.push({ownerId: s.variant, namespace: 'brdry', key, type, value: String(value)}); };
  add('order_unit', 'single_line_text_field', s.unit);
  add('order_qty_per_unit', 'number_integer', s.qty);
  add('order_supplier', 'single_line_text_field', s.supplier);
  add('order_supplier_sku', 'single_line_text_field', s.supplierSku);
}
console.log(`::notice::${seed.length} in seed, ${have.size} already set (skipped), ${todo.length} to fill (${mf.length} fields)${DRY_RUN ? ' [dry run]' : ''}`);
if (DRY_RUN) process.exit(0);
let errors = 0;
for (let i = 0; i < mf.length; i += 25) {
  const d = await gql(`mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`, {m: mf.slice(i, i + 25)});
  const e = d.metafieldsSet.userErrors;
  if (e.length) { errors += e.length; console.log(`::error::${JSON.stringify(e).slice(0, 500)}`); }
}
console.log(`::notice::Done. ${todo.length} sizes filled, ${errors} errors.`);
if (errors) process.exit(1);
