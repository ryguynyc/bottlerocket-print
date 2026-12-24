// Turns Shopify's local pickup off for closed days and back on afterwards (src/closures.json), and
// keeps the closed-days sentence in the "ready for pickup" email. Safe to run any number of times.
// It only turns pickup back on if it was the one that turned it off, using the settings it saved.
// MODE=check changes nothing: it prints the current state and tests that the app is allowed to do this.
import { pickupShouldBeOff, pickupNote, withNote } from "../src/closures.js";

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
const ENABLE = `mutation($s: DeliveryLocationLocalPickupEnableInput!) { locationLocalPickupEnable(localPickupSettings: $s) { localPickupSettings { pickupTime } userErrors { field message } } }`;
// Read through the shipping field: the app has shipping access, not the separate "locations" access.
const READ = `{ locationsAvailableForDeliveryProfilesConnection(first: 50) { nodes { id localPickupSettingsV2 { pickupTime instructions } } }
  shop { id metafield(namespace: "$app", key: "pickup_closure") { value } } }`;

const read = async () => {
  const { locationsAvailableForDeliveryProfilesConnection: found, shop } = await gql(READ);
  const location = found.nodes.find((l) => l.id === LOCATION);
  if (!location) throw new Error("Pickup location not found");
  return { current: location.localPickupSettingsV2, saved: JSON.parse(shop.metafield?.value || "{}"), shopId: shop.id };
};
const save = (shopId, value) => mutate(
  `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`,
  { m: [{ ownerId: shopId, namespace: "$app", key: "pickup_closure", type: "json", value: JSON.stringify(value) }] });
const enable = (s) => mutate(ENABLE, { s: { locationId: LOCATION, pickupTime: s.pickupTime, instructions: s.instructions } });

const now = new Date();
const { current, saved, shopId } = await read();
const off = pickupShouldBeOff(now);
const say = (t) => console.log(`::notice::${t}`);

if (MODE === "check") {
  say(`Pickup is ${current ? `on (${current.pickupTime})` : "off"}; it should be ${off ? "off" : "on"} now.`);
  // A location that doesn't exist: an allowed app gets "not found", one without permission gets ACCESS_DENIED.
  const probe = await gql(DISABLE, { id: "gid://shopify/Location/1" }).then((d) => JSON.stringify(d), (e) => `ERROR ${e.message}`);
  say(`Permission probe: ${probe}`);
  if (/ACCESS_DENIED|access denied/i.test(probe)) process.exit(1);
} else if (off && current) {
  await save(shopId, { closedByUs: true, settings: { ...current, instructions: withNote(current.instructions, "") } });
  await mutate(DISABLE, { id: LOCATION });
  if ((await read()).current) throw new Error("Pickup is still on");
  say("Pickup turned off for the closed day.");
} else if (!off && !current && saved.closedByUs) {
  await enable({ ...saved.settings, instructions: withNote(saved.settings.instructions, pickupNote(now)) });
  if (!(await read()).current) throw new Error("Pickup is still off");
  await save(shopId, { closedByUs: false });
  say("Pickup turned back on.");
} else if (!off && current && withNote(current.instructions, pickupNote(now)) !== current.instructions) {
  await enable({ ...current, instructions: withNote(current.instructions, pickupNote(now)) });
  say("Pickup email note updated.");
} else {
  say(`Nothing to change: pickup is ${current ? "on" : "off"}.`);
}
