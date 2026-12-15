import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {planBoxes, toPounds} from './packing.js';

export default async () => {
  render(<Block />, document.body);
};

const QUERY = `query O($id: ID!) { order(id: $id) {
  lineItems(first: 100) { nodes { title currentQuantity requiresShipping
    variant { inventoryItem { measurement { weight { value unit } } } } } }
} }`;

async function admin(query, variables) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}

// Order page card: which box(es) to pack in, from the shipping cheat sheet, and the estimated weight.
function Block() {
  const orderId = shopify.data.selected?.[0]?.id;
  const [plan, setPlan] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    admin(QUERY, {id: orderId}).then((d) => {
      const items = (d.order?.lineItems?.nodes || []).filter((n) => n.requiresShipping).map((n) => ({
        title: n.title, quantity: n.currentQuantity, weightLb: toPounds(n.variant?.inventoryItem?.measurement?.weight),
      }));
      setPlan(planBoxes(items));
    }).catch((e) => setErr(String(e.message || e)));
  }, []);

  if (err) return <s-admin-block heading="Shipping box"><s-text color="subdued">{err}</s-text></s-admin-block>;
  if (!plan) return <s-admin-block heading="Shipping box"><s-spinner accessibilityLabel="Loading"></s-spinner></s-admin-block>;
  if (!plan.boxes.length) return <s-admin-block heading="Shipping box" collapsedSummary="Nothing to ship"><s-text color="subdued">Nothing on this order needs shipping.</s-text></s-admin-block>;

  const names = plan.boxes.map((b) => b.name);
  const summary = `${names.length > 1 ? `${names.length} boxes: ` : ''}${names.join(' + ')} · about ${plan.totalLb} lb`;
  return (
    <s-admin-block heading="Shipping box" collapsedSummary={summary}>
      <s-stack direction="block" gap="small">
        {plan.boxes.map((b, i) => (
          <s-text key={i} type="strong">{plan.boxes.length > 1 ? `Box ${i + 1}: ` : ''}{b.name} ({b.size} in), {b.holds} {b.kind === 'bottles' ? (b.holds === 1 ? 'bottle' : 'bottles') : 'cans or small bottles'}</s-text>
        ))}
        <s-text>Estimated weight with box{plan.boxes.length > 1 ? 'es' : ''}: about {plan.totalLb} lb</s-text>
        <s-text color="subdued">
          {plan.bottles} bottle{plan.bottles === 1 ? '' : 's'}{plan.smallUnits ? `, ${plan.smallUnits} cans or small bottles` : ''}. {plan.boxes.length > 1 ? 'Buy one label per box: on Create shipping label, lower the quantities to just that box\'s items, pick its package, buy, then create the next label for the rest.' : 'Pick this package when you buy the label.'}
        </s-text>
        {plan.missing.length > 0 && <s-banner tone="warning">No weight set for: {plan.missing.join(', ')}</s-banner>}
      </s-stack>
    </s-admin-block>
  );
}
