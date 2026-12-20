// Saves the shipping details Google reads (RyanG Dec 20 2026; see src/google-shipping.js):
// shop metafield brdry.google_shipping = per-box shipping lists from the live price table, and
// product metafield brdry.ship_box = which box one of that product ships in. Only changed values
// are written. Run by the daily price check after prices are saved, or by hand (WRITE=false = report only).
import fs from "node:fs";
import { buildGoogleShipping, boxKeyFor } from "../src/google-shipping.js";

const SHOP = process.env.SHOP;
const WRITE = process.env.WRITE !== "false";
const table = JSON.parse(fs.readFileSync(new URL("../src/prices.json", import.meta.url), "utf8"));
const zones = JSON.parse(fs.readFileSync(new URL("../src/zones.json", import.meta.url), "utf8"));

const tok = await (await fetch(`https://${SHOP}/admin/oauth/access_token`, {
  method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "client_credentials", client_id: process.env.CLIENT_ID, client_secret: process.env.CLIENT_SECRET }),
})).json();
if (!tok.access_token) throw new Error(`Token request failed: ${JSON.stringify(tok)}`);
async function gql(query, variables) {
  const r = await fetch(`https://${SHOP}/admin/api/2026-07/graphql.json`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": tok.access_token },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
}

const shop = (await gql(`{ shop { id metafield(namespace: "brdry", key: "google_shipping") { value } } }`)).shop;
const value = JSON.stringify(buildGoogleShipping(table, zones));
const writes = [];
if (shop.metafield?.value !== value) writes.push({ ownerId: shop.id, namespace: "brdry", key: "google_shipping", type: "json", value });

const changes = [];
let after = null;
do {
  const d = await gql(`query($after: String) { products(first: 100, after: $after, query: "status:active") {
    pageInfo { hasNextPage endCursor }
    nodes { id title metafield(namespace: "brdry", key: "ship_box") { value }
      variants(first: 1) { nodes { title inventoryItem { measurement { weight { value unit } } } } } } } }`, { after });
  for (const p of d.products.nodes) {
    const v = p.variants.nodes[0];
    const title = v && v.title !== "Default Title" ? `${p.title} - ${v.title}` : p.title;
    const key = boxKeyFor(title, v?.inventoryItem?.measurement?.weight);
    if (p.metafield?.value !== key) {
      changes.push(`${p.title}: ${p.metafield?.value ?? "-"} -> ${key}`);
      writes.push({ ownerId: p.id, namespace: "brdry", key: "ship_box", type: "single_line_text_field", value: key });
    }
  }
  after = d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null;
} while (after);

console.log(`Google shipping (prices ${table.version}): shop list ${writes.some((w) => w.key === "google_shipping") ? "changed" : "unchanged"}, ${changes.length} product box changes`);
for (const c of changes) console.log("  " + c);
if (!WRITE) { console.log("Report only, nothing saved."); process.exit(0); }
for (let i = 0; i < writes.length; i += 25) {
  const r = await gql(`mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`, { m: writes.slice(i, i + 25) });
  if (r.metafieldsSet.userErrors.length) throw new Error(JSON.stringify(r.metafieldsSet.userErrors));
}
console.log(`Saved ${writes.length} values.`);
