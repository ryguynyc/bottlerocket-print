import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';

// The printable sheet is drawn by a static page on GitHub Pages (source: /page in this repo).
// Shopify's print preview can't show storefront pages (they refuse to be framed) or data: URLs.
const USE_STOREFRONT = false; // store pages refuse to load in the print preview (tested Dec 7)
const PAGE_URL = 'https://ryguynyc.github.io/bottlerocket-print/labels.html';

export default async () => {
  render(<Extension />, document.body);
};

const QUERY = `query Labels($ids: [ID!]!) {
  shop { primaryDomain { url } }
  nodes(ids: $ids) {
    ... on Product {
      handle vendor title productType tags hasOnlyDefaultVariant
      variants(first: 50) { nodes { sku price title } }
    }
  }
}`;

function b64url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function rows(nodes) {
  const out = [];
  for (const pr of nodes) {
    if (!pr) continue;
    // Only wine style tags matter for the color bar.
    const tags = (pr.tags || []).filter((t) => /^(red|ros[eé]|white)$/i.test(t));
    for (const v of pr.variants.nodes) {
      out.push([pr.handle, pr.vendor || '', pr.title || '', pr.productType || '', tags, v.sku || '', v.price,
        pr.hasOnlyDefaultVariant ? '' : v.title]);
    }
  }
  return out.sort((a, b) => (a[1] + a[2]).localeCompare(b[1] + b[2]));
}

function Extension() {
  const {data} = shopify;
  const ids = (data.selected || []).map((s) => s.id);
  const [state, setState] = useState({loading: true, error: null, rows: [], base: ''});
  const [copies, setCopies] = useState(1);
  const [showOut, setShowOut] = useState(true);
  const [kind, setKind] = useState('labels'); // 'labels' (3" x 13/16" shelf labels) or 'cards' (5x8 product cards)

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('shopify:admin/api/graphql.json', {
          method: 'POST',
          body: JSON.stringify({query: QUERY, variables: {ids}}),
        });
        const json = await res.json();
        if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
        setState({loading: false, error: null, rows: rows(json.data.nodes), base: json.data.shop.primaryDomain.url});
      } catch (e) {
        setState({loading: false, error: String(e.message || e), rows: [], base: ''});
      }
    })();
  }, []);

  const n = Math.max(1, Math.min(32, Number(copies) || 1));
  const labelCount = state.rows.length * n;
  let src = null;
  if (!state.loading && !state.error && state.rows.length) {
    const d = new Date();
    const payload = {b: state.base, d: `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`, o: showOut,
      i: state.rows.map((r) => r.concat(n))};
    // TEST: try the store's own label page first (Shopify-only). If the preview can't load it,
    // switch back to PAGE_URL (GitHub Pages).
    const numIds = ids.map((g) => String(g).split('/').pop()).join(',');
    src = USE_STOREFRONT
      ? String(state.base).replace(/\/+$/, '') + '/collections/all?view=labels&ids=' + numIds
      : PAGE_URL + '#' + b64url(JSON.stringify(payload));
  }
  const pages = Math.ceil(labelCount / 16);
  // Shopify-only route: the store's own label page, opened in a new tab with these products selected.
  const numIds = ids.map((g) => String(g).split('/').pop()).join(',');
  const cardsLink = state.base ? String(state.base).replace(/\/+$/, '') + '/collections/all?view=cards&ids=' + numIds : null;
  const storeLink = state.base
    ? String(state.base).replace(/\/+$/, '') + '/collections/all?view=labels&ids=' + ids.map((g) => String(g).split('/').pop()).join(',')
    : null;

  return (
    <s-admin-print-action src={kind === 'cards' ? null : src}>
      <s-stack direction="block" gap="base">
        <s-select label="What to print" value={kind} onChange={(e) => setKind(e.currentTarget.value)}>
          <s-option value="labels">Shelf labels (3" × 13/16", 16 per letter page)</s-option>
          <s-option value="cards">Product cards (5" × 8", one per card)</s-option>
        </s-select>
        {kind === 'cards' && (
          <s-stack direction="block" gap="base">
            <s-text type="strong">{ids.length} product card{ids.length === 1 ? '' : 's'} · 5" × 8" portrait</s-text>
            {cardsLink && <s-button variant="primary" href={cardsLink} target="_blank">Open cards in a new tab</s-button>}
            <s-text color="subdued">Click Print on that page. Paper size 5 × 8 in (card stock in Tray 1), scale 100%, margins None, Background graphics on.</s-text>
          </s-stack>
        )}
        {kind === 'labels' && (<s-stack direction="block" gap="base">
        {state.loading && <s-text>Loading {ids.length} products…</s-text>}
        {state.error && <s-banner tone="critical" heading="Couldn't load the products">{state.error}</s-banner>}
        {!state.loading && !state.error && (
          <s-text>
            {labelCount} label{labelCount === 1 ? '' : 's'} · {pages} letter page{pages === 1 ? '' : 's'} · 3" × 13/16"
          </s-text>
        )}
        {storeLink && (
          <s-button variant="primary" href={storeLink} target="_blank">Open label page in a new tab</s-button>
        )}
        <s-number-field
          label="Labels per product"
          value={String(copies)}
          min={1}
          max={32}
          onChange={(e) => setCopies(e.currentTarget.value)}
        ></s-number-field>
        <s-checkbox
          label="Print category, SKU and date outside the cut line"
          checked={showOut}
          onChange={(e) => setShowOut(e.currentTarget.checked)}
        ></s-checkbox>
        <s-text color="subdued">Print at 100% (actual size) with margins set to None. Cut on the dashed lines.</s-text>
        </s-stack>)}
      </s-stack>
    </s-admin-print-action>
  );
}
