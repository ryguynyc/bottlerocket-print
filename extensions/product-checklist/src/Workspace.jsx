import {useEffect, useState} from 'preact/hooks';
import {ITEMS, SCORED, STEPS, brandKey, checksOf, httpsUrl, newId, scoreOf, youtube} from './data.js';
import {change, fileUrls, loadWorkspace, setField, setStatus, uploadFile} from './api.js';

/** Everything about one product, and the place to add what is missing. */
export function Workspace({id, row, shop, soldSince, siblings, twin, onBack, onProduct, onBrand}) {
  const [product, setProduct] = useState(null);
  const [ws, setWs] = useState(/** @type {any} */ ({}));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    loadWorkspace(id).then((d) => { setProduct(d.product); setWs(d.ws); onProduct(d.product); }).catch((e) => setErr(String(e.message || e)));
  }, []);

  /** Runs one save; `name` marks the button that spins. Returns true when it worked. */
  async function save(name, fn, done = 'Saved') {
    setBusy(name); setErr('');
    try { await fn(); shopify.toast.show(done); return true; } catch (e) { setErr(String(e.message || e)); return false; } finally { setBusy(''); }
  }
  const field = (key, prop, type) => (value) => save(prop, async () => {
    await setField(id, key, type, value);
    const next = {...product, [prop]: value};
    setProduct(next); onProduct(next);
  });
  const edit = (name, fn, done) => save(name, async () => setWs(await change(id, 'brdry', 'workspace', (cur) => fn(cur || {}))), done);

  const heading = product?.title || row?.title || 'Product';
  // In the page itself, not the title bar, so the way back is always there.
  const back = <s-box paddingBlockEnd="base"><s-button icon="arrow-left" onClick={onBack}>All products</s-button></s-box>;
  if (!product || !shop) {
    return <s-page heading={heading}>{back}{err ? <s-banner tone="critical">{err}</s-banner> : <s-spinner accessibilityLabel="Loading"></s-spinner>}</s-page>;
  }

  const bKey = brandKey(product.vendor);
  const brand = shop.brands[bKey] || {};
  const brandField = (prop) => (value) => save(prop, async () => onBrand(bKey, await change(shop.id, '$app:brand', bKey, (cur) => ({...cur, name: product.vendor, [prop]: value}))));
  const checks = checksOf(product, brand);
  const photos = ITEMS.filter((i) => ['bottle', 'front', 'back', 'map'].includes(i.key));
  const shared = siblings > 1 ? `Shared by all ${product.vendor} products (${siblings}).` : `Shared by every ${product.vendor} product.`;
  const productNo = id.split('/').pop();

  return (
    <s-page heading={heading}>
      {back}
      <s-button slot="secondary-actions" href={`shopify:admin/products/${productNo}`}>Open in Shopify</s-button>
      {err && <s-banner tone="critical">{err}</s-banner>}

      <s-section heading="Videos">
        <s-stack direction="block" gap="large">
          <VideoField label="Short product video" help="30 to 45 seconds: show it, pour it, say who it is for." value={product.short} busy={busy === 'short'} onSave={field('short_video', 'short', 'url')} />
          <s-divider></s-divider>
          <VideoField label="Vlog with the brand" help={`You and the brand tell their story. ${shared}`} value={brand.vlog} busy={busy === 'vlog'} onSave={brandField('vlog')} />
          <s-divider></s-divider>
          <MoreVideos list={ws.more || []} busy={busy === 'more'} edit={(fn) => edit('more', fn)} />
        </s-stack>
      </s-section>

      <s-section heading="Stories and words">
        <s-stack direction="block" gap="large">
          <TextRow label="Product story" help="Shows on the product page." value={product.story} rows={5} busy={busy === 'story'} onSave={field('story', 'story', 'multi_line_text_field')} />
          <s-divider></s-divider>
          <TextRow label="Brand story" help={`Who they are and why they started. ${shared}`} value={brand.story} rows={5} busy={busy === 'brandStory'} onSave={(v) => save('brandStory', async () => onBrand(bKey, await change(shop.id, '$app:brand', bKey, (cur) => ({...cur, name: product.vendor, story: v}))))} />
          <s-divider></s-divider>
          <TextRow label="Press quote" help="Shows on the product page. Copy it word for word, and end with who said it." value={product.quote} rows={3} busy={busy === 'quote'} onSave={field('press_quote', 'quote', 'multi_line_text_field')} />
          <LinkRow label="Press article link" help="Where the quote comes from." value={product.press} busy={busy === 'press'} onSave={field('press', 'press', 'url')} />
          <s-divider></s-divider>
          <LinkRow label="Recipe link" help="Shows on the product page." value={product.recipe} busy={busy === 'recipe'} onSave={field('recipes', 'recipe', 'url')} />
        </s-stack>
      </s-section>

      <Files list={ws.files || []} title={product.title} busy={busy === 'files'} edit={(fn, done) => edit('files', fn, done)} save={save} />

      <s-section slot="aside" heading={`${scoreOf(checks)} of ${SCORED.length} done`}>
        <s-stack direction="block" gap="small">
          {product.image && <s-image src={product.image} alt={product.title} aspectRatio="1" objectFit="contain"></s-image>}
          <s-text>{row?.sold?.[0] ? `${row.sold[0]} sold in ${row.sold[1]} order${row.sold[1] === 1 ? '' : 's'}` : 'None sold yet'}{soldSince ? ` since ${new Date(soldSince).toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'America/New_York'})}` : ''}</s-text>
          <s-text color="subdued">{`${product.totalInventory} in stock`}</s-text>
          <s-divider></s-divider>
          {photos.map((i) => (
            <s-stack key={i.key} direction="inline" gap="small-200" alignItems="center">
              <s-icon type={checks[i.key] ? 'check-circle-filled' : 'circle-dashed'} tone={checks[i.key] ? 'success' : 'neutral'}></s-icon>
              <s-text>{i.label}</s-text>
            </s-stack>
          ))}
          <s-text color="subdued">Add or change these in Shopify, on the product's own page.</s-text>
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Video progress">
        <s-stack direction="block" gap="small-200">
          {STEPS.map(([k, label]) => (
            <s-checkbox key={k} label={label} checked={Boolean(ws.steps?.[k])} disabled={busy === 'steps'}
              onChange={(e) => { const on = e.currentTarget.checked; edit('steps', (cur) => ({...cur, steps: {...cur.steps, [k]: on}})); }}></s-checkbox>
          ))}
        </s-stack>
      </s-section>

      <Notes list={ws.notes || []} busy={busy === 'notes'} edit={(fn) => edit('notes', fn)} />

      <Carry product={product} twin={twin} busy={busy === 'status'} onSet={(status, done) => save('status', async () => {
        await setStatus(id, status);
        const next = {...product, status};
        setProduct(next); onProduct(next);
      }, done)} />
    </s-page>
  );
}

