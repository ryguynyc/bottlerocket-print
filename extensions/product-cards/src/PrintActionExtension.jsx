import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';

// 5" x 8" product cards are drawn by the store's own theme page (templates/collection.cards.liquid).
// Shopify's print preview can't show store pages, so this opens that page in a new tab with the
// selected products, and staff print from there onto 5x8 card stock.

export default async () => {
  render(<Extension />, document.body);
};

function Extension() {
  const {data} = shopify;
  const ids = (data.selected || []).map((s) => String(s.id).split('/').pop());
  const [base, setBase] = useState('');
  const [error, setError] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('shopify:admin/api/graphql.json', {
          method: 'POST',
          body: JSON.stringify({query: '{ shop { primaryDomain { url } } }'}),
        });
        const json = await res.json();
        setBase(String(json.data.shop.primaryDomain.url).replace(/\/+$/, ''));
      } catch (e) {
        setError(String(e.message || e));
      }
    })();
  }, []);

  const link = base ? `${base}/collections/all?view=cards&ids=${ids.join(',')}` : null;
  const n = ids.length;

  return (
    <s-admin-print-action src={null}>
      <s-stack direction="block" gap="base">
        <s-text type="strong">{n} product card{n === 1 ? '' : 's'} · 5" × 8" portrait</s-text>
        {error && <s-banner tone="critical" heading="Couldn't load the store address">{error}</s-banner>}
        {link && <s-button variant="primary" href={link} target="_blank">Open cards in a new tab</s-button>}
        <s-text color="subdued">
          The cards open on your store's card page with these products selected. Click Print there, set paper size to 5 × 8 in (card stock in Tray 1), scale 100%, margins None, and Background graphics on.
        </s-text>
      </s-stack>
    </s-admin-print-action>
  );
}
