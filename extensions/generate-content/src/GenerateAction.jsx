import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useRef, useState} from 'preact/hooks';
import {GENERATOR_URL} from './config.js';
import {straightenFromUrl} from './pixels.js';
import {buildFields, buildSave, imageChoices, pickPhotos, productKeywords, SAVE_MUTATION, TAGS_MUTATION, REORDER_MUTATION, DETACH_MEDIA_MUTATION, MEDIA_QUERY, mediaMoves, originRaw, photoHints, freshReview, applyLabelAbv} from './fields.js';
import {approve, REVIEW_QUERY, SLOT_LABEL} from './photoReview.js';

export default async () => {
  render(<Extension />, document.body);
};

const PRODUCT_QUERY = `query P($id: ID!) {
  product(id: $id) {
    id handle title vendor productType tags descriptionHtml
    seo { title description }
    metafields(first: 50, namespace: "brdry") { nodes { key value } }
    variants(first: 1) { nodes { barcode sku } }
    media(first: 20) { nodes { id alt ... on MediaImage { image { url } } } }
  }
}`;

// Products list > More actions > "New product with generator": the app creates a draft product first, then runs the same review.
const CREATE_MUTATION = `mutation C($product: ProductCreateInput!) {
  productCreate(product: $product) { product { id variants(first: 1) { nodes { id } } } userErrors { field message } }
}`;
const VARIANT_MUTATION = `mutation V($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
}`;
export const UNTAG_MUTATION = `mutation T($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { userErrors { message } } }`;
export const PRODUCT_TYPES = ['Wine', 'Wine Proxy', 'Spirits', 'Beer', 'Ready-to-Drink', 'Tea', 'Mixers', 'Bitters & Syrups'];

async function admin(query, variables) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}

const HINT_TEXT = {back: 'Back label', upright: 'Straight-on bottle', tilted: 'Tilted', closeup: 'Label close-up', unknown: 'No label text found'};

