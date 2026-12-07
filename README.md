# Bottlerocket Print

Free private Shopify app for Bottlerocket Dry. In the Shopify admin, select products in **Products**, then open **Print → Shelf labels** to print 3" × ¾" shelf labels (16 per letter page) for just those products. QR codes link to each product page on the store's primary domain.

- No server: the extension reads the selected products through the Admin API and draws the label sheet (layout + category colors) itself. Code: `extensions/shelf-labels/src/labels.js`.
- Category colors live in `LABEL_COLORS` in `labels.js` (keep in sync with the theme page `templates/collection.labels.liquid`).
- Deploys from GitHub Actions on every push to `main` (`.github/workflows/deploy.yml`) using the repo secret `SHOPIFY_SERVICE_ACCOUNT_TOKEN` (a Dev Dashboard service account token with App development permission for this app; it expires, so renew it in Shopify admin → Settings → Users → Security).
