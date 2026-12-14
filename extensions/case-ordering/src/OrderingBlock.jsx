import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {admin, saveOrdering, setCosts} from '../../receive-delivery/src/api.js';
import {ORDERING_FIELDS, UNITS, costPerItem, fmt, readOrdering, toMoney, toQty} from '../../receive-delivery/src/cases.js';

export default async () => {
  render(<Block />, document.body);
};

const QUERY = `query P($id: ID!) { product(id: $id) {
  id
  variants(first: 20) { nodes { id title ${ORDERING_FIELDS} inventoryItem { id unitCost { amount } } } }
} }`;

function toForm(v) {
  const saved = readOrdering(v);
  return {
    id: v.id,
    title: v.title === 'Default Title' ? '' : v.title,
    inv: v.inventoryItem,
    unit: saved.unit || 'Bottle',
    qty: saved.qty ? String(saved.qty) : '1',
    cost: saved.cost == null ? '' : saved.cost.toFixed(2),
    upc: saved.upc, supplier: saved.supplier, supplierSku: saved.supplierSku,
  };
}

// Product page card, like PayGo's Quantity Ordering: Unit, Qty/Unit, Unit cost, Cost/bottle, case UPC, supplier.
// One set per size (variant), stored in brdry.order_* variant metafields.
function Block() {
  const productId = shopify.data.selected?.[0]?.id;
  const [forms, setForms] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | saving
  const [msg, setMsg] = useState({tone: '', text: ''});

  useEffect(() => {
    admin(QUERY, {id: productId})
      .then((d) => { setForms((d.product?.variants?.nodes || []).map(toForm)); setState('ready'); })
      .catch((e) => { setMsg({tone: 'critical', text: String(e.message || e)}); setState('ready'); });
  }, []);

  if (state === 'loading' || !forms) {
    return <s-admin-block heading="Ordering by the case">{state === 'loading' ? <s-spinner accessibilityLabel="Loading"></s-spinner> : <s-text tone="critical">{msg.text}</s-text>}</s-admin-block>;
  }

  const set = (id, k) => (e) => {
    const v = e.currentTarget.value;
    setForms((fs) => fs.map((f) => (f.id !== id ? f : {...f, [k]: v, ...(k === 'unit' && v === 'Bottle' ? {qty: '1'} : {})})));
    setMsg({tone: '', text: ''});
  };
  const badOf = (f) => (toQty(f.qty) == null ? 'Qty / Unit must be a whole number of 1 or more.' : f.cost !== '' && toMoney(f.cost) == null ? 'Unit cost must be a number.' : '');
  const anyBad = forms.some((f) => badOf(f));
  const costChanges = forms
    .map((f) => ({f, per: costPerItem(f.cost, f.qty), current: f.inv?.unitCost?.amount != null ? Number(f.inv.unitCost.amount) : null}))
    .filter((x) => x.per != null && x.per !== x.current && x.f.inv?.id);

  async function save(withCost) {
    setState('saving');
    try {
      for (const f of forms) await saveOrdering(f.id, f);
      if (withCost) {
        await setCosts(costChanges.map((x) => ({id: x.f.inv.id, cost: x.per})), () => {});
        setForms((fs) => fs.map((f) => {
          const c = costChanges.find((x) => x.f.id === f.id);
          return c ? {...f, inv: {...f.inv, unitCost: {amount: String(c.per)}}} : f;
        }));
      }
      setMsg({tone: 'success', text: withCost ? 'Saved. Cost per item now shows the cost per bottle.' : 'Saved.'});
    } catch (e) { setMsg({tone: 'critical', text: String(e.message || e)}); }
    setState('ready');
  }

  const first = forms[0];
  const firstPer = first ? costPerItem(first.cost, first.qty) : null;
  const summary = !first ? '' : toQty(first.qty) > 1 ? `${first.unit} of ${first.qty}${firstPer != null ? ` · ${fmt(firstPer)} per bottle` : ''}${forms.length > 1 ? ` (+${forms.length - 1} size)` : ''}` : 'Ordered by the bottle';
  return (
    <s-admin-block heading="Ordering by the case" collapsedSummary={summary}>
      <s-stack direction="block" gap="base">
        {msg.text && <s-banner tone={msg.tone || 'info'}>{msg.text}</s-banner>}
        {forms.map((f) => {
          const per = costPerItem(f.cost, f.qty);
          const current = f.inv?.unitCost?.amount != null ? Number(f.inv.unitCost.amount) : null;
          const bad = badOf(f);
          return (
            <s-stack key={f.id} direction="block" gap="small">
              {forms.length > 1 && <s-text type="strong">{f.title}</s-text>}
              <s-grid gridTemplateColumns="1fr 1fr 1fr 1fr" gap="base" alignItems="end">
                <s-select label="Unit" value={f.unit} onChange={set(f.id, 'unit')}>
                  {UNITS.map((u) => <s-option key={u} value={u}>{u}</s-option>)}
                </s-select>
                <s-text-field label="Qty / Unit" value={f.qty} disabled={f.unit === 'Bottle'} onInput={set(f.id, 'qty')}></s-text-field>
                <s-text-field label="Unit cost" prefix="$" value={f.cost} onInput={set(f.id, 'cost')}></s-text-field>
                <s-stack direction="block" gap="small-200">
                  <s-text color="subdued">Cost / bottle</s-text>
                  <s-text type="strong" tone="success">{per == null ? '—' : fmt(per)}</s-text>
                </s-stack>
              </s-grid>
              <s-grid gridTemplateColumns="1fr 1fr 1fr" gap="base">
                <s-text-field label="Case UPC barcode (optional)" value={f.upc} onInput={set(f.id, 'upc')}></s-text-field>
                <s-text-field label="Supplier" value={f.supplier} onInput={set(f.id, 'supplier')}></s-text-field>
                <s-text-field label="Supplier SKU" value={f.supplierSku} onInput={set(f.id, 'supplierSku')}></s-text-field>
              </s-grid>
              {bad && <s-text tone="critical">{bad}</s-text>}
              <s-text color="subdued">{`Cost per item in Shopify now: ${current == null ? 'not set' : fmt(current)}`}</s-text>
            </s-stack>
          );
        })}
        <s-text color="subdued">Receive delivery (Products › More actions) uses these numbers and updates them when a delivery comes in.</s-text>
        <s-button-group>
          <s-button variant="primary" loading={state === 'saving'} disabled={anyBad} onClick={() => save(false)}>Save</s-button>
          {costChanges.length > 0 && <s-button disabled={anyBad || state === 'saving'} onClick={() => save(true)}>Save and set Cost per item</s-button>}
        </s-button-group>
      </s-stack>
    </s-admin-block>
  );
}
