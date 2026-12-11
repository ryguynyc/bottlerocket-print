import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {GENERATOR_URL} from './config.js';
import {buildFields, buildSave, imageChoices, SAVE_MUTATION, TAGS_MUTATION} from './fields.js';

export default async () => {
  render(<Extension />, document.body);
};

const PRODUCT_QUERY = `query P($id: ID!) {
  product(id: $id) {
    id title vendor productType tags descriptionHtml
    seo { title description }
    metafields(first: 50, namespace: "brdry") { nodes { key value } }
    variants(first: 1) { nodes { barcode sku } }
  }
}`;

async function admin(query, variables) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}

function Extension() {
  const {data, close, auth} = shopify;
  const productId = data.selected?.[0]?.id;
  const [product, setProduct] = useState(null);
  const [step, setStep] = useState('loading'); // loading | form | generating | review | saving | done
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [result, setResult] = useState(null);
  const [fields, setFields] = useState([]);
  const [images, setImages] = useState([]);
  const [pickedImages, setPickedImages] = useState([]);
  const [saved, setSaved] = useState(0);

  useEffect(() => {
    (async () => {
      try {
        const d = await admin(PRODUCT_QUERY, {id: productId});
        const p = d.product;
        const mf = {};
        for (const m of p.metafields.nodes) mf[m.key] = m.value;
        const prod = {...p, metafields: mf};
        setProduct(prod);
        const vendor = p.vendor && !p.title.toLowerCase().includes(p.vendor.toLowerCase()) ? `${p.vendor} ` : '';
        setName(`${vendor}${p.title}`.trim());
        setUrl(mf.brand_url || '');
        setStep('form');
      } catch (e) {
        setError(String(e.message || e));
        setStep('form');
      }
    })();
  }, []);

  async function generate() {
    setError('');
    if (!GENERATOR_URL) { setError('The generator connection is not set up yet.'); return; }
    setStep('generating');
    try {
      const token = await auth.idToken();
      const notes = [product?.productType && `Category: ${product.productType}`,
        product?.variants?.nodes?.[0]?.barcode && `UPC: ${product.variants.nodes[0].barcode}`].filter(Boolean).join('. ');
      const res = await fetch(GENERATOR_URL, {
        method: 'POST',
        headers: {'content-type': 'application/json', authorization: `Bearer ${token}`},
        body: JSON.stringify({product_name: name.trim(), product_url: url.trim() || undefined, research_notes: notes || undefined}),
      });
      const json = await res.json().catch(() => ({status: 'error', message: `Generator answered ${res.status}`}));
      if (json.status !== 'success') throw new Error(json.message || `Generator answered ${res.status}`);
      setResult(json);
      setFields(buildFields(product, json));
      setImages(imageChoices(json));
      setPickedImages([]);
      setStep('review');
    } catch (e) {
      setError(String(e.message || e));
      setStep('form');
    }
  }

  async function save() {
    setError('');
    setStep('saving');
    try {
      const {save: vars, tags} = buildSave(productId, fields, pickedImages, product?.title || '');
      const n = fields.filter((f) => f.checked).length + pickedImages.length;
      const d = await admin(SAVE_MUTATION, vars);
      const errs = d.productUpdate.userErrors;
      if (errs.length) throw new Error(errs.map((e) => `${(e.field || []).join('.')}: ${e.message}`).join('; '));
      if (tags.length) {
        const t = await admin(TAGS_MUTATION, {id: productId, tags});
        if (t.tagsAdd.userErrors.length) throw new Error(t.tagsAdd.userErrors.map((e) => e.message).join('; '));
      }
      setSaved(n);
      setStep('done');
    } catch (e) {
      setError(String(e.message || e));
      setStep('review');
    }
  }

  const toggle = (id, checked) => setFields(fields.map((f) => (f.id === id ? {...f, checked} : f)));
  const setValue = (id, value) => setFields(fields.map((f) => (f.id === id ? {...f, value, raw: f.kind === 'metafield' && !f.type.startsWith('list') ? value : f.raw} : f)));
  const toggleImage = (src, on) => setPickedImages(on ? [...pickedImages, src] : pickedImages.filter((s) => s !== src));
  const tickedCount = fields.filter((f) => f.checked).length + pickedImages.length;
  const warnings = result ? Object.entries(result.gates || {}).filter(([, v]) => /VERIFY|REJECT/i.test(String(v))) : [];

  let primary = null;
  if (step === 'form') primary = <s-button slot="primary-action" variant="primary" disabled={!name.trim()} onClick={generate}>Generate</s-button>;
  if (step === 'generating') primary = <s-button slot="primary-action" variant="primary" loading>Generating…</s-button>;
  if (step === 'review' || step === 'saving') {
    primary = <s-button slot="primary-action" variant="primary" loading={step === 'saving'} disabled={!tickedCount} onClick={save}>Save {tickedCount} to product</s-button>;
  }
  if (step === 'done') primary = <s-button slot="primary-action" variant="primary" onClick={close}>Done</s-button>;

  return (
    <s-admin-action heading="Generate content" loading={step === 'loading'}>
      <s-stack direction="block" gap="base">
        {error && <s-banner tone="critical" heading="Something went wrong">{error}</s-banner>}

        {(step === 'form' || step === 'generating') && (
          <s-stack direction="block" gap="base">
            <s-text>Researches this product and writes its description, tasting notes, story, details and photos. You review everything before it saves.</s-text>
            <s-text-field label="Product name (brand and name)" value={name} disabled={step === 'generating'} onInput={(e) => setName(e.currentTarget.value)}></s-text-field>
            <s-url-field label="Brand's product page (optional, makes it more accurate)" value={url} disabled={step === 'generating'} onInput={(e) => setUrl(e.currentTarget.value)}></s-url-field>
            {step === 'generating' && (
              <s-stack direction="inline" gap="small" alignItems="center">
                <s-spinner accessibilityLabel="Generating"></s-spinner>
                <s-text color="subdued">This takes about 1 to 2 minutes. Keep this window open.</s-text>
              </s-stack>
            )}
          </s-stack>
        )}

        {(step === 'review' || step === 'saving') && (
          <s-stack direction="block" gap="base">
            {result?.discovered_url && <s-text color="subdued">Source page: {result.discovered_url}</s-text>}
            {warnings.length > 0 && (
              <s-banner tone="warning" heading="Check these before saving">
                {warnings.map(([g, v]) => <s-paragraph key={g}>{g}: {String(v)}</s-paragraph>)}
              </s-banner>
            )}
            {!fields.length && <s-text>Nothing new: everything the generator found matches what's already on the product.</s-text>}
            {fields.length > 0 && <s-text color="subdued">Ticked fields will be saved. Fields that already have content are unticked; tick them to replace.</s-text>}
            {fields.map((f) => (
              <s-box key={f.id} padding="small" border="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  <s-checkbox label={f.label + (f.current ? ' (replaces current)' : '')} checked={f.checked} onChange={(e) => toggle(f.id, e.currentTarget.checked)}></s-checkbox>
                  {f.kind === 'description' || f.type === 'multi_line_text_field'
                    ? <s-text-area label="New" labelAccessibilityVisibility="exclusive" rows={f.kind === 'description' ? 6 : 3} value={f.value} onInput={(e) => setValue(f.id, e.currentTarget.value)}></s-text-area>
                    : (f.kind === 'metafield' && !f.type.startsWith('list'))
                      ? <s-text-field label="New" labelAccessibilityVisibility="exclusive" value={f.value} onInput={(e) => setValue(f.id, e.currentTarget.value)}></s-text-field>
                      : <s-text>{f.value}</s-text>}
                  {f.current && <s-text color="subdued">Current: {String(f.current).slice(0, 300)}</s-text>}
                  {f.note && <s-text tone={f.flagged ? 'warning' : 'neutral'} color={f.flagged ? undefined : 'subdued'}>{f.flagged ? '⚠ ' : ''}{f.note}</s-text>}
                </s-stack>
              </s-box>
            ))}
            {images.length > 0 && (
              <s-stack direction="block" gap="small">
                <s-heading>Photos found (tick to add to the product)</s-heading>
                <s-grid gridTemplateColumns="repeat(3, 1fr)" gap="small">
                  {images.map((src) => (
                    <s-stack key={src} direction="block" gap="small-200">
                      <s-image src={src} alt="" aspectRatio="1" objectFit="contain" borderRadius="base"></s-image>
                      <s-checkbox label="Add" checked={pickedImages.includes(src)} onChange={(e) => toggleImage(src, e.currentTarget.checked)}></s-checkbox>
                    </s-stack>
                  ))}
                </s-grid>
              </s-stack>
            )}
          </s-stack>
        )}

        {step === 'done' && (
          <s-banner tone="success" heading="Saved">
            {saved} item{saved === 1 ? '' : 's'} saved to this product. Refresh the page to see them.
          </s-banner>
        )}
      </s-stack>
      {primary}
      <s-button slot="secondary-actions" onClick={close}>{step === 'done' ? 'Close' : 'Cancel'}</s-button>
    </s-admin-action>
  );
}