function Head({label, help, done}) {
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      <s-icon type={done ? 'check-circle-filled' : 'circle-dashed'} tone={done ? 'success' : 'neutral'}></s-icon>
      <s-box><s-text type="strong">{label}</s-text><s-paragraph color="subdued">{help}</s-paragraph></s-box>
    </s-stack>
  );
}

function VideoCard({url, label = ''}) {
  const v = youtube(url);
  return (
    <s-stack direction="inline" gap="small" alignItems="center">
      {v && <s-box inlineSize="120px"><s-image src={`https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`} alt="" aspectRatio="16/9" objectFit="cover" borderRadius="base"></s-image></s-box>}
      <s-link href={url} target="_blank">{label || 'Watch'}</s-link>
    </s-stack>
  );
}

/** A box to paste a link in, with its own check. `clean` returns the tidy link or ''. */
function Paste({label, placeholder, clean, wrong, busy, onSave, start = '', onCancel = undefined}) {
  const [text, setText] = useState(start);
  const [bad, setBad] = useState('');
  async function add() {
    const url = clean(text);
    if (!url) { setBad(wrong); return; }
    if (await onSave(url)) { setText(''); onCancel?.(); }
  }
  return (
    <s-grid gridTemplateColumns={onCancel ? '1fr auto auto' : '1fr auto'} gap="small" alignItems="start">
      <s-url-field label={label} labelAccessibilityVisibility="exclusive" placeholder={placeholder} value={text} error={bad || undefined} onInput={(e) => { setText(e.currentTarget.value); setBad(''); }}></s-url-field>
      <s-button variant="primary" loading={busy} onClick={add}>Save</s-button>
      {onCancel && <s-button onClick={onCancel}>Cancel</s-button>}
    </s-grid>
  );
}

const ytClean = (t) => youtube(t)?.url || '';
const YT_WRONG = 'That is not a link to a YouTube video. Copy it from the Share button on the video.';

function VideoField({label, help, value, busy, onSave}) {
  const [editing, setEditing] = useState(false);
  return (
    <s-stack direction="block" gap="small">
      <Head label={label} help={help} done={Boolean(value)} />
      {value && !editing ? (
        <s-stack direction="inline" gap="small" alignItems="center">
          <VideoCard url={value} />
          <s-button onClick={() => setEditing(true)}>Change</s-button>
          <s-button variant="tertiary" tone="critical" loading={busy} onClick={() => onSave('')}>Remove</s-button>
        </s-stack>
      ) : <Paste label={label} placeholder="Paste YouTube link" clean={ytClean} wrong={YT_WRONG} busy={busy} onSave={onSave} onCancel={editing ? () => setEditing(false) : undefined} />}
    </s-stack>
  );
}

