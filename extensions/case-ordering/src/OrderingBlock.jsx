import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {admin, saveOrdering, setCosts} from '../../receive-delivery/src/api.js';
import {ORDERING_FIELDS, UNITS, costPerItem, fmt, readOrdering, toMoney, toQty} from '../../receive-delivery/src/cases.js';

export default async () => {
  render(<Block />, document.body);
};

const QUERY = `query P($id: ID!) { product(id: $id) {
  id ${ORDERING_FIELDS}
  variants(first: 1) { nodes { inventoryItem { id unitCost { amount } } } }
} }`;

// Product page card, like PayGo's Quantity Ordering: Unit, Qty/Unit, Unit cost, Cost/bottle, case UPC, supplier.
function Block() {
  const productId = shopify.data.selected?.[0]?.id;
  const [o, setO] = useState(null);
  const [inv, setInv] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | saving
  const [msg, setMsg] = useState({tone: '', text: ''});

  useEffect(() => {
    admin(QUERY, {id: productId})
      .then((d) => {
        const saved = readOrdering(d.product);
        setO({...saved, unit: saved.unit || 'Bottle', qty: saved.qty ? String(saved.qty) : '1', cost: saved.cost == null ? '' : saved.cost.toFixed(2)});
        setInv(d.product?.variants?.nodes?.[0]?.inventoryItem || null);
        setState('ready');
      })
      .catch((e) => { setMsg({tone: 'critical', text: String(e.message || e)}); setState('ready'); });
  }, []);

  if (state === 'loading' || !o) {
    return <s-admin-block heading="Ordering by the case">{state === 'loading' ? <s-spinner accessibilityLabel="Loading"></s-spinner> : <s-text tone="critical">{msg.text}</s-text>}</s-admin-block>;
  }

  const set = (k) => (e) => {
    const v = e.currentTarget.value;
    setO((x) => ({...x, [k]: v, ...(k === 'unit' && v === 'Bottle' ? {qty: '1'} : {})}));
    setMsg({tone: '', text: ''});
  };
  const per = costPerItem(o.cost, o.qty);
  const current = inv?.unitCost?.amount != null ? Number(inv.unitCost.amount) : null;
  const bad = toQty(o.qty) == null ? 'Qty / Unit must be a whole number of 1 or more.' : o.cost !== '' && toMoney(o.cost) == null ? 'Unit cost must be a number.' : '';

  async function save(withCost) {
    setState('saving');
    try {
      await saveOrdering(productId, o);
      if (withCost && per != null && inv?.id) {
        await setCosts([{id: inv.id, cost: per}], () => {});
        setInv({...inv, unitCost: {amount: String(per)}});
      }
      setMsg({tone: 'success', text: withCost ? `Saved. Cost per item is now ${fmt(per)}.` : 'Saved.'});
    } catch (e) { setMsg({tone: 'critical', text: String(e.message || e)}); }
    setState('ready');
  }

  const summary = toQty(o.qty) > 1 ? `${o.unit} of ${o.qty}${per != null ? ` · ${fmt(per)} per bottle` : ''}` : 'Ordered by the bottle';
  return (
    <s-admin-block heading="Ordering by the case" collapsedSummary={summary}>
      <s-stack direction="block" gap="base">
        {msg.text && <s-banner tone={msg.tone || 'info'}>{msg.text}</s-banner>}
        <s-grid gridTemplateColumns="1fr 1fr 1fr 1fr" gap="base" alignItems="end">
          <s-select label="Unit" value={o.unit} onChange={set('unit')}>
            {UNITS.map((u) => <s-option key={u} value={u}>{u}</s-option>)}
          </s-select>
          <s-text-field label="Qty / Unit" value={o.qty} disabled={o.unit === 'Bottle'} onInput={set('qty')}></s-text-field>
          <s-text-field label="Unit cost" prefix="$" value={o.cost} onInput={set('cost')}></s-text-field>
          <s-stack direction="block" gap="small-200">
            <s-text color="subdued">Cost / bottle</s-text>
            <s-text type="strong" tone="success">{per == null ? '—' : fmt(per)}</s-text>
          </s-stack>
        </s-grid>
        <s-grid gridTemplateColumns="1fr 1fr 1fr" gap="base">
          <s-text-field label="Case UPC barcode (optional)" value={o.upc} onInput={set('upc')}></s-text-field>
          <s-text-field label="Supplier" value={o.supplier} onInput={set('supplier')}></s-text-field>
          <s-text-field label="Supplier SKU" value={o.supplierSku} onInput={set('supplierSku')}></s-text-field>
        </s-grid>
        {bad && <s-text tone="critical">{bad}</s-text>}
        <s-text color="subdued">{`Cost per item in Shopify now: ${current == null ? 'not set' : fmt(current)}. Receive delivery (Products › More actions) uses these numbers and updates them.`}</s-text>
        <s-button-group>
          <s-button variant="primary" loading={state === 'saving'} disabled={!!bad} onClick={() => save(false)}>Save</s-button>
          {per != null && per !== current && <s-button disabled={!!bad || state === 'saving'} onClick={() => save(true)}>{`Save and set Cost per item to ${fmt(per)}`}</s-button>}
        </s-button-group>
      </s-stack>
    </s-admin-block>
  );
}
