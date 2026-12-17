import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {giftFromOrder, cardPayload} from './gift.js';

// Order page > Print > Gift note. Shows the gift note the shopper typed in the cart (editable here
// for typos, nothing is saved back) and prints it on a card. The card itself is a static page on
// Cloudflare Worker "bottlerocket-pages" (page/worker.js): Shopify's print preview needs finished HTML with CORS.
const PAGE_URL = 'https://bottlerocket-pages.ryan-002.workers.dev/gift-note.html';

export default async () => {
  render(<Extension />, document.body);
};

const QUERY = `query G($id: ID!) { order(id: $id) {
  name note customAttributes { key value }
  lineItems(first: 100) { nodes { title variantTitle sku currentQuantity product { handle } } }
} }`;

function b64url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function Extension() {
  const id = shopify.data.selected?.[0]?.id;
  const [state, setState] = useState({loading: true, error: null, gift: null});
  const [to, setTo] = useState('');
  const [from, setFrom] = useState('');
  const [msg, setMsg] = useState('');
  const [size, setSize] = useState('4x6');

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query: QUERY, variables: {id}})});
        const json = await res.json();
        if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
        const gift = giftFromOrder(json.data.order);
        setTo(gift.to); setFrom(gift.from); setMsg(gift.message);
        setState({loading: false, error: null, gift});
      } catch (e) {
        setState({loading: false, error: String(e.message || e), gift: null});
      }
    })();
  }, []);

  const g = state.gift;
  const has = Boolean(to || from || msg);
  const src = g && has ? PAGE_URL + '?p=' + b64url(JSON.stringify(cardPayload({to, from, message: msg, order: g.order, wrap: g.wrap, size}))) : null;

  return (
    <s-admin-print-action src={src}>
      <s-stack direction="block" gap="base">
        {state.loading && <s-text>Loading the gift note…</s-text>}
        {state.error && <s-banner tone="critical" heading="Couldn't load the order">{state.error}</s-banner>}
        {g && (
          <s-stack direction="block" gap="base">
            {g.wrap
              ? <s-text type="strong">Gift wrap: {g.wrap}</s-text>
              : <s-text color="subdued">No gift wrap on this order.</s-text>}
            {!g.found && <s-banner tone="info">The shopper didn't write a gift note. Type one below to print a card anyway.</s-banner>}
            <s-text-field label="To" value={to} onInput={(e) => setTo(e.currentTarget.value)}></s-text-field>
            <s-text-area label="Gift note" rows={4} value={msg} onInput={(e) => setMsg(e.currentTarget.value)}></s-text-area>
            <s-text-field label="From" value={from} onInput={(e) => setFrom(e.currentTarget.value)}></s-text-field>
            <s-select label="Paper" value={size} onChange={(e) => setSize(e.currentTarget.value)}>
              <s-option value="4x6">4" × 6" card (card stock in the tray)</s-option>
              <s-option value="letter">Letter paper (cut out the 4" × 6" card)</s-option>
            </s-select>
            <s-text color="subdued">Edits here only change this printout. Print at 100% (actual size), margins None, Background graphics on.</s-text>
          </s-stack>
        )}
      </s-stack>
    </s-admin-print-action>
  );
}
