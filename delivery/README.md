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
Needs third-party calculated rates on the store (on since Dec 9 2026, Grow yearly billing).
1. Cloudflare (free): sign up, open Workers & Pages once so the account gets a workers.dev subdomain, then create an API token from the "Edit Cloudflare Workers" template. Add repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
2. The app asks for `write_shipping` (in `shopify.app.toml`); approve it in Shopify admin after the deploy.
3. Add repo secret `SHOPIFY_CLIENT_SECRET` (Dev Dashboard, Bottlerocket Print, Settings, Client secret).
4. Actions, "Delivery rates", Run workflow. It tests, deploys the worker, and creates or updates the "Bottlerocket Delivery" carrier service with the worker URL. Every later push to `delivery/` on main redeploys.
5. Turn off the flat local delivery zones so customers don't see two delivery options.

## Closed days

`src/closures.json` lists days with no pickup and no Manhattan delivery. The rate app moves delivery to
the next open day and names it at checkout. `.github/workflows/pickup-closures.yml` turns Shopify's
local pickup off from 8 PM New York time the evening before, and back on when the closed day ends.
To add a day, add its date to `closures.json` and matching cron lines to that workflow.
