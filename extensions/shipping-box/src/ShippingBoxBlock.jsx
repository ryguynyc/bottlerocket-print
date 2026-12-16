import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {planBoxes, toPounds} from './packing.js';
import {PACKAGES, SERVICES, paidPlan, orderKind, PROBE_VARIANT, billedLb, probeQty, SERVICE_TITLE, BUFFER, itemsOf, isOpen, planShipments, lbOf, splitsFor, wantOf, matchShipments, labelInput} from './shipPlan.js';

export default async () => {
  render(<Block />, document.body);
};

// Order page card, kept simple (RyanG, Dec 16 2026): a packing list per box and one button that
// splits the order into one shipment per box and buys a UPS Ground label for each (Shopify Shipping),
// then shows the labels to print. Box changes are tucked behind "Change boxes".

const QUERY = `query O($id: ID!) { shop { metafield(namespace: "$app", key: "price_check") { jsonValue } }
  order(id: $id) {
  shippingAddress { address1 address2 city provinceCode zip countryCodeV2 }
  labelCost: metafield(namespace: "$app", key: "label_cost") { jsonValue }
  totalShippingPriceSet { shopMoney { amount currencyCode } }
  shippingLines(first: 3) { nodes { title code } }
  lineItems(first: 100) { nodes { id title currentQuantity requiresShipping
    variant { inventoryItem { measurement { weight { value unit } } } } } }
  fulfillments(first: 20) { shippingLabel { id shippingDocuments { url documentType } } }
  fulfillmentOrders(first: 20) { nodes { id status deliveryMethod { methodType }
    lineItems(first: 100) { nodes { id remainingQuantity lineItem { id title requiresShipping
      variant { inventoryItem { measurement { weight { value unit } } } } } } } } }
} }`;

const SPLIT = `mutation S($id: ID!, $items: [FulfillmentOrderLineItemInput!]!) {
  fulfillmentOrderSplit(fulfillmentOrderSplits: [{fulfillmentOrderId: $id, fulfillmentOrderLineItems: $items}]) {
    userErrors { message } } }`;

const BUY = `mutation B($input: ShippingLabelPurchaseInput!) {
  shippingLabelPurchase(shippingLabelPurchase: $input) {
    shippingLabelPurchaseResult { id } userErrors { message } } }`;

const CALC = `mutation C($input: DraftOrderInput!) { draftOrderCalculate(input: $input) {
  calculatedDraftOrder { availableShippingRates { title price { amount } } } userErrors { message } } }`;

const SAVE = `mutation M($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`;

// Pickup and Manhattan delivery orders: no boxes, no labels, just what to do.
function LocalCard({data, kind}) {
  const left = data.fulfillmentOrders.nodes.some((fo) => ['OPEN', 'IN_PROGRESS', 'SCHEDULED', 'ON_HOLD'].includes(fo.status));
  const a = data.shippingAddress;
  const where = a ? [a.address1, a.address2, a.zip].filter(Boolean).join(', ') : '';
  if (kind.kind === 'pickup') {
    return (
      <s-admin-block heading="Store pickup" collapsedSummary={left ? 'Store pickup' : 'Picked up'}>
        <s-stack direction="block" gap="small">
          <s-badge tone="info">Store pickup · no shipping box or label needed</s-badge>
          <s-text>{left
            ? 'Get the items together, then use Shopify\'s "Mark as ready for pickup" button above. The customer gets an email that the order is ready. When they collect it, mark it as picked up.'
            : 'This pickup order is done.'}</s-text>
        </s-stack>
      </s-admin-block>
    );
  }
  return (
    <s-admin-block heading="Manhattan delivery" collapsedSummary={left ? 'Same-day delivery in Manhattan' : 'Delivered'}>
      <s-stack direction="block" gap="small">
        <s-badge tone="info">{`Same-day delivery in Manhattan${kind.zone ? ` · ${kind.zone}` : ''}`}</s-badge>
        {where && <s-text type="strong">{where}</s-text>}
        {left ? (
          <>
            <s-text>We deliver this one ourselves. No shipping box or UPS label is needed.</s-text>
            <s-banner tone="warning">Don't use Shopify's "Create shipping label" button on this order. Shopify shows it on every delivery, but it would buy a UPS label we don't need. When the order is delivered, use "Mark as fulfilled".</s-banner>
          </>
        ) : <s-text>This delivery is done.</s-text>}
        <s-text color="subdued">Customer paid {money(data.totalShippingPriceSet?.shopMoney) || '$0.00'} for delivery.</s-text>
      </s-stack>
    </s-admin-block>
  );
}