function MoreVideos({list, busy, edit}) {
  const [label, setLabel] = useState('');
  return (
    <s-stack direction="block" gap="small">
      <Head label="More videos" help="Tastings, recipes, interviews. Add as many as you like." done={list.length > 0} />
      {list.map((v) => (
        <s-stack key={v.id} direction="inline" gap="small" alignItems="center">
          <VideoCard url={v.url} label={v.label} />
          <s-button variant="tertiary" tone="critical" disabled={busy} onClick={() => edit((cur) => ({...cur, more: (cur.more || []).filter((x) => x.id !== v.id)}))}>Remove</s-button>
        </s-stack>
      ))}
      <s-text-field label="What is it?" placeholder="Tasting with the founder" value={label} onInput={(e) => setLabel(e.currentTarget.value)}></s-text-field>
      <Paste label="Video link" placeholder="Paste a video link" clean={(t) => ytClean(t) || httpsUrl(t)} wrong="Paste the whole link, starting with https://" busy={busy}
        onSave={async (url) => { const ok = await edit((cur) => ({...cur, more: [...(cur.more || []), {id: newId(), url, label: label.trim()}]})); if (ok) setLabel(''); return ok; }} />
    </s-stack>
  );
}

function TextRow({label, help, value, rows, busy, onSave}) {
  const [text, setText] = useState(null); // null = not editing
  return (
    <s-stack direction="block" gap="small">
      <Head label={label} help={help} done={Boolean(value)} />
      {text === null ? (
        <>
          {value && <s-paragraph>{value}</s-paragraph>}
          <s-box><s-button onClick={() => setText(value || '')}>{value ? 'Edit' : 'Write'}</s-button></s-box>
        </>
      ) : (
        <>
          <s-text-area label={label} labelAccessibilityVisibility="exclusive" rows={rows} value={text} onInput={(e) => setText(e.currentTarget.value)}></s-text-area>
          <s-stack direction="inline" gap="small-200">
            <s-button variant="primary" loading={busy} disabled={text.trim() === (value || '')} onClick={async () => { if (await onSave(text.trim())) setText(null); }}>Save</s-button>
            <s-button onClick={() => setText(null)}>Cancel</s-button>
          </s-stack>
        </>
      )}
    </s-stack>
  );
}

function LinkRow({label, help, value, busy, onSave}) {
  const [editing, setEditing] = useState(false);
  return (
    <s-stack direction="block" gap="small">
      <Head label={label} help={help} done={Boolean(value)} />
      {value && !editing ? (
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-link href={value} target="_blank">{value.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)}</s-link>
          <s-button onClick={() => setEditing(true)}>Change</s-button>
          <s-button variant="tertiary" tone="critical" loading={busy} onClick={() => onSave('')}>Remove</s-button>
        </s-stack>
      ) : <Paste label={label} placeholder="Paste a link" start={editing ? value : ''} clean={httpsUrl} wrong="Paste the whole link, starting with https://" busy={busy} onSave={onSave} onCancel={editing ? () => setEditing(false) : undefined} />}
    </s-stack>
  );
}

function Files({list, title, busy, edit, save}) {
  const [urls, setUrls] = useState({});
  const [up, setUp] = useState(false);
  const ids = list.map((f) => f.fileId).join();
  useEffect(() => {
    let live = true;
    const want = ids ? ids.split(',') : [];
    const look = (tries) => fileUrls(want).then((u) => {
      if (!live) return;
      setUrls(u);
      if (tries && want.some((i) => u[i] === '')) setTimeout(() => live && look(tries - 1), 3000);
    }).catch(() => null);
    look(5);
    return () => { live = false; };
  }, [ids]);

  async function add(files) {
    setUp(true);
    for (const f of files) {
      let made;
      const ok = await save('upload', async () => { made = await uploadFile(f, `${title} – workspace: ${f.name}`); }, `${f.name} uploaded`);
      if (!ok) break;
      if (!(await edit((cur) => ({...cur, files: [...(cur.files || []), {id: newId(), ...made}]}), 'Saved'))) break;
    }
    setUp(false);
  }
  return (
    <s-section heading="Photos and files">
      <s-stack direction="block" gap="base">
        <s-paragraph color="subdued">Lifestyle photos, cocktail shots, brand press kits. They are kept here for your team and do not show on the website.</s-paragraph>
        {list.length > 0 && (
          <s-grid gridTemplateColumns="repeat(auto-fill, minmax(140px, 1fr))" gap="base">
            {list.map((f) => (
              <s-stack key={f.id} direction="block" gap="small-200">
                {f.kind === 'IMAGE' && urls[f.fileId] ? <s-image src={urls[f.fileId]} alt={f.name} aspectRatio="1" objectFit="contain" borderRadius="base"></s-image> : <s-icon type="note"></s-icon>}
                {urls[f.fileId] ? <s-link href={urls[f.fileId]} target="_blank">{f.name}</s-link> : <s-text>{f.name}</s-text>}
                <s-button variant="tertiary" tone="critical" disabled={busy} onClick={() => edit((cur) => ({...cur, files: (cur.files || []).filter((x) => x.id !== f.id)}), 'Taken off this page. The file is still in Shopify Files.')}>Remove</s-button>
              </s-stack>
            ))}
          </s-grid>
        )}
        {up ? <s-spinner accessibilityLabel="Uploading"></s-spinner> : (
          <s-drop-zone label="Add photos or PDFs" accessibilityLabel="Add photos or PDFs" accept="image/jpeg,image/png,image/webp,image/gif,image/heic,application/pdf" multiple
            onChange={(e) => { const files = [...(e.currentTarget.files || [])]; if (files.length) add(files); }}></s-drop-zone>
        )}
      </s-stack>
    </s-section>
  );
}

