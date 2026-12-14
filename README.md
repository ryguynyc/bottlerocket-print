# Bottlerocket Print

Free private Shopify app for Bottlerocket Dry. In the Shopify admin, select products in **Products**, then open **Print → Shelf labels** to print 3" × ¾" shelf labels (16 per letter page) for just those products. QR codes link to each product page on the store's primary domain.

- No server: the extension reads the selected products through the Admin API and draws the label sheet (layout + category colors) itself. Code: `extensions/shelf-labels/src/labels.js`.
- Category colors live in `LABEL_COLORS` in `labels.js` (keep in sync with the theme page `templates/collection.labels.liquid`).
- Deploys from GitHub Actions on every push to `main` (`.github/workflows/deploy.yml`) using the repo secret `SHOPIFY_SERVICE_ACCOUNT_TOKEN` (a Dev Dashboard service account token with App development permission for this app; it expires, so renew it in Shopify admin → Settings → Users → Security).

## Generate content (product page → More actions)

Runs the Bottlerocket Dry generator (`dry-generate`) for one product, shows a review screen (description, SEO, `brdry.*` tasting/detail fields, links, tags, photos), and saves only the ticked fields. Fields that already have content, and anything the generator flags with VERIFY/REJECT, start unticked.

- Extension: `extensions/generate-content` (`src/fields.js` maps generator output to Shopify fields; `npm test` style tests in `test/`, run with `node --test extensions/generate-content/test/fields.test.mjs`).
- Bridge: `generator/` Cloudflare Worker. It checks the Shopify session token (signed with the app's client secret) and forwards to the engine with the engine key, so the key never reaches the browser. Deployed by `.github/workflows/generator.yml`.
- Photos: on Save, the chosen bottle photo and back label go to the bridge's `/images` route: background removed with Replicate (BiRefNet), stored in Shopify Files, then squared on white (`pad_color`) and the front label cropped (`crop=region`, boxes from Florence-2 OCR) by Shopify's image CDN. About 0.3¢ per photo. Needs repo secret `REPLICATE_API_TOKEN`.
- Repo secrets: `GENERATOR_API_KEY` (the engine's `x-api-key`), plus the existing `SHOPIFY_CLIENT_SECRET`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- The app asks for `write_products` and `write_files`; approve it in Shopify admin after the deploy.

## Receive delivery by the case (Products → More actions)

PayGo-style receiving. Staff enter the Shopify purchase order in the supplier's units (for example 2 cases at the case price), then open **Products → More actions → Receive delivery (by the case)**, pick the PO and check each line's Unit, Qty/Unit, Unit cost and Units received. Receive turns cases into bottles (1 case of 12 = 12 bottles), receives them on the PO's linked transfer (or straight into Available when the PO has no transfer), sets Cost per item to the cost per bottle, and remembers the numbers on the product.

- Code: `extensions/receive-delivery` (logic in `src/cases.js`, tests: `node --test extensions/receive-delivery/test/cases.test.mjs`).
- Product page card **Ordering by the case**: `extensions/case-ordering`. Pin it once on a product page (the ⋯ app blocks menu).
- Data: variant (size) metafields `brdry.order_unit`, `order_qty_per_unit`, `order_unit_cost`, `order_case_upc`, `order_supplier`, `order_supplier_sku`.
- Needs API 2026-10 (purchase orders are read-only in the API) and the inventory scopes in `shopify.app.toml`; approve them in Shopify admin after the deploy.
- If part of a transfer was already received or shipped in Shopify, the tool stops and says to finish it on Shopify's transfer page.
- Starting values: `ordering/seed.json` (Qty per Unit, supplier, supplier SKU from the PayGo export, matched by SKU) is written once by `.github/workflows/ordering-seed.yml` after merge. It never overwrites a size that already has a Qty / Unit.