// Shopify's UPS quote for one box to this order's address (null if UPS gives none).
async function quoteBox(addr, type, lb, service) {
  const a = addr || {};
  const input = {lineItems: [{variantId: PROBE_VARIANT, quantity: probeQty(billedLb(type, lb))}],
    shippingAddress: {address1: a.address1, address2: a.address2, city: a.city, provinceCode: a.provinceCode, zip: a.zip, countryCode: a.countryCodeV2 || 'US'}};
  const rates = (await admin(CALC, {input})).draftOrderCalculate?.calculatedDraftOrder?.availableShippingRates || [];
  const r = rates.find((x) => !/\bbox/i.test(x.title) && SERVICE_TITLE[service].test(x.title));
  return r ? Number(r.price.amount) : null;
}

const RESULT = `query R($id: ID!) { node(id: $id) { ... on ShippingLabelPurchaseResult {
  status done errors { message } shippingLabels { id shippingDocuments { url documentType } } } } }`;

async function admin(query, variables) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// "Rates checked today 6:00 AM: all 77 UPS prices OK" from the daily price check's shop metafield.
function rateStatus(rc, now = new Date()) {
  if (!rc?.checkedAt) return {tone: 'warning', text: 'Shipping rates have not been checked yet.'};
  const at = new Date(rc.checkedAt);
  const tz = {timeZone: 'America/New_York'};
  const day = (d) => d.toLocaleDateString('en-US', tz);
  const when = day(at) === day(now) ? 'today' : `on ${at.toLocaleDateString('en-US', {...tz, month: 'short', day: 'numeric'})}`;
  const time = at.toLocaleTimeString('en-US', {...tz, hour: 'numeric', minute: '2-digit'});
  const stale = now - at > 36 * 3600e3;
  const changes = (rc.raised || 0) + (rc.lowered || 0);
  if (rc.quotes < rc.expected) return {tone: 'warning', text: `Rates checked ${when} ${time}, but UPS answered only ${rc.quotes} of ${rc.expected} price checks.`};
  return {tone: stale ? 'warning' : 'success',
    text: `Rates checked ${when} ${time}: ${changes ? `${changes} box price${changes === 1 ? '' : 's'} updated to match UPS` : 'all box prices match UPS'}.`};
}
const money = (m) => (m ? `$${Number(m.amount).toFixed(2)}` : '');

