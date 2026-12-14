import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {PO_DETAIL, PO_LIST, admin, receiveDirect, receiveViaTransfer, saveOrdering, setCosts} from './api.js';
import {UNITS, costPerItem, costUpdates, fmt, openTransfer, rowBottles, rowFromPoLine, summarize, transferPlan, transferProblem} from './cases.js';

export default async () => {
  render(<Receive />, document.body);
};

// Products > More actions > "Receive delivery (by the case)".
// Pick a purchase order; each line shows Unit, Qty/Unit, Unit cost and Cost/bottle like PayGo.
// Receive adds bottles to stock through the PO's transfer and sets Cost per item per bottle.
function Receive() {
  const {close} = shopify;
  const [pos, setPos] = useState(null);
  const [poId, setPoId] = useState('');
  const [po, setPo] = useState(null);
  const [rows, setRows] = useState([]);
  const [step, setStep] = useState('loading'); // loading | pick | ready | working | done
  const [msg, setMsg] = useState('');
  const [log, setLog] = useState('');
  const [result, setResult] = useState('');

  useEffect(() => {
    admin(PO_LIST)
      .then((d) => {
        const list = (d.inventoryPurchaseOrders?.nodes || [])
          .filter((p) => (p.transfers?.nodes || []).every((t) => t.status !== 'TRANSFERRED') || !(p.transfers?.nodes || []).length)
          .sort((a, b) => String(b.dateCreated).localeCompare(String(a.dateCreated)));
        setPos(list);
        setStep('pick');
      })
      .catch((e) => { setMsg(String(e.message || e)); setStep('pick'); setPos([]); });
  }, []);

  async function choose(id) {
    setPoId(id); setPo(null); setRows([]); setMsg('');
    if (!id) return;
    setStep('loading');
    try {
      const d = await admin(PO_DETAIL, {id});
      const p = d.inventoryPurchaseOrder;
      setPo(p);
      setRows((p.lineItems?.nodes || []).map(rowFromPoLine));
      setStep('ready');
    } catch (e) { setMsg(String(e.message || e)); setStep('pick'); }
  }

  const edit = (k, field, value) => setRows((rs) => rs.map((r) => {
    if (r.key !== k) return r;
    const next = {...r, [field]: value};
    if (field === 'unit' && value === 'Bottle') next.qty = '1';
    return next;
  }));

  const transfer = openTransfer(po);
  const hasTransfers = (po?.transfers?.nodes || []).length > 0;
  const allDone = hasTransfers && !transfer;
  const tProblem = transfer ? transferProblem(transfer) : '';
  const mode = !po ? '' : transfer ? 'transfer' : hasTransfers ? 'done' : 'direct';
  const locationId = po?.destination?.location?.id;
  const {bottles, problems} = summarize(rows);
  const blockers = [
    ...(po?.status === 'DRAFT' ? ['This purchase order is still a draft. Mark it as Ordered in Shopify first.'] : []),
    ...(allDone ? ['This purchase order was already received.'] : []),
    ...(tProblem ? [tProblem] : []),
    ...(mode === 'direct' && !locationId ? ['This purchase order has no destination location. Add one in Shopify first.'] : []),
    ...problems,
  ];

  async function receive() {
    setStep('working'); setMsg('');
    const say = (s) => setLog(s);
    try {
      const plan = transferPlan(transfer, rows);
      if (!plan.set.length) throw new Error('Nothing to receive: every line has 0 units received.');
      if (mode === 'transfer') await receiveViaTransfer(transfer, plan, say);
      else await receiveDirect(po, plan, locationId, say);
      await setCosts(costUpdates(rows), say);
      say('Remembering Unit, Qty/Unit and Unit cost');
      for (const r of rows) {
        if (!r.variantId) continue;
        await saveOrdering(r.variantId, {
          unit: r.unit, qty: r.qty, cost: r.cost, upc: r.saved.upc,
          supplier: po.origin?.supplierName || r.saved.supplier, supplierSku: r.supplierSku || r.saved.supplierSku,
        });
      }
      setResult(`Received ${bottles} bottle${bottles === 1 ? '' : 's'} into ${po.destination?.name || 'the store'}${mode === 'transfer' ? ` on transfer ${transfer.name}` : ''}. Cost per item now shows the cost per bottle.`);
      setStep('done');
    } catch (e) {
      setMsg(`${String(e.message || e)}${log ? ` (while: ${log})` : ''}. Nothing after this step ran. Check the product's stock in Shopify before trying again.`);
      setStep('ready');
    }
  }

  let primary = null;
  if (step === 'ready' || step === 'working') {
    primary = <s-button slot="primary-action" variant="primary" loading={step === 'working'} disabled={blockers.length > 0 || bottles < 1} onClick={receive}>{`Receive ${bottles} bottle${bottles === 1 ? '' : 's'}`}</s-button>;
  }
  if (step === 'done') primary = <s-button slot="primary-action" variant="primary" onClick={close}>Done</s-button>;

  const cols = '2.4fr 1.1fr 0.8fr 1fr 0.9fr 0.8fr 0.9fr 0.8fr';
  return (
    <s-admin-action heading="Receive delivery (by the case)" loading={step === 'loading' && !pos}>
      <s-stack direction="block" gap="base">
        {msg && <s-banner tone="critical">{msg}</s-banner>}
        {step === 'done' ? (
          <s-banner tone="success" heading="Delivery received">{result}</s-banner>
        ) : (
          <>
            <s-select label="Purchase order" value={poId} disabled={step === 'working'} onChange={(e) => choose(e.currentTarget.value)}>
              <s-option value="">{pos && !pos.length ? 'No open purchase orders' : 'Choose a purchase order'}</s-option>
              {(pos || []).map((p) => (
                <s-option key={p.id} value={p.id}>{`${p.name} · ${p.origin?.supplierName || 'Supplier'} → ${p.destination?.name || ''}${p.status === 'DRAFT' ? ' (draft)' : ''}`}</s-option>
              ))}
            </s-select>
            {step === 'loading' && pos && <s-spinner accessibilityLabel="Loading the purchase order"></s-spinner>}
            {po && (
              <>
                <s-grid gridTemplateColumns={cols} gap="small-200" alignItems="center">
                  {['Product', 'Unit', 'Qty / Unit', 'Unit cost', 'Cost / bottle', 'Units ordered', 'Units received', 'Bottles added'].map((h) => <s-text key={h} color="subdued">{h}</s-text>)}
                  {rows.map((r) => {
                    const per = costPerItem(r.cost, r.qty);
                    const b = rowBottles(r);
                    return [
                      <s-stack key={`${r.key}t`} direction="inline" gap="small-200" alignItems="center">
                        {r.image && <s-thumbnail src={r.image} alt="" size="small"></s-thumbnail>}
                        <s-stack direction="block" gap="none">
                          <s-text>{r.title}</s-text>
                          {r.supplierSku && <s-text color="subdued">{r.supplierSku}</s-text>}
                        </s-stack>
                      </s-stack>,
                      <s-select key={`${r.key}u`} label="Unit" labelAccessibilityVisibility="exclusive" value={r.unit} disabled={step === 'working'} onChange={(e) => edit(r.key, 'unit', e.currentTarget.value)}>
                        {UNITS.map((u) => <s-option key={u} value={u}>{u}</s-option>)}
                      </s-select>,
                      <s-text-field key={`${r.key}q`} label="Qty per unit" labelAccessibilityVisibility="exclusive" value={r.qty} disabled={step === 'working' || r.unit === 'Bottle'} onInput={(e) => edit(r.key, 'qty', e.currentTarget.value)}></s-text-field>,
                      <s-text-field key={`${r.key}c`} label="Unit cost" labelAccessibilityVisibility="exclusive" prefix="$" value={r.cost} disabled={step === 'working'} onInput={(e) => edit(r.key, 'cost', e.currentTarget.value)}></s-text-field>,
                      <s-text key={`${r.key}p`} type="strong" tone="success">{fmt(per)}</s-text>,
                      <s-text key={`${r.key}o`}>{String(r.ordered)}</s-text>,
                      <s-text-field key={`${r.key}r`} label="Units received" labelAccessibilityVisibility="exclusive" value={r.received} disabled={step === 'working'} onInput={(e) => edit(r.key, 'received', e.currentTarget.value)}></s-text-field>,
                      <s-text key={`${r.key}b`} type="strong">{b == null ? '?' : String(b)}</s-text>,
                    ];
                  })}
                </s-grid>
                {blockers.length > 0 ? (
                  <s-banner tone="warning">{blockers.map((b) => <s-paragraph key={b}>{b}</s-paragraph>)}</s-banner>
                ) : (
                  <s-banner tone="info">
                    {`Shopify will add ${bottles} bottles to sellable stock at ${po.destination?.name || 'the store'} and set each product's Cost per item to the cost per bottle. `}
                    {mode === 'direct' ? 'This purchase order has no transfer, so the bottles go straight into stock. ' : `They are received on transfer ${transfer?.name}. `}
                    Short or broken items: change Units received before you press Receive.
                  </s-banner>
                )}
                {step === 'working' && <s-text color="subdued">{log}…</s-text>}
                <s-text color="subdued">Enter the purchase order in the supplier's units (for example 2 cases at the case price). Unit, Qty/Unit and Unit cost are remembered on each product (per size) for next time.</s-text>
              </>
            )}
          </>
        )}
      </s-stack>
      {primary}
      <s-button slot="secondary-actions" onClick={close}>{step === 'done' ? 'Close' : 'Cancel'}</s-button>
    </s-admin-action>
  );
}
