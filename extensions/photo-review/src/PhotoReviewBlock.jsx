import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {admin, approve, reject, parseReview, replaced, roleOf, REVIEW_QUERY, SLOT_LABEL} from './photoReview.js';

export default async () => {
  render(<Block />, document.body);
};

// Product page card: the three new standard photos waiting for review, next to what they replace.
function Block() {
  const productId = shopify.data.selected?.[0]?.id;
  const [product, setProduct] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | working | done
  const [msg, setMsg] = useState('');

  async function load() {
    const d = await admin(REVIEW_QUERY, {id: productId});
    setProduct(d.product);
    setState('ready');
  }
  useEffect(() => { load().catch((e) => { setMsg(String(e.message || e)); setState('ready'); }); }, []);

  const review = parseReview(product);
  async function act(fn, after) {
    setState('working'); setMsg('');
    try { await fn(productId); setMsg(after); setState('done'); } catch (e) { setMsg(String(e.message || e)); setState('ready'); }
  }

  if (state === 'loading') return <s-admin-block heading="Photo review"><s-spinner accessibilityLabel="Loading"></s-spinner></s-admin-block>;
  if (!review?.slots) {
    return (
      <s-admin-block heading="Photo review" collapsedSummary={state === 'done' ? msg : 'Nothing waiting'}>
        <s-text color="subdued">{msg || 'No new photos waiting for review.'}</s-text>
      </s-admin-block>
    );
  }
  const old = replaced(product, review);
  const slots = ['bottle', 'front', 'back', 'panel', 'map'];
  return (
    <s-admin-block heading="Photo review" collapsedSummary={`${Object.keys(review.slots).length} new photos waiting`}>
      <s-stack direction="block" gap="base">
        {msg && <s-banner tone={state === 'done' ? 'success' : 'critical'}>{msg}</s-banner>}
        {review.flags?.length > 0 && <s-banner tone="warning" heading="Check">{review.flags.map((f) => <s-paragraph key={f}>{f}</s-paragraph>)}</s-banner>}
        <s-text type="strong">New (standard 2000×2000)</s-text>
        <s-grid gridTemplateColumns="repeat(5, 1fr)" gap="small">
          {slots.map((k) => (
            <s-stack key={k} direction="block" gap="small-200">
              {review.slots[k] ? <s-image src={review.slots[k].url} alt={SLOT_LABEL[k]} aspectRatio="1" objectFit="contain" borderRadius="base"></s-image> : <s-box padding="base" border="base" borderRadius="base"><s-text color="subdued">none</s-text></s-box>}
              <s-text color="subdued">{SLOT_LABEL[k]}{review.slots[k] ? (review.slots[k].kept ? ': kept, re-squared' : ': NEW') : ''}{review.slots[k]?.kind === 'panel' ? ' (from the maker\'s page)' : ''}</s-text>
            </s-stack>
          ))}
        </s-grid>
        {(review.slots.panel || review.slots.back?.kind === 'panel') && (
          <s-text color="subdued">Nutrition panel values checked word for word against {(review.slots.panel || review.slots.back).source}: "{((review.slots.panel || review.slots.back).quote || '').slice(0, 200)}"</s-text>
        )}
        <s-text type="strong">Current (backed up and removed on approve)</s-text>
        <s-grid gridTemplateColumns="repeat(5, 1fr)" gap="small">
          {slots.map((k) => {
            const m = old.find((x) => roleOf(x.alt) === k);
            return (
              <s-stack key={k} direction="block" gap="small-200">
                {m?.image?.url ? <s-image src={m.image.url} alt="" aspectRatio="1" objectFit="contain" borderRadius="base"></s-image> : <s-box padding="base" border="base" borderRadius="base"><s-text color="subdued">none</s-text></s-box>}
              </s-stack>
            );
          })}
        </s-grid>
        <s-button-group>
          <s-button variant="primary" loading={state === 'working'} disabled={state === 'done'} onClick={() => act(approve, 'Approved: the new photos are on the product. Refresh to see them.')}>Approve photos</s-button>
          <s-button tone="critical" disabled={state === 'working' || state === 'done'} onClick={() => act(reject, 'Rejected: nothing changed on the product.')}>Reject</s-button>
        </s-button-group>
      </s-stack>
    </s-admin-block>
  );
}