function Block() {
  const orderId = shopify.data.selected?.[0]?.id;
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [step, setStep] = useState('plan'); // plan | edit | confirm | working | done
  const [draft, setDraft] = useState(null); // [{type, qty: {foLineItemId: n}}] when boxes were changed
  const [progress, setProgress] = useState('');
  const [printed, setPrinted] = useState([]); // [{box, url}]
  const [est, setEst] = useState(null); // {total, each: [n|null]} UPS quote for the boxes being bought
  const load = () => admin(QUERY, {id: orderId}).then((d) => setData({...d.order, rateCheck: d.shop?.metafield?.jsonValue || null})).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);

  if (!data && !err) return <s-admin-block heading="Shipping box"><s-spinner accessibilityLabel="Loading"></s-spinner></s-admin-block>;
  if (!data) return <s-admin-block heading="Shipping box"><s-text color="subdued">{err}</s-text></s-admin-block>;

  const kind = orderKind(data.shippingLines.nodes.map((n) => n.code), data.fulfillmentOrders.nodes);
  if (kind.kind !== 'ship') return <LocalCard data={data} kind={kind} />;

  const open = data.fulfillmentOrders.nodes.filter(isOpen);
  // Each open shipment packs on its own; a single shipment may hold several boxes until it's split.
  const plan = planShipments(open);
  const single = open.length === 1 ? open[0] : null;
  const foItems = single ? itemsOf(single) : [];
  const boxes = draft ? draft.map((b) => ({...b, fo: single, byKey: Object.fromEntries(foItems.map((it) => [it.key, it]))})) : plan;
  const filled = boxes.filter((b) => Object.values(b.qty).some((n) => n > 0));
  const missing = [...new Set(open.flatMap((fo) => itemsOf(fo).filter((it) => !it.weightLb).map((it) => it.title)))];
  const off = draft ? foItems.filter((it) => draft.reduce((n, b) => n + (b.qty[it.key] || 0), 0) !== it.quantity) : [];

  // Checkout charge vs the order now (rate app code "br_ground_2box_v2026-12-15").
  const charged = data.totalShippingPriceSet?.shopMoney;
  const method = data.shippingLines.nodes.map((n) => n.title).join(', ');
  const {service, boxes: paidBoxes} = paidPlan(data.shippingLines.nodes.map((n) => n.code));
  const svcName = SERVICES[service].name;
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

  async function estimate() {
    try {
      const each = [];
      for (const b of filled) each.push(await quoteBox(data.shippingAddress, b.type, lbOf(b), service));
      setEst({each, total: each.every((x) => x != null) ? each.reduce((s, x) => s + x, 0) : null});
    } catch (e) { setEst({each: [], total: null}); }
  }

  async function shipAll() {
    setStep('working');
    try {
      // 1. One shipment per box: split every extra box off its shipment.
      const want = wantOf(filled);
      for (const sp of splitsFor(filled)) {
        setProgress('Splitting the order into one shipment per box…');
        const ue = (await admin(SPLIT, sp)).fulfillmentOrderSplit.userErrors;
        if (ue.length) throw new Error(ue.map((e) => e.message).join('; '));
      }
      // 2. Match each shipment to its box by what's in it.
      const fresh = (await admin(QUERY, {id: orderId})).order;
      const todo = matchShipments(want, fresh.fulfillmentOrders.nodes.filter(isOpen));
      if (todo.some((t) => !t.fo)) throw new Error('Could not match the boxes to the shipments. Refresh the page and try again.');
      // 3. Buy a UPS label (the service the customer paid for) per box, with that box's size and weight.
      const done = [];
      for (const [i, t] of todo.entries()) {
        setProgress(`Buying label ${i + 1} of ${todo.length}…`);
        const r = (await admin(BUY, {input: labelInput(t, new Date(), service)})).shippingLabelPurchase;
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
      // 4. Note what UPS charges for these labels (Shopify's quote, same address and billed weight).
      try {
        setProgress('Noting the label cost…');
        const boxes = [...(data.labelCost?.jsonValue?.boxes || [])];
        for (const t of todo) boxes.push({type: t.type, lb: t.lb, cost: await quoteBox(data.shippingAddress, t.type, t.lb, service)});
        const total = boxes.every((b) => b.cost != null) ? Math.round(boxes.reduce((s, b) => s + b.cost, 0) * 100) / 100 : null;
        await admin(SAVE, {m: [{ownerId: orderId, namespace: '$app', key: 'label_cost', type: 'json',
          value: JSON.stringify({service, total, paid: Number(charged?.amount || 0), buffer: boxes.reduce((s, b) => s + (BUFFER[b.type] || 0), 0), boxes, at: new Date().toISOString()})}]});
      } catch (e) { /* the labels are bought; the cost note is a nice-to-have */ }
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
        {paidBoxes > 0 && nowBoxes > 0 && nowBoxes !== paidBoxes && (
          <s-banner tone="warning">The customer paid for {paidBoxes} box{paidBoxes === 1 ? '' : 'es'} at checkout, but the order now packs into {nowBoxes}. It was probably edited.</s-banner>
        )}

        {step === 'plan' && n > 0 && (
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-button variant="primary" disabled={off.length > 0} onClick={() => { setStep('confirm'); setEst(null); estimate(); }}>Buy {n} {svcName} label{n === 1 ? '' : 's'}</s-button>
            {single && <s-button variant="tertiary" onClick={startEdit}>Change boxes</s-button>}
          </s-stack>
        )}
        {step === 'confirm' && (
          <s-banner tone="info">
            <s-stack direction="block" gap="small">
              <s-text>Buy {n} {svcName} label{n === 1 ? '' : 's'} with Shopify Shipping, one per box above? The cost goes on your Shopify bill and the customer gets tracking by email.</s-text>
              <s-text type="strong">{!est ? 'Getting the UPS price…' : est.total == null ? 'UPS gave no price for these boxes; check the cost in Orders > Shipping labels.' : (() => { const paid = Number(charged?.amount || 0), d = paid - est.total; return `UPS charges about $${est.total.toFixed(2)} for ${n === 1 ? 'this label' : 'these labels'}. The customer paid $${paid.toFixed(2)}: ${d >= 0 ? '+' : '-'}$${Math.abs(d).toFixed(2)} for us (box cost $${filled.reduce((s, b) => s + (BUFFER[b.type] || 0), 0)}).`; })()}</s-text>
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
        {(() => { const st = rateStatus(data.rateCheck); return <s-badge tone={st.tone}>{st.text}</s-badge>; })()}
        {(() => {
          const lc = data.labelCost?.jsonValue;
          const paid = Number(charged?.amount || 0);
          if (!lc || lc.total == null) return <s-text color="subdued">Customer paid {money(charged) || '$0.00'} for shipping{method ? ` (${method})` : ''}. Label costs are in Orders &gt; Shipping labels.</s-text>;
          const diff = paid - lc.total;
          const buf = lc.buffer ?? (lc.boxes || []).reduce((s, b) => s + (BUFFER[b.type] || 0), 0);
          return <s-badge tone={diff < 0 ? 'critical' : 'success'}>{`Customer paid $${paid.toFixed(2)} · labels cost about $${lc.total.toFixed(2)} · ${diff >= 0 ? '+' : '-'}$${Math.abs(diff).toFixed(2)} for us${buf ? ` (box cost $${buf})` : ''}`}</s-badge>;
        })()}
      </s-stack>
    </s-admin-block>
  );
}
