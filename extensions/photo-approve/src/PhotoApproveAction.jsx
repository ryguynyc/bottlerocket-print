import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {admin, approve, reject, parseReview, REVIEW_QUERY, SLOT_LABEL} from './photoReview.js';

export default async () => {
  render(<Bulk />, document.body);
};

// Products list > select products > More actions > "Approve photos": review a batch, approve all, reject one.
function Bulk() {
  const {data, close} = shopify;
  const ids = (data.selected || []).map((s) => s.id).slice(0, 50);
  const [rows, setRows] = useState(null);
  const [status, setStatus] = useState({}); // id -> 'approved' | 'rejected' | 'working' | error
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      const out = [];
      for (const id of ids) {
        const {product} = await admin(REVIEW_QUERY, {id});
        out.push({id, title: product?.title || id, review: parseReview(product)});
      }
      setRows(out);
    })().catch((e) => setRows([{id: 'err', title: String(e.message || e), review: null}]));
  }, []);

  const waiting = (rows || []).filter((r) => r.review?.slots && !status[r.id]);
  async function run(r, fn, label) {
    setStatus((s) => ({...s, [r.id]: 'working'}));
    try { await fn(r.id); setStatus((s) => ({...s, [r.id]: label})); } catch (e) { setStatus((s) => ({...s, [r.id]: `failed: ${String(e.message || e).slice(0, 120)}`})); }
  }
  async function approveAll() {
    setBusy(true);
    for (const r of waiting) await run(r, approve, 'approved');
    setBusy(false);
  }

  return (
    <s-admin-action heading="Photo review" loading={!rows}>
      <s-stack direction="block" gap="base">
        {rows && !rows.some((r) => r.review?.slots) && <s-text>None of the selected products has photos waiting for review (tag "photo-review").</s-text>}
        {(rows || []).filter((r) => r.review?.slots).map((r) => (
          <s-box key={r.id} padding="small" border="base" borderRadius="base">
            <s-stack direction="block" gap="small-200">
              <s-stack direction="inline" gap="small" alignItems="center">
                <s-text type="strong">{r.title}</s-text>
                {status[r.id] && <s-badge tone={status[r.id] === 'approved' ? 'success' : status[r.id] === 'rejected' ? 'neutral' : status[r.id] === 'working' ? 'info' : 'critical'}>{status[r.id]}</s-badge>}
              </s-stack>
              <s-grid gridTemplateColumns="repeat(5, 1fr)" gap="small">
                {['bottle', 'front', 'back', 'panel', 'map'].map((k) => (
                  <s-stack key={k} direction="block" gap="small-100">
                    {r.review.slots[k] ? <s-image src={r.review.slots[k].url} alt={SLOT_LABEL[k]} aspectRatio="1" objectFit="contain" borderRadius="base"></s-image> : <s-text color="subdued">no {SLOT_LABEL[k].toLowerCase()}</s-text>}
                  </s-stack>
                ))}
              </s-grid>
              {r.review.flags?.length > 0 && <s-text tone="warning">{r.review.flags.join(' · ')}</s-text>}
              {!status[r.id] && <s-button tone="critical" variant="tertiary" onClick={() => run(r, reject, 'rejected')}>Reject this one</s-button>}
            </s-stack>
          </s-box>
        ))}
      </s-stack>
      <s-button slot="primary-action" variant="primary" loading={busy} disabled={!waiting.length} onClick={approveAll}>Approve all {waiting.length || ''}</s-button>
      <s-button slot="secondary-actions" onClick={close}>Close</s-button>
    </s-admin-action>
  );
}
