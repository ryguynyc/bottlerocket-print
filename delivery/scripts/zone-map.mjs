// One-time (re-runnable) UPS Ground zone map from our store (10011). For every 3-digit ZIP prefix
// it asks Shopify for the UPS Ground price of the same 22.5 lb probe box to one town in that prefix,
// then matches the price to the 7 zone prices of known reference towns. Prints src/zones.json.
// data/zip3-samples.json = one town per ZIP prefix (from the "zipcodes" npm data, nearest to the prefix centre).
import fs from "node:fs";

const SHOP = process.env.SHOP;
const table = JSON.parse(fs.readFileSync(new URL("../src/prices.json", import.meta.url), "utf8"));
const samples = JSON.parse(fs.readFileSync(new URL("./data/zip3-samples.json", import.meta.url), "utf8"));
const tok = await (await fetch(`https://${SHOP}/admin/oauth/access_token`, {
  method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "client_credentials", client_id: process.env.CLIENT_ID, client_secret: process.env.CLIENT_SECRET }),
})).json();
const Q = `mutation($input: DraftOrderInput!) { draftOrderCalculate(input: $input) {
  calculatedDraftOrder { availableShippingRates { title price { amount } } } userErrors { message } } }`;
async function quotes(addr) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://${SHOP}/admin/api/2026-07/graphql.json`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": tok.access_token },
      body: JSON.stringify({ query: Q, variables: { input: { lineItems: [{ variantId: table.probes.variantId, quantity: 42 }],
        shippingAddress: { address1: "100 Main St", ...addr, countryCode: "US" } } } }),
    });
    const j = await r.json();
    if (j.errors) { await new Promise((s) => setTimeout(s, 2000)); continue; }
    const rates = (j.data?.draftOrderCalculate?.calculatedDraftOrder?.availableShippingRates || []).filter((x) => !/\bbox/i.test(x.title));
    const pick = (re) => { const r = rates.find((x) => re.test(x.title)); return r ? Number(r.price.amount) : null; };
    return { ground: pick(/UPS\W*Ground/i), air: pick(/2nd\W*Day/i) };
  }
  return null;
}
const REF = { 2: ["11201", "Brooklyn", "NY"], 3: ["02201", "Boston", "MA"], 4: ["28202", "Charlotte", "NC"],
  5: ["30303", "Atlanta", "GA"], 6: ["33133", "Miami", "FL"], 7: ["80202", "Denver", "CO"], 8: ["90012", "Los Angeles", "CA"] };
// Raw quotes per ZIP prefix; zones are assigned from these offline (scripts/zone-assign.mjs),
// because rural towns carry UPS delivery-area surcharges on top of the zone price.
const raw = {};
const entries = Object.entries(samples);
let next = 0;
async function worker() {
  while (next < entries.length) {
    const [zip3, [zip, city, provinceCode]] = entries[next++];
    raw[zip3] = await quotes({ zip, city, provinceCode });
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
console.log("RAW_JSON " + JSON.stringify(raw));
