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

## Product checklist (Apps → Bottlerocket Print)

The app's full page: every product, most sold first, with what each one has and still needs, a workspace per product, a traffic ideas board, and the products no longer carried (Shopify's own Archived status, nothing is deleted).

- Extension: `extensions/product-checklist` (target `admin.app.home.render`). Pure logic is in `src/data.js`, all reads and writes in `src/api.js`, where the storage is listed. Run the tests with `node --test extensions/product-checklist/test/data.test.mjs`.
- It runs with the signed-in staff member's own permissions and needs no scopes beyond the ones the app already has.
- Sales come from Shopify orders. The app can only read the last 60 days, so older sales are added to a saved total (`$app` `sales_total`) when someone opens the page.
