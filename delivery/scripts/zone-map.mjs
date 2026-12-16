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
async function ground(addr) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://${SHOP}/admin/api/2026-07/graphql.json`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": tok.access_token },
      body: JSON.stringify({ query: Q, variables: { input: { lineItems: [{ variantId: table.probes.variantId, quantity: 42 }],
        shippingAddress: { address1: "100 Main St", ...addr, countryCode: "US" } } } }),
    });
    const j = await r.json();
    if (j.errors) { await new Promise((s) => setTimeout(s, 2000)); continue; }
    const rate = j.data?.draftOrderCalculate?.calculatedDraftOrder?.availableShippingRates.find((x) => /UPS\W*Ground/i.test(x.title) && !/\bbox/i.test(x.title));
    return rate ? Number(rate.price.amount) : null;
  }
  return null;
}
const REF = { 2: ["11201", "Brooklyn", "NY"], 3: ["02201", "Boston", "MA"], 4: ["28202", "Charlotte", "NC"],
  5: ["30303", "Atlanta", "GA"], 6: ["33133", "Miami", "FL"], 7: ["80202", "Denver", "CO"], 8: ["90012", "Los Angeles", "CA"] };
const ref = {};
for (const [zone, [zip, city, provinceCode]] of Object.entries(REF)) ref[zone] = await ground({ zip, city, provinceCode });
console.error("Reference prices:", JSON.stringify(ref));
const zoneOf = (p) => { let best = 8; for (const [z, v] of Object.entries(ref).sort((a, b) => b[1] - a[1])) if (p >= v - 0.005) return +z; return 2; };
const zones = {}, odd = [], none = [];
for (const [zip3, [zip, city, provinceCode]] of Object.entries(samples)) {
  const p = await ground({ zip, city, provinceCode });
  if (p == null) { none.push(`${zip3} ${city} ${provinceCode}`); continue; }
  zones[zip3] = zoneOf(p);
  if (!Object.values(ref).some((v) => Math.abs(v - p) < 0.01)) odd.push(`${zip3} ${city} ${provinceCode} $${p} -> zone ${zones[zip3]}`);
}
console.error(`Mapped ${Object.keys(zones).length}; no quote ${none.length}: ${none.join(", ")}`);
console.error(`Price not exactly a zone price (surcharge?) ${odd.length}:\n${odd.join("\n")}`);
console.log("ZONES_JSON " + JSON.stringify({ origin: "10011", probeLb: 22.5, reference: ref, zones }));