function Extension() {
  const {data, close, auth} = shopify;
  const isNew = !data.selected?.[0]?.id;
  const [productId, setProductId] = useState(data.selected?.[0]?.id || '');
  const [product, setProduct] = useState(null);
  const [newType, setNewType] = useState('');
  const [newVendor, setNewVendor] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [newBarcode, setNewBarcode] = useState('');
  const [step, setStep] = useState(isNew ? 'form' : 'loading'); // loading | form | generating | review | saving | done
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [result, setResult] = useState(null);
  const [fields, setFields] = useState([]);
  const [images, setImages] = useState([]);
  const [slots, setSlots] = useState({product: '', label: '', back: ''});
  const [hints, setHints] = useState({}); // src -> {photo: back|upright|tilted|closeup|unknown, angle}
  const [cleaned, setCleaned] = useState({}); // `${kind}|${src}` -> cleaned result (square, label)
  const [photoNote, setPhotoNote] = useState('');
  const [replacePhotos, setReplacePhotos] = useState(true);
  const [saved, setSaved] = useState(0);
  const [addedPhotos, setAddedPhotos] = useState(0);
  // The 5-photo set, made while you review the text (photo job started by Generate), shown here and added on Save.
  const [photoJob, setPhotoJob] = useState({status: 'idle'}); // idle | making | ready | off
  const [usePhotos, setUsePhotos] = useState(true);
  const photoPoll = useRef(0);
  // Photo cleanup started as soon as a photo is picked, so Save doesn't wait for it.
  const prepared = useRef({});
  // The running photo check; Save waits for it so a quick Save doesn't skip the photos.
  const checking = useRef(null);
  const [checkingPhotos, setCheckingPhotos] = useState(false);
  const productState = useRef(null);
  productState.current = product;
  const slotsRef = useRef(slots);
  slotsRef.current = slots;

  async function loadProduct(id) {
    const d = await admin(PRODUCT_QUERY, {id});
    const p = d.product;
    const mf = {};
    for (const m of p.metafields.nodes) mf[m.key] = m.value;
    const prod = {...p, metafields: mf};
    setProduct(prod);
    return prod;
  }

  // New product: create it as a draft (not on sale until staff make it active), then generate as usual.
  async function createThenGenerate() {
    setError('');
    setStep('generating');
    try {
      const c = await admin(CREATE_MUTATION, {product: {title: name.trim(), vendor: newVendor.trim() || undefined, productType: newType || undefined, status: 'DRAFT'}});
      const errs = c.productCreate?.userErrors || [];
      if (errs.length) throw new Error(errs.map((e) => e.message).join('; '));
      const id = c.productCreate.product.id;
      const variant = c.productCreate.product.variants.nodes[0]?.id;
      const price = newPrice.trim().replace(/^\$/, '');
      if (variant && (price || newBarcode.trim())) {
        const v = await admin(VARIANT_MUTATION, {productId: id, variants: [{id: variant, ...(price ? {price} : {}), ...(newBarcode.trim() ? {barcode: newBarcode.trim()} : {})}]});
        if (v.productVariantsBulkUpdate.userErrors.length) setError(`Product created, but the price/barcode wasn't saved: ${v.productVariantsBulkUpdate.userErrors.map((e) => e.message).join('; ')}`);
      }
      setProductId(id);
      const prod = await loadProduct(id);
      await generate(prod);
    } catch (e) {
      setError(String(e.message || e));
      setStep('form');
    }
  }

  useEffect(() => {
    if (isNew) return;
    (async () => {
      try {
        const prod = await loadProduct(productId);
        const p = prod, mf = prod.metafields;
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

  async function generate(prodArg) {
    const product = prodArg?.id ? prodArg : productState.current;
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
      const existing = (product?.media?.nodes || []).filter((m) => !/origin map/i.test(m?.alt || '')).map((m) => m?.image?.url).filter(Boolean);
      const found = imageChoices(json);
      const all = [...new Set([...existing, ...found])].slice(0, 10);
      // Photos are no longer picked here: Save queues the product (tag photos-queue) and the photo job builds the
      // 5-photo standard set (bottle on white, front label, back label / nutrition panel, origin map) into Photo review.
      void all;
      setImages([]);
      setSlots({product: '', label: '', back: ''});
      setHints({});
      setPhotoNote('');
      setStep('review');
      startPhotos(product, buildFields(product, json));
    } catch (e) {
      setError(String(e.message || e));
      setStep('form');
    }
  }

  // Starts the photo job with what Generate found, then watches the product for its finished photo set.
  async function startPhotos(prod, flds) {
    const run = ++photoPoll.current;
    if (!prod?.handle) { setPhotoJob({status: 'off', why: 'no product handle'}); return; }
    const since = Date.now();
    setPhotoJob({status: 'making', since});
    try {
      const base = GENERATOR_URL.replace(/\/+$/, '');
      const r = await fetch(`${base}/photos`, {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${await auth.idToken()}`},
        body: JSON.stringify({handle: prod.handle, hints: photoHints(flds, prod, url.trim())})});
      const j = await r.json().catch(() => ({}));
      if (!j.started) { setPhotoJob({status: 'off', why: j.reason || j.message || `answered ${r.status}`}); return; }
    } catch (e) { setPhotoJob({status: 'off', why: String(e.message || e)}); return; }
    for (let i = 0; i < 45 && photoPoll.current === run; i++) { // up to ~6 minutes
      await new Promise((res) => setTimeout(res, 8000));
      if (photoPoll.current !== run) return;
      const d = await admin(REVIEW_QUERY, {id: prod.id}).catch(() => null);
      const review = freshReview(d?.product?.review?.value, since);
      if (review) {
        setPhotoJob({status: 'ready', review});
        // ABV: the bottle label first (read from the photos), the maker's site only when the label shows no %.
        if (review.abv) setFields((fs) => applyLabelAbv(fs, prod, review.abv));
        return;
      }
    }
    if (photoPoll.current === run) setPhotoJob({status: 'off', why: 'took longer than 6 minutes'});
  }

  // Reads the text on each photo and suggests the first one that looks like a back label.
  // Reads each photo (one at a time: Replicate runs one job at a time on small accounts) to find a straight-on
  // bottle shot and a back label, then picks them unless staff already chose.
  async function sortPhotos(list, keywords) {
    setCheckingPhotos(true);
    const found = {};
    let err = '';
    const todo = list.slice(0, 8);
    for (let i = 0; i < todo.length; i++) {
      setPhotoNote(`Checking the photos for a straight-on bottle and a back label (${i + 1} of ${todo.length})…`);
      try {
        const r = await images_call({src: todo[i], kind: 'check'}); // fresh token each call: they expire after a minute
        found[todo[i]] = {photo: r.photo || (r.back ? 'back' : 'unknown'), angle: r.angle, score: r.score ?? 0, text: r.text || '', abv: r.abv || null, warnings: r.warnings || ''};
        setHints({...found});
      } catch (e) { err = String(e.message || e); }
    }
    const pick = pickPhotos(todo, found, keywords);
    // Staff's own picks stay; empty slots get the suggestion.
    const sl = slotsRef.current;
    const used = new Set([sl.product, sl.label, sl.back].filter(Boolean));
    const take = (cur, p) => cur || (p && !used.has(p) ? (used.add(p), p) : '');
    const chosen = {product: take(sl.product, pick.product), label: take(sl.label, pick.label), back: take(sl.back, pick.back)};
    setSlots(chosen);
    // ABV printed on this product's own label photo (the maker's label) when the maker's page gave none.
    const onLabel = [chosen.back, chosen.label, chosen.product].map((u) => u && found[u]?.abv).find(Boolean);
    // Allergens and warnings printed on this product's own back label, when the maker's page had none.
    const warn = [chosen.back, chosen.label].map((u) => u && found[u]?.warnings).find(Boolean);
    if (warn) {
      const current = product?.metafields?.be_aware || '';
      setFields((fs) => fs.some((x) => x.id === 'mf:be_aware') || current === warn ? fs : [...fs, {
        id: 'mf:be_aware', label: 'Be aware', kind: 'metafield', key: 'be_aware', type: 'single_line_text_field', current, value: warn, raw: warn,
        note: 'Quoted from the label photo.', flagged: false, checked: !current,
      }]);
    }
    if (onLabel) {
      const current = product?.metafields?.abv || '';
      setFields((fs) => fs.some((x) => x.id === 'mf:abv') || current === onLabel.value ? fs : [...fs, {
        id: 'mf:abv', label: 'ABV', kind: 'metafield', key: 'abv', type: 'single_line_text_field', current, value: onLabel.value, raw: onLabel.value,
        note: `From the label photo: "${onLabel.quote.slice(0, 100)}"`, flagged: false, checked: !current,
      }]);
    }
    const notes = [];
    if (!pick.product) notes.push("Couldn't find a bottle photo. Pick one yourself.");
    else if (found[pick.product].photo !== 'upright') notes.push(`No straight-on bottle photo here, so the best one is picked (${found[pick.product].photo === 'tilted' ? 'it is tilted' : 'no label text to check it by'}). A retailer's page may have a straight shot: paste it as the brand page and generate again.`);
    if (err) notes.push(`Some photos couldn't be checked (${err}).`);
    setPhotoNote(notes.join(' '));
    setCheckingPhotos(false);
    return chosen;
  }

  async function images_call(body, token) {
    const res = await fetch(GENERATOR_URL.replace(/\/+$/, '') + '/images', {
      method: 'POST',
      headers: {'content-type': 'application/json', authorization: `Bearer ${token || await auth.idToken()}`},
      body: JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({status: 'error', message: `Photo cleanup answered ${res.status}`}));
    if (j.status !== 'success') throw new Error(j.message || 'Photo cleanup failed');
    return j;
  }

  // Starts (once) the cleanup of a picked photo and remembers it; a failed run is retried on the next call.
  function prep(kind, src) {
    const t = product?.title || '';
    const key = `${kind}|${src}`;
    if (!prepared.current[key]) {
      const alt = `${t} – ${{product: 'bottle photo', label: 'front label', back: 'back label'}[kind]}`;
      // A label close-up is cut out and squared like a back label.
      prepared.current[key] = (kind === 'product' ? cleanProduct(src, alt) : images_call({src, kind: kind === 'label' ? 'back' : kind, alt}))
        .then((r) => { setCleaned((c) => ({...c, [key]: r})); return r; })
        .catch((e) => { delete prepared.current[key]; setCleaned((c) => ({...c, [key]: {error: String(e.message || e)}})); throw e; });
    }
    return prepared.current[key];
  }

  // Cut out on Replicate, straighten + centre on white here in plain JS (no canvas in the sandbox; Shopify's CDN can't rotate), store it, then crop the label.
  async function cleanProduct(src, alt) {
    try {
      const c = await images_call({src, kind: 'cutout', alt});
      const st = await straightenFromUrl(c.url);
      const up = await upload(st.bytes, 'image/png', alt);
      const l = await images_call({src: up.url, kind: 'label'});
      const notes = [...(c.notes || []), ...(l.notes || [])];
      if (st.rotated) notes.unshift(`Straightened by ${Math.abs(st.rotated)}°.`);
      return {src, cutout: c.cutout, square: up.url, label: l.label, rotated: st.rotated, notes};
    } catch (e) {
      const r = await images_call({src, kind: 'product', alt});
      return {...r, notes: [`Couldn't straighten it (${String(e.message || e)}), so it's squared as is.`, ...(r.notes || [])]};
    }
  }

  async function upload(bytes, type, alt) {
    const res = await fetch(GENERATOR_URL.replace(/\/+$/, '') + '/upload?alt=' + encodeURIComponent(alt || ''), {
      method: 'POST',
      headers: {'content-type': type, authorization: `Bearer ${await auth.idToken()}`},
      body: bytes,
    });
    const j = await res.json().catch(() => ({status: 'error', message: `Upload answered ${res.status}`}));
    if (j.status !== 'success') throw new Error(j.message || 'Upload failed');
    return j;
  }

  useEffect(() => {
    if (step !== 'review') return;
    if (slots.product) prep('product', slots.product).catch(() => null);
    if (slots.label) prep('label', slots.label).catch(() => null);
    if (slots.back) prep('back', slots.back).catch(() => null);
  }, [step, slots.product, slots.label, slots.back]);

  async function cleanPhotos(sl) {
    const t = product?.title || '';
    const [p, l, b] = await Promise.all([
      sl.product ? prep('product', sl.product) : null,
      sl.label ? prep('label', sl.label) : null,
      sl.back ? prep('back', sl.back) : null,
    ]);
    const urls = [];
    const notes = [];
    // Same alt text as the migrated photos: the theme uses it for the thumbnail captions.
    if (p) { urls.push({src: p.square, alt: `${t} – bottle photo`}); notes.push(...(p.notes || [])); }
    // A real label close-up beats the crop from the bottle photo.
    if (l) { urls.push({src: l.square, alt: `${t} – front label`}); notes.push(...(l.notes || [])); }
    else if (p) urls.push({src: p.label, alt: `${t} – front label`});
    if (b) { urls.push({src: b.square, alt: `${t} – back label`}); notes.push(...(b.notes || [])); }
    return {urls: urls.filter((u) => u.src), notes};
  }

  async function save() {
    setError('');
    setStep('saving');
    try {
      let photos = {urls: [], notes: []};
      let sl = slots;
      if (checkingPhotos && checking.current) {
        setPhotoNote('Waiting for the photo check to finish, then saving the photos it picks…');
        sl = (await checking.current.catch(() => null)) || slots;
      }
      if (sl.product || sl.label || sl.back) {
        setPhotoNote('Finishing the photo cleanup (started when you picked them)…');
        photos = await cleanPhotos(sl);
        setPhotoNote(photos.notes.join(' · '));
      }
      const {save: vars, tags} = buildSave(productId, fields, photos.urls, product?.title || '', product?.metafields || {});
      const n = fields.filter((f) => f.checked).length + photos.urls.length;
      const d = await admin(SAVE_MUTATION, vars);
      const errs = d.productUpdate?.userErrors || [];
      if (errs.length) throw new Error(errs.map((e) => `${(e.field || []).join('.')}: ${e.message}`).join('; '));
      if (tags.length) {
        const t = await admin(TAGS_MUTATION, {id: productId, tags});
        if (t.tagsAdd.userErrors.length) throw new Error(t.tagsAdd.userErrors.map((e) => e.message).join('; '));
      }
      if (photos.urls.length && replacePhotos) {
        // Remove the old photos these replace (by their role in the alt text); the origin map stays.
        const roles = [...(sl.product ? ['bottle photo'] : []), ...(sl.product || sl.label ? ['front label'] : []), ...(sl.back ? ['back label'] : [])];
        const old = (product?.media?.nodes || []).filter((m) => m?.id && roles.some((r) => (m.alt || '').toLowerCase().includes(r))).map((m) => m.id);
        if (old.length) await admin(DETACH_MEDIA_MUTATION, {files: old.map((id) => ({id, referencesToRemove: [productId]}))}).catch(() => null);
      }
      if (photos.urls.length) {
        // Gallery order: bottle photo, front label, back label, others, origin map (also when only one photo is new).
        const m = await admin(MEDIA_QUERY, {id: productId}).catch(() => null);
        const moves = mediaMoves(m?.product?.media?.nodes || []);
        if (moves.length) await admin(REORDER_MUTATION, {id: productId, moves}).catch(() => null);
      }
      const base = GENERATOR_URL.replace(/\/+$/, '');
      const dispatch = async (body) => {
        try {
          await fetch(`${base}/photos`, {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${await auth.idToken()}`}, body: JSON.stringify({handle: product?.handle, ...body})});
        } catch { /* the 10-minute schedule picks it up through the photos-queue tag */ }
      };
      const ready = photoJob.status === 'ready';
      photoPoll.current++; // stop watching
      let addedPhotos = 0;
      if (ready) {
        // The photo set is already made: no second job.
        await admin(UNTAG_MUTATION, {id: productId, tags: ['photos-queue']}).catch(() => null);
        if (usePhotos) {
          setPhotoNote('Adding the photos…');
          await approve(productId);
          addedPhotos = Object.keys(photoJob.review.slots).length;
          // Origin typed in here: draw the map now; it waits in the Photo review box.
          const typed = fields.find((f) => f.id === 'mf:origin' && f.ask && f.checked);
          if (typed && !photoJob.review.slots.map) await dispatch({mode: 'maps'});
        }
      } else {
        // Not finished yet: start (again) from the saved product; the set appears in the Photo review box.
        await dispatch({});
      }
      setAddedPhotos(addedPhotos);
      setSaved(n);
      setStep('done');
    } catch (e) {
      setError(String(e.message || e));
      setStep('review');
    }
  }

  const toggle = (id, checked) => setFields(fields.map((f) => (f.id === id ? {...f, checked} : f)));
  const setValue = (id, value) => setFields(fields.map((f) => (f.id === id ? {...f, value, checked: f.ask ? Boolean(value.trim()) : f.checked, raw: f.kind !== 'metafield' ? f.raw : f.type.startsWith('list') ? originRaw(value) : value} : f)));
  const setSlot = (src, use) => setSlots((sl) => {
    const next = {product: sl.product === src ? '' : sl.product, label: sl.label === src ? '' : sl.label, back: sl.back === src ? '' : sl.back};
    if (use) next[use] = src;
    return next;
  });
  const preview = (kind, src, part, label) => {
    if (!src) return <s-stack key={kind + part} direction="block" gap="small-200"><s-text color="subdued">{label}: none</s-text></s-stack>;
    const r = cleaned[`${kind}|${src}`];
    return (
      <s-stack key={kind + part} direction="block" gap="small-200">
        {r?.[part] ? <s-image src={r[part]} alt={label} aspectRatio="1" objectFit="contain" borderRadius="base"></s-image> : null}
        <s-text color="subdued">{label}{!r ? ': cleaning…' : r.error ? `: failed (${r.error})` : part === 'square' && r.rotated ? ` (straightened ${Math.abs(r.rotated)}°)` : ''}</s-text>
        {part === 'square' && r?.notes?.some((n) => /Couldn't straighten/.test(n)) ? <s-text tone="warning">{r.notes.find((n) => /Couldn't straighten/.test(n))}</s-text> : null}
      </s-stack>
    );
  };
  const photoCount = (slots.product ? 2 : slots.label ? 1 : 0) + (slots.back ? 1 : 0);
  const tickedCount = fields.filter((f) => f.checked).length + photoCount;
  const warnings = result ? Object.entries(result.gates || {}).filter(([, v]) => /VERIFY|REJECT/i.test(String(v))) : [];

  let primary = null;
  if (step === 'form' && isNew && !productId) primary = <s-button slot="primary-action" variant="primary" disabled={!name.trim() || !newType} onClick={createThenGenerate}>Create draft and generate</s-button>;
  else if (step === 'form') primary = <s-button slot="primary-action" variant="primary" disabled={!name.trim()} onClick={() => generate()}>Generate</s-button>;
  if (step === 'generating') primary = <s-button slot="primary-action" variant="primary" loading>Generating…</s-button>;
  if (step === 'review' || step === 'saving') {
    const nPhotos = photoJob.status === 'ready' && usePhotos ? Object.keys(photoJob.review.slots).length : 0;
    const label = photoJob.status === 'making' ? `Save ${tickedCount} (photos still being made)`
      : nPhotos ? `Save ${tickedCount} and ${nPhotos} photo${nPhotos === 1 ? '' : 's'}` : `Save ${tickedCount} to product`;
    primary = <s-button slot="primary-action" variant="primary" loading={step === 'saving'} disabled={!tickedCount && !nPhotos} onClick={save}>{label}</s-button>;
  }
  if (step === 'done') primary = <s-button slot="primary-action" variant="primary" onClick={close}>Done</s-button>;

  return (
    <s-admin-action heading={isNew ? 'New product with generator' : 'Generate content'} loading={step === 'loading'}>
      <s-stack direction="block" gap="base">
        {error && <s-banner tone="critical" heading="Something went wrong">{error}</s-banner>}

        {(step === 'form' || step === 'generating') && (
          <s-stack direction="block" gap="base">
            <s-text>Researches this product and writes its description, tasting notes, story, details and photos. You review everything before it saves.</s-text>
            <s-text-field label="Product name (brand and name)" value={name} disabled={step === 'generating'} onInput={(e) => setName(e.currentTarget.value)}></s-text-field>
            <s-url-field label="Brand's product page (optional; check it's this exact product, or clear it)" value={url} disabled={step === 'generating'} onInput={(e) => setUrl(e.currentTarget.value)}></s-url-field>
            {isNew && !productId && (
              <s-stack direction="block" gap="base">
                <s-select label="Product type" value={newType} disabled={step === 'generating'} onChange={(e) => setNewType(e.currentTarget.value)}>
                  <s-option value="">Choose…</s-option>
                  {PRODUCT_TYPES.map((t) => <s-option key={t} value={t}>{t}</s-option>)}
                </s-select>
                <s-text-field label="Brand / vendor (optional)" value={newVendor} disabled={step === 'generating'} onInput={(e) => setNewVendor(e.currentTarget.value)}></s-text-field>
                <s-stack direction="inline" gap="base">
                  <s-text-field label="Price (optional)" value={newPrice} disabled={step === 'generating'} onInput={(e) => setNewPrice(e.currentTarget.value)}></s-text-field>
                  <s-text-field label="Barcode / UPC (optional)" value={newBarcode} disabled={step === 'generating'} onInput={(e) => setNewBarcode(e.currentTarget.value)}></s-text-field>
                </s-stack>
                <s-text color="subdued">The product is created as a draft, so it isn't on sale until you make it active.</s-text>
              </s-stack>
            )}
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
            {result && <s-text color="subdued">Be Aware check: {result.data?.Inventory_Restrictions ? `"${result.data.Inventory_Restrictions}" (quoted from the maker)` : (result.gates?.restrictions || "the maker states no allergen or warning, so none is saved")}</s-text>}
            {result && <s-text color="subdued">ABV check: {result.data?.product_abv_proof ? `${result.data.product_abv_proof}. ${result.field_notes?.abv_class || ""}` : (result.gates?.abv_class || "no figure from the maker, so no ABV is saved")}{product?.metafields?.abv && product.metafields.abv === result.data?.product_abv_proof ? " (same as the product already has)" : ""}</s-text>}
            {photoJob.status === 'making' && <s-text color="subdued">ABV on the bottle label: being read from the photos (it replaces the site's figure if the label shows a %).</s-text>}
            {photoJob.status === 'ready' && <s-text color="subdued">ABV on the bottle label: {photoJob.review.abv ? `${photoJob.review.abv.value} ("${photoJob.review.abv.quote}"), used` : "no % on the label photos, so the maker's site figure stands"}.</s-text>}
            {warnings.length > 0 && (
              <s-banner tone="warning" heading="Check these before saving">
                {warnings.map(([g, v]) => <s-paragraph key={g}>{g}: {String(v)}</s-paragraph>)}
              </s-banner>
            )}
            <s-box padding="small" border="base" borderRadius="base">
              <s-stack direction="block" gap="small">
                <s-heading>Photos</s-heading>
                {photoJob.status === 'making' && (
                  <s-stack direction="inline" gap="small" alignItems="center">
                    <s-spinner accessibilityLabel="Making photos"></s-spinner>
                    <s-text color="subdued">Making the standard photos from the maker's page: bottle on white, front label, back label (real photo only), origin map. About 1 to 2 minutes; they'll show here. You can check the text meanwhile.</s-text>
                  </s-stack>
                )}
                {photoJob.status === 'ready' && (
                  <s-stack direction="block" gap="small">
                    <s-grid gridTemplateColumns="repeat(5, 1fr)" gap="small">
                      {['bottle', 'front', 'back', 'map'].map((k) => (
                        <s-stack key={k} direction="block" gap="small-100">
                          {photoJob.review.slots[k] ? <s-image src={photoJob.review.slots[k].url} alt={SLOT_LABEL[k]} aspectRatio="1" objectFit="contain" borderRadius="base"></s-image> : null}
                          <s-text color="subdued">{photoJob.review.slots[k] ? SLOT_LABEL[k] : `No ${SLOT_LABEL[k].toLowerCase()}`}</s-text>
                        </s-stack>
                      ))}
                    </s-grid>
                    {photoJob.review.flags?.length > 0 && <s-text tone="warning">{photoJob.review.flags.join(' · ')}</s-text>}
                    {!photoJob.review.slots.map && fields.some((f) => f.id === 'mf:origin' && f.ask) && <s-text color="subdued">Type the origin above and the map is drawn after you save (it shows in the product's Photo review box).</s-text>}
                    <s-checkbox label="Add these photos to the product on Save (they replace the current bottle, label and back photos; only these are added)" checked={usePhotos} onChange={(e) => setUsePhotos(e.currentTarget.checked)}></s-checkbox>
                  </s-stack>
                )}
                {photoJob.status === 'off' && <s-text color="subdued">The photos couldn't be made here ({photoJob.why}). They'll be made after you save and wait in this product's Photo review box.</s-text>}
              </s-stack>
            </s-box>
            {!fields.length && <s-text>Nothing new: everything the generator found matches what's already on the product.</s-text>}
            {fields.length > 0 && <s-text color="subdued">Ticked fields will be saved. Fields that already have content are unticked; tick them to replace.</s-text>}
            {fields.map((f) => (
              <s-box key={f.id} padding="small" border="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  {f.locked ? <s-text type="strong">✓ {f.label}</s-text> : <s-checkbox label={f.label + (f.current ? ' (replaces current)' : '')} checked={f.checked} onChange={(e) => toggle(f.id, e.currentTarget.checked)}></s-checkbox>}
                  {f.kind === 'description' || f.type === 'multi_line_text_field'
                    ? <s-text-area label="New" labelAccessibilityVisibility="exclusive" rows={f.kind === 'description' ? 6 : 3} value={f.value} onInput={(e) => setValue(f.id, e.currentTarget.value)}></s-text-area>
                    : (f.kind === 'metafield' && (!f.type.startsWith('list') || f.ask))
                      ? <s-text-field label="New" labelAccessibilityVisibility="exclusive" value={f.value} onInput={(e) => setValue(f.id, e.currentTarget.value)}></s-text-field>
                      : f.kind === 'compose' ? null : <s-text>{f.value}</s-text>}
                  {f.current && <s-text color="subdued">Current: {String(f.current).slice(0, 300)}</s-text>}
                  {f.note && <s-text tone={f.flagged ? 'warning' : 'neutral'} color={f.flagged ? undefined : 'subdued'}>{f.flagged ? '⚠ ' : ''}{f.note}</s-text>}
                </s-stack>
              </s-box>
            ))}
            {images.length > 0 && (
              <s-stack direction="block" gap="small">
                <s-heading>Photos</s-heading>
                <s-text color="subdued">The straight-on bottle photo, a front-label close-up (when one shows this product's name) and the back label are picked for you; change them if needed. They're cut out, squared on white and a front-label close-up is made, shown under "What Save adds". New photos go first: product, label, back.</s-text>
                <s-grid gridTemplateColumns="repeat(3, 1fr)" gap="small">
                  {images.map((src) => (
                    <s-stack key={src} direction="block" gap="small-200">
                      <s-image src={src} alt="" aspectRatio="1" objectFit="contain" borderRadius="base"></s-image>
                      <s-select label="Use as" value={slots.product === src ? 'product' : slots.label === src ? 'label' : slots.back === src ? 'back' : ''} onChange={(e) => setSlot(src, e.currentTarget.value)}>
                        <s-option value="">Don't use</s-option>
                        <s-option value="product">Product shot</s-option>
                        <s-option value="label">Front label</s-option>
                        <s-option value="back">Back label</s-option>
                      </s-select>
                      {hints[src] && <s-text color="subdued">{HINT_TEXT[hints[src].photo] || ''}{hints[src].photo === 'tilted' && hints[src].angle != null ? ` (${Math.round(Math.abs(hints[src].angle))}°)` : ''}</s-text>}
                    </s-stack>
                  ))}
                </s-grid>
                {(slots.product || slots.label || slots.back) && (
                  <s-stack direction="block" gap="small-200">
                    <s-heading>What Save adds</s-heading>
                    <s-grid gridTemplateColumns="repeat(3, 1fr)" gap="small">
                      {preview('product', slots.product, 'square', 'Product shot')}
                      {slots.label ? preview('label', slots.label, 'square', 'Front label') : preview('product', slots.product, 'label', 'Front label')}
                      {preview('back', slots.back, 'square', 'Back label')}
                    </s-grid>
                  </s-stack>
                )}
                {(slots.product || slots.label || slots.back) && (
                  <s-checkbox label="Replace the current bottle, label and back photos (the origin map stays)" checked={replacePhotos} onChange={(e) => setReplacePhotos(e.currentTarget.checked)}></s-checkbox>
                )}
                {photoNote && <s-text color="subdued">{photoNote}</s-text>}
              </s-stack>
            )}
          </s-stack>
        )}

        {step === 'done' && (
          <s-banner tone="success" heading="Saved">
            {saved} item{saved === 1 ? '' : 's'} saved to this product. {isNew ? 'It is a draft: add stock and make it active when ready.' : 'Refresh the page to see them.'} {addedPhotos ? `${addedPhotos} standard photos added.` : "The standard photos will be in this product's Photo review box in a few minutes."}
            {isNew && productId ? <s-link href={`shopify://admin/products/${productId.split('/').pop()}`}>Open the new product</s-link> : null}
          </s-banner>
        )}
      </s-stack>
      {primary}
      <s-button slot="secondary-actions" onClick={close}>{step === 'done' ? 'Close' : 'Cancel'}</s-button>
    </s-admin-action>
  );
}
