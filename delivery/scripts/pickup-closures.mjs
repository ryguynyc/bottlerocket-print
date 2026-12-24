// Turns Shopify's local pickup off for closed days and back on afterwards (src/closures.json), and
// keeps the closed-days sentence in the "ready for pickup" email. Safe to run any number of times:
// the last state it set is saved on the shop, and it only acts when that has to change.
// The app has shipping access (enough to switch pickup) but can't read location settings, so the
// pickup time and email text it restores live in closures.json: keep them the same as in
// Settings > Shipping and delivery > Pickup in store.
// MODE=check changes nothing: it prints the plan and tests that the app is allowed to do this.
import CONFIG from "../src/closures.json" with { type: "json" };
import { pickupShouldBeOff, pickupInstructions } from "../src/closures.js";

const { SHOP, CLIENT_ID, CLIENT_SECRET, MODE = "run" } = process.env;
const LOCATION = "gid://shopify/Location/115759481136"; // 5 West 19th Street

const tokRes = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "client_credentials", client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
});
const tok = await tokRes.json();
if (!tok.access_token) throw new Error("Token request failed");

async function gql(query, variables) {
  const r = await fetch(`https://${SHOP}/admin/api/2026-07/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": tok.access_token },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
}
async function mutate(query, variables) {
  const res = Object.values(await gql(query, variables))[0];
  if (res.userErrors.length) throw new Error(JSON.stringify(res.userErrors));
  return res;
}

const DISABLE = `mutation($id: ID!) { locationLocalPickupDisable(locationId: $id) { locationId userErrors { field message } } }`;
const ENABLE = `mutation($s: DeliveryLocationLocalPickupEnableInput!) { locationLocalPickupEnable(localPickupSettings: $s) { localPickupSettings { pickupTime instructions } userErrors { field message } } }`;

const { shop } = await gql(`{ shop { id metafield(namespace: "$app", key: "pickup_closure") { value } } }`);
const last = JSON.parse(shop.metafield?.value || "{}").state;
const now = new Date();
const instructions = pickupInstructions(now);
const want = pickupShouldBeOff(now) ? "off" : `on: ${instructions}`;
const say = (t) => console.log(`::notice::${t}`);

if (MODE === "check") {
  say(`Pickup should be ${want}`);
  // A location that doesn't exist: an allowed app gets "not found", one without permission gets ACCESS_DENIED.
  const probe = await gql(DISABLE, { id: "gid://shopify/Location/1" }).then((d) => JSON.stringify(d), (e) => `ERROR ${e.message}`);
  say(`Permission probe: ${probe}`);
  if (/ACCESS_DENIED|access denied/i.test(probe)) process.exit(1);
} else if (last === want) {
  say(`Nothing to change: pickup is already ${want === "off" ? "off" : "on"}.`);
} else {
  if (want === "off") await mutate(DISABLE, { id: LOCATION });
  else {
    const { localPickupSettings: saved } = await mutate(ENABLE, { s: { locationId: LOCATION, pickupTime: CONFIG.pickup.time, instructions } });
    if (saved.instructions !== instructions) throw new Error(`Shopify changed the pickup text: ${saved.instructions}`);
  }
  await mutate(`mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`,
    { m: [{ ownerId: shop.id, namespace: "$app", key: "pickup_closure", type: "json", value: JSON.stringify({ state: want, at: now.toISOString() }) }] });
  say(want === "off" ? "Pickup turned off for the closed day." : "Pickup is on, email text updated.");
}
