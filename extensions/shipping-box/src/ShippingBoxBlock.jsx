import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {planBoxes, toPounds} from './packing.js';

export default async () => {
  render(<Block />, document.body);
};

const QUERY = `query O($id: ID!) { order(id: $id) {
  totalShippingPriceSet { shopMoney { amount currencyCode } }
  shippingLines(first: 3) { nodes { title code } }
  lineItems(first: 100) { nodes { id title currentQuantity requiresShipping
    variant { inventoryItem { measurement { weight { value unit } } } } } }
  fulfillments(first: 20) { shippingLabel { id } }
  fulfillmentOrders(first: 20) { nodes { id status
    lineItems(first: 100) { nodes { id remainingQuantity lineItem { title requiresShipping
      variant { inventoryItem { measurement { weight { value unit } } } } } } } } }
} }`;

const SPLIT = `mutation S($id: ID!, $items: [FulfillmentOrderLineItemInput!]!) {
  fulfillmentOrderSplit(fulfillmentOrderSplits: [{fulfillmentOrderId: $id, fulfillmentOrderLineItems: $items}]) {
    userErrors { message } } }`;

async function admin(query, variables) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}

// The saved packages in Settings > Shipping and delivery > Packages (Dec 15 2026).
const PACKAGES = ['Shipper – 1 bottle', 'Shipper – 2 bottle', 'Shipper – 3 bottle', 'Shipper – 4 bottle', 'Shipper – 6 bottle',
  'Shipper – 12 bottle', 'Small items box – up to 6 (under 375 mL)', 'Small items box – up to 24 (under 375 mL)'];

const PKG_FOR = {'1-bottle shipper': PACKAGES[0], '2-bottle shipper': PACKAGES[1], '3-bottle shipper': PACKAGES[2],
  '6-bottle shipper': PACKAGES[4], '12-bottle shipper': PACKAGES[5], 'Small items box (6)': PACKAGES[6], 'Small items box (24)': PACKAGES[7]};

const money = (m) => (m ? `$${Number(m.amount).toFixed(2)}` : '');

function itemsOf(fo) {
  return fo.lineItems.nodes.filter((n) => n.lineItem?.requiresShipping && n.remainingQuantity > 0).map((n) => ({
    key: n.id, title: n.lineItem.title, quantity: n.remainingQuantity,
    weightLb: toPounds(n.lineItem.variant?.inventoryItem?.measurement?.weight),
  }));
}

