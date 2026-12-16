import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {planBoxes, toPounds} from './packing.js';

export default async () => {
  render(<Block />, document.body);
};

// Order page card, kept simple (RyanG, Dec 16 2026): a packing list per box and one button that
// splits the order into one shipment per box and buys a UPS Ground label for each (Shopify Shipping),
// then shows the labels to print. Box changes are tucked behind "Change boxes".

const QUERY = `query O($id: ID!) { order(id: $id) {
  totalShippingPriceSet { shopMoney { amount currencyCode } }
  shippingLines(first: 3) { nodes { title code } }
  lineItems(first: 100) { nodes { id title currentQuantity requiresShipping
    variant { inventoryItem { measurement { weight { value unit } } } } } }
  fulfillments(first: 20) { shippingLabel { id shippingDocuments { url documentType } } }
  fulfillmentOrders(first: 20) { nodes { id status
    lineItems(first: 100) { nodes { id remainingQuantity lineItem { id title requiresShipping
      variant { inventoryItem { measurement { weight { value unit } } } } } } } } }
} }`;

const SPLIT = `mutation S($id: ID!, $items: [FulfillmentOrderLineItemInput!]!) {
  fulfillmentOrderSplit(fulfillmentOrderSplits: [{fulfillmentOrderId: $id, fulfillmentOrderLineItems: $items}]) {
    userErrors { message } } }`;

const BUY = `mutation B($input: ShippingLabelPurchaseInput!) {
  shippingLabelPurchase(shippingLabelPurchase: $input) {
    shippingLabelPurchaseResult { id } userErrors { message } } }`;

const RESULT = `query R($id: ID!) { node(id: $id) { ... on ShippingLabelPurchaseResult {
  status done errors { message } shippingLabels { id shippingDocuments { url documentType } } } } }`;

async function admin(query, variables) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The saved packages in Settings > Shipping and delivery > Packages (Dec 15 2026): inches and empty weight.
const PACKAGES = {
  'Shipper – 1 bottle': {dims: [15, 7, 5], tare: 1.5},
  'Shipper – 2 bottle': {dims: [15, 11, 5], tare: 1},
  'Shipper – 3 bottle': {dims: [20, 12, 6], tare: 1.5},
  'Shipper – 4 bottle': {dims: [15, 11, 8], tare: 0},
  'Shipper – 6 bottle': {dims: [20, 12, 9], tare: 0},
  'Shipper – 12 bottle': {dims: [20, 14, 12], tare: 0},
  'Small items box – up to 6': {dims: [14, 11, 11], tare: 2},
  'Small items box – up to 24': {dims: [22, 18, 11], tare: 3},
};
const PKG_FOR = {'1-bottle shipper': 'Shipper – 1 bottle', '2-bottle shipper': 'Shipper – 2 bottle', '3-bottle shipper': 'Shipper – 3 bottle',
  '6-bottle shipper': 'Shipper – 6 bottle', '12-bottle shipper': 'Shipper – 12 bottle',
  'Small items box (6)': 'Small items box – up to 6', 'Small items box (24)': 'Small items box – up to 24'};
const UPS_GROUND = {carrierCode: 'ups_shipping', serviceCode: '03'};

const money = (m) => (m ? `$${Number(m.amount).toFixed(2)}` : '');

function itemsOf(fo) {
  return fo.lineItems.nodes.filter((n) => n.lineItem?.requiresShipping && n.remainingQuantity > 0).map((n) => ({
    key: n.id, li: n.lineItem.id, title: n.lineItem.title, quantity: n.remainingQuantity,
    weightLb: toPounds(n.lineItem.variant?.inventoryItem?.measurement?.weight),
  }));
}
// What's in a shipment, by order line item, so boxes can be matched to shipments after splitting.
const sigOf = (pairs) => pairs.filter(([, q]) => q > 0).map(([li, q]) => `${li}:${q}`).sort().join('|');

