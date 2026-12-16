// Daily Description sync (RyanG, Dec 16 2026). The product Description (descriptionHtml) is never
// shown on product pages (the theme builds them from brdry.* fields), but Google, the Shop app,
// Shopify search and POS read it. It is an automatic copy of the page fields, built by the same
// composeDescription the generator uses on Save, so it never says anything the page doesn't.
// For every active or draft product: compose from the current brdry fields, and if the text differs
// from the stored Description, write it. WRITE=1 writes; otherwise it only reports.
import fs from "node:fs";
import { composeDescription } from "../extensions/generate-content/src/fields.js";

const SHOP = process.env.SHOP;
const WRITE = process.env.WRITE === "1";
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

/** Text only, so Shopify's own HTML reformatting never counts as a change. */
export const textOf = (h) => String(h || "")
  .replace(/<\/(p|li|h3|ul)>/g, " ").replace(/<[^>]+>/g, " ")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|’/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ").trim().toLowerCase();

const Q = `query($after: String) { products(first: 50, after: $after, query: "status:active OR status:draft") {
  pageInfo { hasNextPage endCursor }
  nodes { id title descriptionHtml metafields(first: 50, namespace: "brdry") { nodes { key value } } } } }`;
const M = `mutation($p: ProductUpdateInput!) { productUpdate(product: $p) { userErrors { field message } } }`;

const changed = [], failed = [];
let seen = 0, after = null;
do {
  const d = await gql(Q, { after });
  for (const p of d.products.nodes) {
    seen++;
    const html = composeDescription(Object.fromEntries(p.metafields.nodes.map((m) => [m.key, m.value])));
    if (!html || textOf(html) === textOf(p.descriptionHtml)) continue;
    const why = p.descriptionHtml ? "out of date" : "blank";
    if (WRITE) {
      const r = await gql(M, { p: { id: p.id, descriptionHtml: html } });
      if (r.productUpdate.userErrors.length) { failed.push(`${p.title}: ${JSON.stringify(r.productUpdate.userErrors)}`); continue; }
    }
    changed.push(`${p.title} (${why})`);
  }
  after = d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null;
} while (after);

const report = [
  `## Description sync ${new Date().toISOString().slice(0, 10)} (${WRITE ? "written" : "report only, nothing written"})`,
  `${seen} products checked, ${changed.length} ${WRITE ? "updated" : "would update"}${failed.length ? `, ${failed.length} failed` : ""}.`,
  changed.length ? changed.map((c) => `- ${c}`).join("\n") : "",
  failed.length ? `**Failed:**\n${failed.map((c) => `- ${c}`).join("\n")}` : "",
].filter(Boolean).join("\n\n");
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
if (failed.length) process.exit(1);
