import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {buildLabelsHTML, itemsFromProducts} from './labels.js';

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

function Extension() {
  const {data} = shopify;
  const ids = (data.selected || []).map((s) => s.id);
  const [state, setState] = useState({loading: true, error: null, items: [], base: ''});
  const [copies, setCopies] = useState(1);
  const [showOut, setShowOut] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('shopify:admin/api/graphql.json', {
          method: 'POST',
          body: JSON.stringify({query: QUERY, variables: {ids}}),
        });
        const json = await res.json();
        if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
        const base = String(json.data.shop.primaryDomain.url || '').replace(/\/+$/, '');
        setState({loading: false, error: null, items: itemsFromProducts(json.data.nodes), base});
      } catch (e) {
        setState({loading: false, error: String(e.message || e), items: [], base: ''});
      }
    })();
  }, []);

  let src = null;
  let labelCount = 0;
  if (!state.loading && !state.error && state.items.length) {
    const n = Math.max(1, Math.min(32, Number(copies) || 1));
    const list = [];
    state.items.forEach((it) => { for (let i = 0; i < n; i++) list.push(it); });
    labelCount = list.length;
    src = 'data:text/html;charset=utf-8,' + encodeURIComponent(buildLabelsHTML(list, state.base, {showOut}));
    if (src.length > 1900000) src = 'TOO_BIG';
  }
  const tooBig = src === 'TOO_BIG';
  if (tooBig) src = null;

  return (
    <s-admin-print-action src={src}>
      <s-stack direction="block" gap="base">
        {state.loading && <s-text>Loading {ids.length} products…</s-text>}
        {state.error && <s-banner tone="critical" heading="Couldn't load the products">{state.error}</s-banner>}
        {!state.loading && !state.error && (
          <s-text>
            {labelCount} label{labelCount === 1 ? '' : 's'} · {Math.ceil(labelCount / 16)} letter page{Math.ceil(labelCount / 16) === 1 ? '' : 's'} · 3" × 13/16"
          </s-text>
        )}
        {tooBig && <s-banner tone="warning" heading="Too many labels for one print">Select fewer products or lower the labels per product (about 200 labels at a time).</s-banner>}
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
      </s-stack>
    </s-admin-print-action>
  );
}