function Block() {
  const orderId = shopify.data.selected?.[0]?.id;
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [step, setStep] = useState('plan'); // plan | edit | confirm | working | done
  const [draft, setDraft] = useState(null); // [{type, qty: {foLineItemId: n}}] when boxes were changed
  const [progress, setProgress] = useState('');
  const [printed, setPrinted] = useState([]); // [{box, url}]
  const load = () => admin(QUERY, {id: orderId}).then((d) => setData(d.order)).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);

  if (!data && !err) return <s-admin-block heading="Shipping box"><s-spinner accessibilityLabel="Loading"></s-spinner></s-admin-block>;
  if (!data) return <s-admin-block heading="Shipping box"><s-text color="subdued">{err}</s-text></s-admin-block>;

  const open = data.fulfillmentOrders.nodes.filter((fo) => ['OPEN', 'IN_PROGRESS'].includes(fo.status) && itemsOf(fo).length);
  // Each open shipment packs on its own; a single shipment may hold several boxes until it's split.
  const plan = open.flatMap((fo) => {
    const items = itemsOf(fo);
    const byKey = Object.fromEntries(items.map((it) => [it.key, it]));
    return planBoxes(items).boxes.map((b) => ({
      fo, type: PKG_FOR[b.name] || 'Shipper – 1 bottle',
      qty: Object.fromEntries(items.map((it) => [it.key, b.items.filter((r) => r.key === it.key).reduce((n, r) => n + r.quantity, 0)])),
      byKey,
    }));
  });
  const single = open.length === 1 ? open[0] : null;
  const foItems = single ? itemsOf(single) : [];
  const boxes = draft ? draft.map((b) => ({...b, fo: single, byKey: Object.fromEntries(foItems.map((it) => [it.key, it]))})) : plan;
  const filled = boxes.filter((b) => Object.values(b.qty).some((n) => n > 0));
  const lbOf = (b) => Math.round((Object.entries(b.qty).reduce((s, [k, n]) => s + (b.byKey[k]?.weightLb || 0) * n, 0) + PACKAGES[b.type].tare) * 4) / 4;
  const missing = [...new Set(open.flatMap((fo) => itemsOf(fo).filter((it) => !it.weightLb).map((it) => it.title)))];
  const off = draft ? foItems.filter((it) => draft.reduce((n, b) => n + (b.qty[it.key] || 0), 0) !== it.quantity) : [];

  // Checkout charge vs the order now (rate app code "br_ground_2box_v2026-12-15").
  const charged = data.totalShippingPriceSet?.shopMoney;
  const method = data.shippingLines.nodes.map((n) => n.title).join(', ');
  const code = data.shippingLines.nodes.map((n) => n.code || '').find((c) => /^br_ground_\d+box/.test(c)) || '';
  const paidBoxes = code ? Number(code.match(/^br_ground_(\d+)box/)[1]) : 0;
  const nowBoxes = planBoxes(data.lineItems.nodes.filter((n) => n.requiresShipping && n.currentQuantity > 0).map((n) => ({
    key: n.id, title: n.title, quantity: n.currentQuantity, weightLb: toPounds(n.variant?.inventoryItem?.measurement?.weight),
  }))).boxes.length;
  const labelDocs = data.fulfillments.filter((f) => f.shippingLabel).map((f) => (f.shippingLabel.shippingDocuments || []).find((d) => d.url)?.url).filter(Boolean);

  function startEdit() {
    setDraft(plan.filter((b) => b.fo === single).map((b) => ({type: b.type, qty: b.qty})));
    setStep('edit');
  }
  const setQty = (bi, key, v) => setDraft(draft.map((b, i) => (i === bi ? {...b, qty: {...b.qty, [key]: Math.max(0, parseInt(v, 10) || 0)}} : b)));
  const setType = (bi, v) => setDraft(draft.map((b, i) => (i === bi ? {...b, type: v} : b)));
  const addBox = () => setDraft([...draft, {type: 'Shipper – 1 bottle', qty: Object.fromEntries(foItems.map((it) => [it.key, 0]))}]);
  const removeBox = (bi) => setDraft(draft.filter((_, i) => i !== bi));

  async function shipAll() {
    setStep('working');
    try {
      // 1. One shipment per box: split every extra box off its shipment.
      const want = filled.map((b) => ({type: b.type, lb: lbOf(b), sig: sigOf(Object.entries(b.qty).map(([k, n]) => [b.byKey[k].li, n]))}));
      const byFo = new Map();
      for (const b of filled) byFo.set(b.fo.id, [...(byFo.get(b.fo.id) || []), b]);
      for (const [foId, list] of byFo) {
        for (const box of list.slice(1)) {
          setProgress('Splitting the order into one shipment per box…');
          const items = Object.entries(box.qty).filter(([, n]) => n > 0).map(([id, quantity]) => ({id, quantity}));
          const ue = (await admin(SPLIT, {id: foId, items})).fulfillmentOrderSplit.userErrors;
          if (ue.length) throw new Error(ue.map((e) => e.message).join('; '));
        }
      }
      // 2. Match each shipment to its box by what's in it.
      const fresh = (await admin(QUERY, {id: orderId})).order;
      const shipments = fresh.fulfillmentOrders.nodes.filter((fo) => ['OPEN', 'IN_PROGRESS'].includes(fo.status) && itemsOf(fo).length);
      const pool = [...shipments]; // boxes with the same contents (e.g. 12 + 12 wines) each take their own shipment
      const todo = want.map((w) => {
        const i = pool.findIndex((fo) => sigOf(itemsOf(fo).map((it) => [it.li, it.quantity])) === w.sig);
        return {...w, fo: i < 0 ? null : pool.splice(i, 1)[0]};
      });
      if (todo.some((t) => !t.fo)) throw new Error('Could not match the boxes to the shipments. Refresh the page and try again.');
      // 3. Buy a UPS Ground label per box, with that box's size and weight.
      const done = [];
      for (const [i, t] of todo.entries()) {
        setProgress(`Buying label ${i + 1} of ${todo.length}…`);
        const [length, width, height] = PACKAGES[t.type].dims;
        const r = (await admin(BUY, {input: {
          fulfillmentOrderId: t.fo.id, shippingDatetime: new Date().toISOString(), notifyCustomer: true,
          packageInfo: {customPackage: {type: 'BOX', dimensions: {length, width, height, unit: 'INCHES'}, weight: {value: PACKAGES[t.type].tare || 0.1, unit: 'POUNDS'}}},
          totalWeight: {value: t.lb, unit: 'POUNDS'}, preferredRateSelection: UPS_GROUND,
        }})).shippingLabelPurchase;
        if (r.userErrors.length) throw new Error(`Box ${i + 1}: ${r.userErrors.map((e) => e.message).join('; ')}`);
        let res = null;
        for (let n = 0; n < 40; n++) {
          await sleep(1500);
          res = (await admin(RESULT, {id: r.shippingLabelPurchaseResult.id})).node;
          if (res?.done) break;
        }
        if (!res?.done) throw new Error(`Box ${i + 1}: the label is still being bought. Refresh the page in a minute.`);
        if (res.status !== 'PURCHASED') throw new Error(`Box ${i + 1}: ${res.errors.map((e) => e.message).join('; ') || 'label purchase failed'}`);
        const url = res.shippingLabels.flatMap((l) => l.shippingDocuments || []).find((d) => d.url)?.url;
        done.push({box: `Box ${i + 1}: ${t.type}`, url});
        setPrinted([...done]);
      }
      setStep('done');
      setDraft(null);
      await load();
    } catch (e) {
      setErr(String(e.message || e));
      setStep('plan');
      await load();
    }
  }

  const n = filled.length;
  const summary = n ? `${n} box${n === 1 ? '' : 'es'}: ${filled.map((b) => b.type).join(' + ')}` : 'Nothing left to ship';
  return (
    <s-admin-block heading="Shipping box" collapsedSummary={summary}>
      <s-stack direction="block" gap="small">
        {err && <s-banner tone="critical">{err}</s-banner>}

        {step === 'done' && (
          <s-banner tone="success">
            <s-stack direction="block" gap="small">
              <s-text>Labels bought. Print them and stick each on its box:</s-text>
              {printed.map((p, i) => (p.url ? <s-link key={i} href={p.url} target="_blank">Print {p.box}</s-link> : <s-text key={i}>{p.box}: print it from Orders &gt; Shipping labels</s-text>))}
            </s-stack>
          </s-banner>
        )}

        {!n && step !== 'done' && <s-text color="subdued">Nothing on this order is waiting to ship.</s-text>}
        {labelDocs.length > 0 && step !== 'done' && (
          <s-stack direction="inline" gap="small">
            {labelDocs.map((u, i) => <s-link key={i} href={u} target="_blank">Print label {i + 1}</s-link>)}
          </s-stack>
        )}

        {step !== 'edit' && filled.map((b, i) => (
          <s-stack key={i} direction="block" gap="none">
            <s-text type="strong">Box {i + 1}: {b.type}</s-text>
            <s-text color="subdued">{Object.entries(b.qty).filter(([, q]) => q > 0).map(([k, q]) => `${q} × ${b.byKey[k].title}`).join(', ')}</s-text>
          </s-stack>
        ))}
        {missing.length > 0 && <s-banner tone="warning">No weight set for: {missing.join(', ')}. Its label weight will be too low.</s-banner>}
        {paidBoxes > 0 && nowBoxes !== paidBoxes && (
          <s-banner tone="warning">The customer paid for {paidBoxes} box{paidBoxes === 1 ? '' : 'es'} at checkout, but the order now packs into {nowBoxes}. It was probably edited.</s-banner>
        )}

        {step === 'plan' && n > 0 && (
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-button variant="primary" disabled={off.length > 0} onClick={() => setStep('confirm')}>Buy {n} UPS label{n === 1 ? '' : 's'}</s-button>
            {single && <s-button variant="tertiary" onClick={startEdit}>Change boxes</s-button>}
          </s-stack>
        )}
        {step === 'confirm' && (
          <s-banner tone="info">
            <s-stack direction="block" gap="small">
              <s-text>Buy {n} UPS Ground label{n === 1 ? '' : 's'} with Shopify Shipping, one per box above? The cost goes on your Shopify bill and the customer gets tracking by email.</s-text>
              <s-stack direction="inline" gap="small">
                <s-button variant="primary" onClick={shipAll}>Buy {n} label{n === 1 ? '' : 's'}</s-button>
                <s-button onClick={() => setStep('plan')}>Cancel</s-button>
              </s-stack>
            </s-stack>
          </s-banner>
        )}
        {step === 'working' && (
          <s-stack direction="inline" gap="small"><s-spinner accessibilityLabel="Working"></s-spinner><s-text>{progress}</s-text></s-stack>
        )}

        {step === 'edit' && draft && (
          <s-stack direction="block" gap="base">
            {draft.map((b, bi) => (
              <s-box key={bi} padding="small" border="base" borderRadius="base">
                <s-stack direction="block" gap="small">
                  <s-stack direction="inline" gap="small" alignItems="end">
                    <s-select label={`Box ${bi + 1}`} value={b.type} onChange={(e) => setType(bi, e.currentTarget.value)}>
                      {Object.keys(PACKAGES).map((p) => <s-option key={p} value={p}>{p}</s-option>)}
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
              <s-banner tone="warning">Box totals don't match the order for: {off.map((it) => `${it.title} (${draft.reduce((m, b) => m + (b.qty[it.key] || 0), 0)} of ${it.quantity})`).join(', ')}</s-banner>
            )}
            <s-stack direction="inline" gap="small">
              <s-button variant="primary" disabled={off.length > 0} onClick={() => setStep('plan')}>Done</s-button>
              <s-button onClick={() => { setDraft(null); setStep('plan'); }}>Back to suggested boxes</s-button>
            </s-stack>
          </s-stack>
        )}

        <s-divider></s-divider>
        <s-text color="subdued">Customer paid {money(charged) || '$0.00'} for shipping{method ? ` (${method})` : ''}. Label costs are in Orders &gt; Shipping labels.</s-text>
      </s-stack>
    </s-admin-block>
  );
}
