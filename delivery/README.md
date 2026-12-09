# Bottlerocket Delivery rates

Checkout delivery rates for Bottlerocket Dry (5 W 19th St), served to Shopify as a carrier service.

| Where | Price |
|---|---|
| Manhattan up to and including 59th St, river to river | $15, free on carts of $100+ |
| 60th through 125th St | $15 per case, 12 items a case (any mix, rounded up) |
| Anywhere else | no delivery rate, so normal shipping rates show |

How the zone is decided (`src/rates.js`):
1. Address on a numbered street ("15 W 72nd St", "Central Park South", "MLK Blvd"): read the street number.
2. Anything else (avenues, Broadway, named places): geocode with NYC Planning GeoSearch (free, no key) and check which side of 59th / 125th it falls, at the midpoint between 59th/60th and 125th/126th. The geocode is only trusted if Manhattan and the same house number.
3. Geocoder down or no match: ZIP table (10019, 10022 count below 59th; 10065, 10027 count as 59th-125th).
Roosevelt Island (10044) and ZIPs above 125th get no delivery rate.

Tests: `cd delivery && npm test`.

## Switching it on (one time)
Needs third-party calculated rates on the store (Grow yearly billing, or ask Shopify Support to add it to monthly billing).
1. Cloudflare (free): create an API token with "Edit Cloudflare Workers", then add repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The workflow deploys to `https://bottlerocket-delivery.<account>.workers.dev`.
2. Add `write_shipping` to `scopes` in `shopify.app.toml`, merge, and approve the new permission in Shopify admin.
3. Add repo secret `SHOPIFY_CLIENT_SECRET` (Dev Dashboard → Bottlerocket Print → Settings) and repo variable `DELIVERY_CALLBACK_URL` (the workers.dev URL).
4. Actions → "Delivery rates" → Run workflow with "register" ticked.
5. In Shopify admin, turn off the two flat local delivery zones so customers don't see both.
