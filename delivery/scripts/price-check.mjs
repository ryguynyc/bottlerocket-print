// Daily price check (RyanG, Dec 15-16 2026). Asks Shopify for its own UPS Ground quotes (the label
// prices we pay in Shopify Shipping) for every box size to the priciest addresses in each region,
// using a draft-order calculation (nothing is saved). Every price is set to the highest quote +
// cushion (up or down) in src/prices.json, so the table follows real UPS pricing. Writes report.md for the email.
import fs from "node:fs";

const SHOP = process.env.SHOP;
const FILE = new URL("../src/prices.json", import.meta.url);
const table = JSON.parse(fs.readFileSync(FILE, "utf8"));
const TARE = 1.5; // Shopify adds the default package (1-bottle shipper) to the order weight.
// Hidden 0.5 lb product in the "Internal - rate probe" collection. UPS (Shopify Shipping) is active in
// Markets > United States for that collection only, so shoppers never see UPS but these drafts do.
const PROBE = table.probes.variantId;
const PROBE_LB = 0.5;

const tokRes = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "client_credentials", client_id: process.env.CLIENT_ID, client_secret: process.env.CLIENT_SECRET }),
});
const tok = await tokRes.json();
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

const Q = `mutation($input: DraftOrderInput!) { draftOrderCalculate(input: $input) {
  calculatedDraftOrder { availableShippingRates { title price { amount } } } userErrors { message } } }`;
const cache = new Map();
const ground = (lb, addr) => { const k = `${lb}|${addr.zip}`; if (!cache.has(k)) cache.set(k, quote(lb, addr)); return cache.get(k); };
async function quote(lb, addr) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`https://${SHOP}/admin/api/2026-07/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": tok.access_token },
      body: JSON.stringify({ query: Q, variables: { input: {
        lineItems: [{ variantId: PROBE, quantity: Math.max(1, Math.round((lb - TARE) / PROBE_LB)) }],
        shippingAddress: { ...addr, countryCode: "US" },
      } } }),
    });
    const j = await r.json();
    if (j.errors?.some((e) => e.extensions?.code === "THROTTLED")) { await new Promise((s) => setTimeout(s, 2000)); continue; }
    if (j.errors || j.data?.draftOrderCalculate?.userErrors?.length) throw new Error(JSON.stringify(j.errors || j.data.draftOrderCalculate.userErrors));
    // Shopify's own UPS options only (ours are titled "..., N boxes").
    const rates = j.data.draftOrderCalculate.calculatedDraftOrder.availableShippingRates.filter((x) => !/\bbox/i.test(x.title));
    const out = {};
    for (const [svc, def] of Object.entries(table.services)) {
      const r = rates.find((x) => new RegExp(def.match, "i").test(x.title));
      out[svc] = r ? Number(r.price.amount) : null;
    }
    return out;
  }
  return {};
}

const LABEL = { b1: "1 bottle", b2: "2 bottles", b3: "3 bottles", b6: "4-6 bottles", b12: "7-12 bottles", s6: "Small items (6)", s24: "Small items (24)" };
const raised = [], lower = [], missing = [];
const rows = [];
// One quote per zone town and box gives every UPS service at once; each service's zone price is
// the highest quote among that zone's towns (towns are listed per service zone in probes.addresses).
for (const [svc, def] of Object.entries(table.services)) {
  for (const [zone, addrs] of Object.entries(table.probes.addresses[svc])) {
    for (const [key, lb] of Object.entries(table.probes.billedLb)) {
      let worst = 0, where = "", gaps = 0;
      for (const a of addrs) {
        const q = (await ground(lb, a))[svc];
        if (q == null) { missing.push(`${def.name} ${zone} ${LABEL[key]} to ${a.city}`); gaps++; continue; }
        if (q > worst) { worst = q; where = a.city; }
      }
      if (!worst) continue;
      const cur = def.prices[zone][key];
      const need = Math.ceil(worst * (1 + table.cushion)) + (table.buffer?.[key] || 0);
      const tag = `${def.name} zone ${zone.slice(1)} ${LABEL[key]}`;
      rows.push(`| ${def.name} | ${zone.slice(1)} | ${LABEL[key]} | $${worst.toFixed(2)} (${where}) | $${cur ?? "-"} | $${need} |`);
      if (cur == null || need > cur) { raised.push(`${tag}: $${cur ?? "-"} -> $${need} (UPS $${worst.toFixed(2)} to ${where})`); def.prices[zone][key] = need; }
      else if (need < cur && !gaps) { lower.push(`${tag}: $${cur} -> $${need} (UPS $${worst.toFixed(2)} to ${where})`); def.prices[zone][key] = need; }
    }
  }
}

const today = new Date().toISOString().slice(0, 10);
if (raised.length || lower.length) { table.version = today; fs.writeFileSync(FILE, JSON.stringify(table, null, 2) + "\n"); }
const report = [
  `## Shipping price check ${today}`,
  raised.length ? `**Raised (live after the automatic deploy):**\n${raised.map((x) => `- ${x}`).join("\n")}` : "No price went up.",
  lower.length ? `**Lowered (live after the automatic deploy):**\n${lower.map((x) => `- ${x}`).join("\n")}` : "",
  missing.length ? `**Warning: Shopify gave no UPS Ground quote for:**\n${missing.map((x) => `- ${x}`).join("\n")}` : "",
  [`| Service | Zone | Box | Highest UPS quote | Our price | New price (quote + box cost) |`, "|---|---|---|---|---|---|", ...rows].join("\n"),
].filter(Boolean).join("\n\n");
fs.writeFileSync("report.md", report + "\n");
console.log(report);
const out = process.env.GITHUB_OUTPUT;
if (out) fs.appendFileSync(out, `raised=${raised.length || lower.length ? "true" : "false"}\nnotify=${raised.length || lower.length || missing.length ? "true" : "false"}\n`);
// Status for the order Shipping box card ("Rates checked ...").
const total = Object.values(table.probes.addresses).flatMap((z) => Object.values(z)).reduce((n, a) => n + a.length, 0) * Object.keys(table.probes.billedLb).length;
const status = { checkedAt: new Date().toISOString(), quotes: total - missing.length, expected: total,
  raised: raised.length, lowered: lower.length, version: table.version };
const shopId = (await gql(`{ shop { id } }`)).shop.id;
const set = await gql(`mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`,
  { m: [{ ownerId: shopId, namespace: "$app", key: "price_check", type: "json", value: JSON.stringify(status) }] });
if (set.metafieldsSet.userErrors.length) console.error("Status not saved:", JSON.stringify(set.metafieldsSet.userErrors));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
