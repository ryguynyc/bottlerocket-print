// Creates (or updates) the "Bottlerocket Delivery" carrier service on the store.
// Uses the Bottlerocket Print app's client credentials; the app needs the write_shipping scope.
const { SHOP, CLIENT_ID, CLIENT_SECRET, CALLBACK_URL } = process.env;
if (!CLIENT_SECRET || !CALLBACK_URL) throw new Error("Set SHOPIFY_CLIENT_SECRET (secret) and DELIVERY_CALLBACK_URL (variable).");

const tokenRes = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "client_credentials", client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
});
const tok = await tokenRes.json();
if (!tok.access_token) throw new Error(`Token request failed: ${JSON.stringify(tok)}`);

const gql = async (query, variables) => {
  const r = await fetch(`https://${SHOP}/admin/api/2026-07/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": tok.access_token },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
};

const NAME = "Bottlerocket Delivery";
const existing = (await gql(`{ carrierServices(first: 50) { nodes { id name } } }`)).carrierServices.nodes.find((n) => n.name === NAME);
const input = { name: NAME, callbackUrl: CALLBACK_URL, active: true, supportsServiceDiscovery: true };
const data = existing
  ? await gql(`mutation($input: DeliveryCarrierServiceUpdateInput!) { carrierServiceUpdate(input: $input) { carrierService { id active } userErrors { field message } } }`, { input: { id: existing.id, ...input } })
  : await gql(`mutation($input: DeliveryCarrierServiceCreateInput!) { carrierServiceCreate(input: $input) { carrierService { id active } userErrors { field message } } }`, { input });
console.log(JSON.stringify(data));
console.log(`::notice::Registered: ${JSON.stringify(data)}`);
const errs = Object.values(data)[0].userErrors;
if (errs.length) process.exit(1);