function Notes({list, busy, edit}) {
  const [text, setText] = useState('');
  const [who, setWho] = useState('');
  const put = (fn) => edit((cur) => ({...cur, notes: fn(cur.notes || [])}));
  return (
    <s-section slot="aside" heading="To do and notes">
      <s-stack direction="block" gap="small">
        {list.map((n) => (
          <s-grid key={n.id} gridTemplateColumns="1fr auto" gap="small-200" alignItems="start">
            <s-checkbox label={n.text} details={n.who || undefined} checked={Boolean(n.done)} disabled={busy}
              onChange={(e) => { const done = e.currentTarget.checked; put((all) => all.map((x) => (x.id === n.id ? {...x, done} : x))); }}></s-checkbox>
            <s-button variant="tertiary" icon="x" accessibilityLabel={`Delete: ${n.text}`} disabled={busy} onClick={() => put((all) => all.filter((x) => x.id !== n.id))}></s-button>
          </s-grid>
        ))}
        <s-text-area label="Note, idea or task" rows={2} value={text} onInput={(e) => setText(e.currentTarget.value)}></s-text-area>
        <s-text-field label="Who is doing it (optional)" value={who} onInput={(e) => setWho(e.currentTarget.value)}></s-text-field>
        <s-box><s-button loading={busy} disabled={!text.trim()} onClick={async () => {
          if (await put((all) => [...all, {id: newId(), text: text.trim(), who: who.trim(), done: false}])) { setText(''); setWho(''); }
        }}>Add</s-button></s-box>
      </s-stack>
    </s-section>
  );
}

function Carry({product, twin, busy, onSet}) {
  const [sure, setSure] = useState(false);
  const act = async (status, done) => { if (await onSet(status, done)) setSure(false); };
  if (product.status === 'ARCHIVED') {
    return (
      <s-section slot="aside" heading="No longer carried">
        <s-stack direction="block" gap="small">
          <s-paragraph>Bringing it back puts it on sale again with everything it had.</s-paragraph>
          {twin && <s-banner tone="warning">You already sell a product with this exact name. This looks like an old copy.</s-banner>}
          {sure ? (
            <s-stack direction="inline" gap="small-200">
              <s-button variant="primary" loading={busy} onClick={() => act('ACTIVE', 'Back on sale')}>Yes, put it on sale</s-button>
              <s-button onClick={() => setSure(false)}>Cancel</s-button>
            </s-stack>
          ) : <s-box><s-button onClick={() => setSure(true)}>Bring back</s-button></s-box>}
        </s-stack>
      </s-section>
    );
  }
  return (
    <s-section slot="aside" heading="Stop carrying this?">
      <s-stack direction="block" gap="small">
        <s-paragraph>It comes off the website and moves to No longer carried. Nothing is deleted.</s-paragraph>
        {product.totalInventory > 0 && sure && <s-banner tone="warning">{`Shopify still shows ${product.totalInventory} in stock.`}</s-banner>}
        {sure ? (
          <s-stack direction="inline" gap="small-200">
            <s-button variant="primary" tone="critical" loading={busy} onClick={() => act('ARCHIVED', 'Moved to No longer carried')}>Yes, move it</s-button>
            <s-button onClick={() => setSure(false)}>Cancel</s-button>
          </s-stack>
        ) : <s-box><s-button onClick={() => setSure(true)}>Move to No longer carried</s-button></s-box>}
      </s-stack>
    </s-section>
  );
}