// Order page card: which box(es) to pack in (RyanG's shipping rules, see packing.js), a button that
// splits the order into one shipment per box so each gets its own label, and shipping charged vs labels.
function Block() {
  const orderId = shopify.data.selected?.[0]?.id;
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [step, setStep] = useState('plan'); // plan | edit | splitting | done
  const [draft, setDraft] = useState(null); // [{type, qty: {key: n}}] while editing
  const load = () => admin(QUERY, {id: orderId}).then((d) => setData(d.order)).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);

  if (err) return <s-admin-block heading="Shipping box"><s-text color="subdued">{err}</s-text></s-admin-block>;
  if (!data) return <s-admin-block heading="Shipping box"><s-spinner accessibilityLabel="Loading"></s-spinner></s-admin-block>;

  const open = data.fulfillmentOrders.nodes.filter((fo) => ['OPEN', 'IN_PROGRESS'].includes(fo.status) && itemsOf(fo).length);
  const plans = open.map((fo) => ({fo, plan: planBoxes(itemsOf(fo))}));
  const boxes = plans.flatMap((p) => p.plan.boxes);
  const missing = plans.flatMap((p) => p.plan.missing);
  const totalLb = plans.reduce((s, p) => s + p.plan.totalLb, 0);
  const labels = data.fulfillments.filter((f) => f.shippingLabel).length;
  const charged = data.totalShippingPriceSet?.shopMoney;
  const method = data.shippingLines.nodes.map((n) => n.title).join(', ');
  // Boxes charged at checkout (rate app code "br_ground_2box_v2026-12-15") vs how the order packs now.
  const code = data.shippingLines.nodes.map((n) => n.code || '').find((c) => /^br_ground_\d+box/.test(c)) || '';
  const paidBoxes = code ? Number(code.match(/^br_ground_(\d+)box/)[1]) : 0;
  const priceTable = (code.match(/_v([\d-]+)$/) || [])[1] || '';
  const nowBoxes = planBoxes(data.lineItems.nodes.filter((n) => n.requiresShipping && n.currentQuantity > 0).map((n) => ({
    key: n.id, title: n.title, quantity: n.currentQuantity, weightLb: toPounds(n.variant?.inventoryItem?.measurement?.weight),
  }))).boxes.length;
  const splittable = plans.length === 1 && (plans[0].plan.boxes.length > 1 || itemsOf(plans[0].fo).length > 1) ? plans[0] : null;

  const foItems = splittable ? itemsOf(splittable.fo) : [];
  function startEdit() {
    setDraft(splittable.plan.boxes.map((b) => ({
      type: PKG_FOR[b.name] || PACKAGES[0], qty: Object.fromEntries(foItems.map((it) => [it.key, b.items.filter((r) => r.key === it.key).reduce((n, r) => n + r.quantity, 0)])),
    })));
    setStep('edit');
  }
  const setQty = (bi, key, v) => setDraft(draft.map((b, i) => (i === bi ? {...b, qty: {...b.qty, [key]: Math.max(0, parseInt(v, 10) || 0)}} : b)));
  const setType = (bi, v) => setDraft(draft.map((b, i) => (i === bi ? {...b, type: v} : b)));
  const addBox = () => setDraft([...draft, {type: PACKAGES[0], qty: Object.fromEntries(foItems.map((it) => [it.key, 0]))}]);
  const removeBox = (bi) => setDraft(draft.filter((_, i) => i !== bi));
  const off = draft ? foItems.filter((it) => draft.reduce((n, b) => n + (b.qty[it.key] || 0), 0) !== it.quantity) : [];
  const filled = draft ? draft.filter((b) => Object.values(b.qty).some((n) => n > 0)) : [];

  async function split() {
    setStep('splitting');
    try {
      const {fo} = splittable;
      for (const box of filled.slice(1)) {
        const items = Object.entries(box.qty).filter(([, n]) => n > 0).map(([id, quantity]) => ({id, quantity}));
        const d = await admin(SPLIT, {id: fo.id, items});
        const ue = d.fulfillmentOrderSplit.userErrors;
        if (ue.length) throw new Error(ue.map((e) => e.message).join('; '));
      }
      setStep('done');
      await load();
    } catch (e) { setErr(String(e.message || e)); }
  }

  const summary = boxes.length ? `${boxes.length > 1 ? `${boxes.length} boxes: ` : ''}${boxes.map((b) => b.name).join(' + ')}` : 'Nothing left to ship';
  return (
    <s-admin-block heading="Shipping box" collapsedSummary={summary}>
      <s-stack direction="block" gap="small">
        {!boxes.length && <s-text color="subdued">Nothing on this order is waiting to ship.</s-text>}
        {boxes.map((b, i) => (
          <s-stack key={i} direction="block" gap="none">
            <s-text type="strong">{boxes.length > 1 ? `Box ${i + 1}: ` : ''}{b.name} ({b.size} in)</s-text>
            <s-text color="subdued">{b.items.map((r) => `${r.quantity} × ${r.title}`).join(', ')}</s-text>
          </s-stack>
        ))}
        {boxes.length > 0 && <s-text>Estimated weight with box{boxes.length > 1 ? 'es' : ''}: about {totalLb} lb</s-text>}
        {missing.length > 0 && <s-banner tone="warning">No weight set for: {missing.join(', ')}</s-banner>}

        {plans.length > 1 && (
          <s-text color="subdued">This order is split into {plans.length} shipments. Click Create shipping label on each one and pick the box shown above.</s-text>
        )}
        {splittable && step === 'plan' && (
          <s-button onClick={startEdit}>Split into boxes…</s-button>
        )}
        {splittable && step === 'edit' && draft && (
          <s-stack direction="block" gap="base">
            <s-text color="subdued">Check the boxes below. Change how many of each item go in each box, change a box type, or add a box. Nothing is shipped or charged.</s-text>
            {draft.map((b, bi) => (
              <s-box key={bi} padding="small" border="base" borderRadius="base">
                <s-stack direction="block" gap="small">
                  <s-stack direction="inline" gap="small" alignItems="end">
                    <s-select label={`Box ${bi + 1}`} value={b.type} onChange={(e) => setType(bi, e.currentTarget.value)}>
                      {PACKAGES.map((p) => <s-option key={p} value={p}>{p}</s-option>)}
                    </s-select>
                    {draft.length > 1 && <s-button variant="tertiary" tone="critical" onClick={() => removeBox(bi)}>Remove box</s-button>}
                  </s-stack>
                  {foItems.map((it) => (
                    <s-number-field key={it.key} label={`${it.title} (of ${it.quantity})`} value={String(b.qty[it.key] || 0)} min={0} max={it.quantity} step={1}
                      onInput={(e) => setQty(bi, it.key, e.currentTarget.value)}></s-number-field>
                  ))}
                </s-stack>
              </s-box>
            ))}
            <s-button onClick={addBox}>Add box</s-button>
            {off.length > 0 && (
              <s-banner tone="warning">Box totals don't match the order for: {off.map((it) => `${it.title} (${draft.reduce((n, b) => n + (b.qty[it.key] || 0), 0)} of ${it.quantity})`).join(', ')}</s-banner>
            )}
            <s-stack direction="inline" gap="small">
              <s-button variant="primary" disabled={off.length > 0 || filled.length < 2} onClick={split}>Split into {filled.length} shipments</s-button>
              <s-button onClick={() => setStep('plan')}>Cancel</s-button>
            </s-stack>
            {filled.length < 2 && off.length === 0 && <s-text color="subdued">Everything is in one box, so there's nothing to split. Just create one label.</s-text>}
          </s-stack>
        )}
        {step === 'splitting' && <s-spinner accessibilityLabel="Splitting"></s-spinner>}
        {step === 'done' && (
          <s-banner tone="success">
            Split done. Refresh the page to see one shipment per box, then create a label for each and pick its box:{' '}
            {filled.map((b, i) => `Box ${i + 1}: ${b.type}`).join('; ')}.
          </s-banner>
        )}
        {!splittable && plans.length === 1 && boxes.length === 1 && (
          <s-text color="subdued">One box: pick this package when you buy the label.</s-text>
        )}

        <s-divider></s-divider>
        <s-text>Customer paid {money(charged) || '$0.00'} for shipping{method ? ` (${method})` : ''}{paidBoxes ? `: ${paidBoxes} box${paidBoxes === 1 ? '' : 'es'} at checkout${priceTable ? ` (price table ${priceTable})` : ''}` : ', priced as one box'}.</s-text>
        {paidBoxes > 0 && nowBoxes !== paidBoxes && (
          <s-banner tone="warning">Order changed, repack: checkout charged for {paidBoxes} box{paidBoxes === 1 ? '' : 'es'}, but the order now packs into {nowBoxes}. Pack by the boxes above and check the shipping charge.</s-banner>
        )}
        <s-text color="subdued">
          {labels ? `${labels} label${labels === 1 ? '' : 's'} bought so far. ` : ''}Each label's cost shows on its label page and in Orders &gt; Shipping labels (Shopify doesn't share label costs with apps).
        </s-text>
      </s-stack>
    </s-admin-block>
  );
}
