// Weekly shipping check (RyanG, Dec 16 2026): for every order whose labels were bought from the
// order's Shipping box card in the last 7 days, compares what the customer paid for shipping with
// what the labels cost (Shopify's UPS quote saved at purchase, $app:label_cost). Writes report.md;
// the workflow emails it as a GitHub issue. Orders labelled outside the card have no cost saved.
import fs from "node:fs";

const SHOP = process.env.SHOP;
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

const since = new Date(Date.now() - 7 * 864e5).toISOString();
const Q = `query($q: String!, $after: String) { orders(first: 100, after: $after, query: $q) {
  pageInfo { hasNextPage endCursor }
  nodes { name test cancelledAt shippingAddress { city provinceCode zip }
    totalShippingPriceSet { shopMoney { amount } }
    labelCost: metafield(namespace: "$app", key: "label_cost") { jsonValue } } } }`;
const rows = [];
let after = null;
do {
  const d = await gql(Q, { q: `updated_at:>='${since}'`, after });
  for (const o of d.orders.nodes) {
    const lc = o.labelCost?.jsonValue;
    if (!lc || lc.total == null || o.cancelledAt) continue;
    if (lc.at && lc.at < since) continue;
    const paid = Number(o.totalShippingPriceSet.shopMoney.amount);
    rows.push({ name: o.name, test: o.test, where: `${o.shippingAddress?.city || ""} ${o.shippingAddress?.provinceCode || ""} ${o.shippingAddress?.zip || ""}`.trim(),
      paid, cost: lc.total, boxes: lc.boxes?.length || 0, diff: Math.round((paid - lc.total) * 100) / 100 });
  }
  after = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null;
} while (after);

const short = rows.filter((r) => r.diff < 0);
const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
const $ = (n) => `$${n.toFixed(2)}`;
const report = [
  `## Shipping paid vs label cost, week to ${new Date().toISOString().slice(0, 10)}`,
  rows.length
    ? `${rows.length} order${rows.length === 1 ? "" : "s"} labelled from the order card. Customers paid ${$(sum("paid"))}, labels cost about ${$(sum("cost"))} (${sum("paid") >= sum("cost") ? `${$(sum("paid") - sum("cost"))} over` : `${$(sum("cost") - sum("paid"))} short`}).`
    : "No orders were labelled from the order card this week.",
  short.length ? `**Labels cost more than the customer paid (${short.length}):**\n${short.map((r) => `- ${r.name} ${r.where}: paid ${$(r.paid)}, labels ${$(r.cost)}, short ${$(-r.diff)}`).join("\n")}` : rows.length ? "No order cost more to ship than the customer paid." : "",
  rows.length ? ["| Order | Ship to | Boxes | Paid | Labels | Difference |", "|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.name}${r.test ? " (test)" : ""} | ${r.where} | ${r.boxes} | ${$(r.paid)} | ${$(r.cost)} | ${r.diff >= 0 ? "+" : "-"}${$(Math.abs(r.diff))} |`)].join("\n") : "",
  "_Label cost = Shopify's UPS quote for the same boxes and address when the labels were bought (matches the label within a few cents). Orders labelled outside the Shipping box card aren't included._",
].filter(Boolean).join("\n\n");
fs.writeFileSync("report.md", report + "\n");
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
