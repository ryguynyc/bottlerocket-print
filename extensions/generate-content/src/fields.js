// Turns a dry-generate result into reviewable fields, and the chosen fields into
// one Admin GraphQL productUpdate (+ tagsAdd). Pure functions: tested in test/.

const oneLine = (v) => String(v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
const multi = (v) => String(v ?? '').replace(/\r\n?/g, '\n').trim();
const isUrl = (v) => /^https?:\/\/\S+$/i.test(String(v || '').trim());
const firstUrl = (v) => (String(v || '').match(/https?:\/\/[^\s)"'<>]+/) || [])[0] || '';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function descriptionToHtml(text) {
  const paras = multi(text).split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  if (!paras.length) return '';
  return `<div class="br-desc">\n${paras.map((p) => `<p>${esc(p)}</p>`).join('\n')}\n</div>`;
}

export function htmlToText(html) {
  return String(html || '').replace(/<\/(p|li|h\d|div)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/\n{2,}/g, '\n').trim();
}

// Engine tag suggestions -> the store's tags. Moods become mood:<slug> (the mood collections key off
// these); diet words become plain tags + brdry.diet; the first origin becomes country:<name>.
const MOOD_MAP = {
  'bitter is better': 'bitter-is-better', classic: 'classic', luxury: 'luxurious', luxurious: 'luxurious',
  hosting: 'social', social: 'social', session: 'day-drinking', 'day drinking': 'day-drinking',
  botanical: 'botanical', calming: 'calming', celebratory: 'celebratory', 'genius with food': 'genius-with-food',
  'low sugar': 'low-sugar', spicy: 'spicy', uplifting: 'uplifting', 'something different': 'something-different',
};
const DIET_MAP = { vegan: 'Vegan', 'gluten-free': 'Gluten-Free', 'gluten free': 'Gluten-Free', organic: 'Organic' };
const COUNTRY_FIX = { 'u.s.a.': 'United States', usa: 'United States', 'u.s.': 'United States', 'united states of america': 'United States', 'u.k.': 'United Kingdom', uk: 'United Kingdom', england: 'United Kingdom' };

export function mapTags(suggested, country) {
  const tags = [], diet = [];
  for (const raw of suggested || []) {
    const k = oneLine(raw).toLowerCase();
    if (MOOD_MAP[k]) tags.push(`mood:${MOOD_MAP[k]}`);
    else if (DIET_MAP[k]) { tags.push(DIET_MAP[k]); diet.push(DIET_MAP[k]); }
  }
  const c = oneLine(country);
  if (c) tags.push(`country:${COUNTRY_FIX[c.toLowerCase()] || c}`);
  return { tags: [...new Set(tags)], diet: [...new Set(diet)] };
}

/**
 * Category tag the store's collections, labels and colours rely on: Red / White / Rose / Sparkling for
 * wines (guessed from the colour words, so it's shown for checking), Ready-To-Drink for RTDs.
 * Returns '' when the product already has one or the type needs none.
 */
const WINE_TAGS = ['red', 'white', 'rose', 'rosé', 'sparkling'];
export function styleTag(productType = '', tags = [], text = '', fizzText = '') {
  const have = new Set(tags.map((t) => t.toLowerCase()));
  const type = productType.toLowerCase();
  if (type === 'ready-to-drink') return have.has('ready-to-drink') ? '' : 'Ready-To-Drink';
  if (!/^wine( proxy)?$/.test(type) || WINE_TAGS.some((t) => have.has(t))) return '';
  const t = text.toLowerCase();
  // Sparkling first: the store tags sparkling rosés and whites "Sparkling" (Cash Back rate, Sparkling collection).
  if (/sparkling|\bbrut\b|\bfizz|prosecco|\bcava\b|champagne|p[eé]tillant|spumante|carbonated|\bbubbles\b/.test(`${t} ${fizzText.toLowerCase()}`)) return 'Sparkling';
  if (/\bros[eé]\b|pink|salmon|blush/.test(t)) return 'Rose';
  if (/\bred\b|ruby|garnet|purple|crimson|plum colou?r/.test(t)) return 'Red';
  if (/sparkling|\bbrut\b|fizz|bubbl|prosecco|cava|champagne|spritz/.test(t)) return 'Sparkling';
  if (/white|straw|gold|yellow|lemon|pale|clear|amber/.test(t)) return 'White';
  return '';
}

/** brdry.palette (category colour key used by the theme, labels and origin maps), same rule as the rest of the store. */
export function paletteFor(productType = '', tags = [], title = '') {
  const type = productType.toLowerCase();
  const have = new Set(tags.map((t) => t.toLowerCase()));
  if (/^wine( proxy)?$/.test(type)) {
    if (have.has('rose') || have.has('rosé') || /ros[eé]/i.test(title)) return 'rose';
    return have.has('red') ? 'red_wine' : 'white_wine';
  }
  return { spirits: 'spirits', beer: 'beer', tea: 'tea_kombucha', kombucha: 'tea_kombucha', 'tea & kombucha': 'tea_kombucha',
    'ready-to-drink': 'rtd', mixers: 'rtd', 'bitters & syrups': 'rtd' }[type] || '';
}

/**
 * The product description in the format the migrated products use (div.br-desc): made from, origin,
 * style line, diet, a stats line, the tasting notes list, the story, then be-aware. The theme shows
 * the brdry.* fields itself and hides this block when the story matches, so it mainly serves search,
 * POS, Google and other channels.
 */
export function composeDescription(v) {
  const p = (t) => (oneLine(t) ? `<p>${esc(oneLine(t))}</p>` : '');
  let origin = [];
  try { origin = Array.isArray(v.origin) ? v.origin : JSON.parse(v.origin || '[]'); } catch { origin = []; }
  const stats = [['ABV', v.abv], ['Sugar Content', v.sugar], ['Calories', v.calories], ['Caffeine', v.caffeine], ['Function', v.function]]
    .filter(([, x]) => oneLine(x)).map(([k, x]) => `${k} ${oneLine(x)}`).join(' ');
  const notes = [['Eyes', v.eyes], ['Nose', v.nose], ['Mouth', v.mouth], ['Key Ingredients', v.key_ingredients], ['Production Method', v.production_method]]
    .filter(([, x]) => oneLine(x)).map(([k, x]) => `<li>\n<strong>${k}:</strong> ${esc(oneLine(x))}</li>`);
  const parts = [p(v.made_from), p(origin.join('  ')), p(v.style_line), p(v.diet), stats ? `<p>${esc(stats)}</p>` : '',
    notes.length ? `<ul class="br-notes">\n${notes.join('\n')}\n</ul>` : '',
    oneLine(v.story) ? `<h3>Product Story</h3>\n${multi(v.story).split(/\n+/).map(p).join('\n')}` : '',
    p(v.be_aware)].filter(Boolean);
  return parts.length ? `<div class="br-desc">\n${parts.join('\n')}\n</div>` : '';
}

// [metafield key, label, Shopify type, generator data key, generator compose key (for notes)]
const METAFIELDS = [
  ['made_from', 'Made from', 'single_line_text_field', 'inventory_made_from', 'made_from'],
  ['abv', 'ABV', 'single_line_text_field', 'product_abv_proof', 'abv_class'],
  ['calories', 'Calories', 'single_line_text_field', 'product_calories', 'calories'],
  ['sugar', 'Sugar', 'single_line_text_field', 'product_sugar_content', 'sugar'],
  ['caffeine', 'Caffeine', 'single_line_text_field', 'product_caffeine', 'caffeine'],
  ['function', 'Product function', 'single_line_text_field', 'product_function', 'functional_effects'],
  ['be_aware', 'Be aware', 'single_line_text_field', 'Inventory_Restrictions', 'restrictions'],
  ['eyes', 'Eyes', 'single_line_text_field', 'eyes', 'eyes'],
  ['nose', 'Nose', 'single_line_text_field', 'nose', 'nose'],
  ['mouth', 'Mouth', 'single_line_text_field', 'mouth', 'mouth'],
  ['key_ingredients', 'Key ingredients', 'multi_line_text_field', 'product_Identity_key_ingredients', 'key_ingredients'],
  ['production_method', 'Production method', 'single_line_text_field', 'product_Identity_production_method', 'production_method'],
  ['story', 'Product story', 'multi_line_text_field', 'product_Story', 'story'],
  ['serve', 'Serve', 'single_line_text_field', 'product_Serve', 'serve'],
  ['closest_analog', 'Closest analog', 'single_line_text_field', 'product_Closest_Analog', 'closest_analog'],
  ['pairings', 'Pairings', 'multi_line_text_field', 'Inventory_Pairings', 'pairings'],
  ['press_quote', 'Press quote', 'multi_line_text_field', 'product_Press', 'press'],
];

const FLAG = /VERIFY|REJECT|incomplete|failed|drift|unverified/i;

/** Gate messages that mention a field, so the review screen can flag it. */
function gateFor(gates, names) {
  const hits = [];
  for (const [g, msg] of Object.entries(gates || {})) {
    const text = `${g} ${msg}`;
    if (!FLAG.test(String(msg))) continue;
    if (names.some((n) => n && new RegExp(`\\b${n.replace(/_/g, '[_ ]')}\\b`, 'i').test(text))) hits.push(`${g}: ${msg}`);
  }
  return hits.join(' · ');
}

/**
 * product: { descriptionHtml, seo:{title,description}, tags:[], metafields:{key:value} }
 * result: dry-generate JSON
 * Returns [{id, label, kind, current, value, note, flagged, checked, ...}]
 */
export function buildFields(product, result) {
  const d = result?.data || {};
  const notes = result?.field_notes || {};
  const gates = result?.gates || {};
  const mf = product?.metafields || {};
  const out = [];
  const push = (f) => {
    if (!f.value || (Array.isArray(f.value) && !f.value.length)) return;
    const empty = !f.current || (Array.isArray(f.current) && !f.current.length);
    const same = JSON.stringify(f.current) === JSON.stringify(f.value);
    if (same) return;
    f.flagged = Boolean(f.note && FLAG.test(f.note));
    f.checked = empty && !f.flagged;
    out.push(f);
  };

  // The engine's "description" is the five-part style line (color, sweetness, body, two flavors),
  // which the store keeps in brdry.style_line. The product description itself is rebuilt from the
  // fields on save, in the same br-desc format as the migrated products (see composeDescription).
  push({
    id: 'mf:style_line', label: 'Style line', kind: 'metafield', key: 'style_line', type: 'single_line_text_field',
    current: mf.style_line || '', value: oneLine(d.description), raw: oneLine(d.description),
    note: [notes.description, gateFor(gates, ['description'])].filter(Boolean).join(' · '),
  });

  const [seoTitle = '', ...seoRest] = String(d.product_SEO || '').split(/\r\n?|\n/);
  const seoDesc = seoRest.join(' ').trim();
  if (seoTitle || seoDesc) {
    push({
      id: 'seo', label: 'SEO title and description', kind: 'seo',
      current: [product?.seo?.title, product?.seo?.description].filter(Boolean).join(' / '),
      value: [oneLine(seoTitle), oneLine(seoDesc)].filter(Boolean).join(' / '),
      seoTitle: oneLine(seoTitle).slice(0, 70), seoDescription: oneLine(seoDesc).slice(0, 320),
      note: gateFor(gates, ['seo']),
    });
  }

  const origin = [d.country, d.state_province, d.region, d.sub_region].map(oneLine).filter(Boolean);
  let curOrigin = [];
  try { curOrigin = mf.origin ? JSON.parse(mf.origin) : []; } catch { curOrigin = []; }
  push({
    id: 'mf:origin', label: 'Origin', kind: 'metafield', key: 'origin', type: 'list.single_line_text_field',
    current: curOrigin.join(' > '), value: origin.join(' > '), raw: JSON.stringify(origin),
    note: [notes.country, gateFor(gates, ['country', 'origin', 'region'])].filter(Boolean).join(' · '),
  });

  if (!origin.length && !curOrigin.length) {
    // No country from the maker: ask for it, since the origin map and the country tag come from it.
    out.push({ id: 'mf:origin', label: 'Origin (country, then region): the maker page doesn\'t say, please type it', kind: 'metafield', key: 'origin', type: 'list.single_line_text_field',
      current: '', value: '', raw: '[]', note: 'Needed for the origin map and the country tag. Example: United States > California', flagged: true, checked: false, ask: true });
  }

  for (const [key, label, type, dataKey, cKey] of METAFIELDS) {
    const v = type === 'single_line_text_field' ? oneLine(d[dataKey]) : multi(d[dataKey]);
    push({
      id: `mf:${key}`, label, kind: 'metafield', key, type,
      current: mf[key] || '', value: v, raw: v,
      note: [notes[cKey], gateFor(gates, [cKey, key])].filter(Boolean).join(' · '),
    });
  }

  const press = firstUrl(d.product_Press);
  if (press) push({ id: 'mf:press', label: 'Press link', kind: 'metafield', key: 'press', type: 'url', current: mf.press || '', value: press, raw: press, note: '' });
  const recipes = isUrl(d.product_Recipes) ? String(d.product_Recipes).trim() : firstUrl(d.product_Recipes);
  if (recipes) push({ id: 'mf:recipes', label: 'Recipes link', kind: 'metafield', key: 'recipes', type: 'url', current: mf.recipes || '', value: recipes, raw: recipes, note: notes.recipes || '' });
  if (isUrl(d.url_key_Text)) {
    const link = cleanUrl(d.url_key_Text);
    const pack = packNote(link, product?.title || '');
    push({ id: 'mf:brand_url', label: 'Brand page link', kind: 'metafield', key: 'brand_url', type: 'url', current: mf.brand_url || '', value: link, raw: link,
      note: [result?.discovery_note, pack].filter(Boolean).join(' · ') });
    if (pack) out[out.length - 1].flagged = true;
  }

  const have = new Set((product?.tags || []).map((t) => t.toLowerCase()));
  const { tags: mapped, diet } = mapTags(result?.tags_suggested || [], origin[0] || curOrigin[0] || '');
  const newTags = mapped.filter((t) => !have.has(t.toLowerCase()));
  if (diet.length && !mf.diet) {
    push({ id: 'mf:diet', label: 'Diet tags', kind: 'metafield', key: 'diet', type: 'single_line_text_field', current: '', value: diet.join(', '), raw: diet.join(', '), note: '' });
  }
  if (newTags.length) {
    out.push({ id: 'tags', label: 'Add tags (moods, diet, country)', kind: 'tags', current: (product?.tags || []).join(', '), value: newTags.join(', '), tags: newTags, note: '', flagged: false, checked: true });
  }
  const colourText = [d.eyes, d.description, product?.title].map(oneLine).join(' ');
  const fizzText = [d.product_Identity_production_method, d.product_Closest_Analog, d.mouth, result?.page_title, d.url_key_Text].map(oneLine).join(' ');
  const cat = styleTag(product?.productType || '', product?.tags || [], colourText, fizzText);
  if (cat) {
    out.push({ id: 'tags:category', label: 'Category tag', kind: 'tags', current: '', value: cat, tags: [cat],
      note: cat === 'Ready-To-Drink' ? '' : `Guessed from the colour words ("${oneLine(d.eyes) || oneLine(product?.title)}"): check it`, flagged: false, checked: true });
  }
  if (!mf.palette) {
    const pal = paletteFor(product?.productType || '', [...(product?.tags || []), cat].filter(Boolean), product?.title || '');
    if (pal) out.push({ id: 'mf:palette', label: 'Category colour', kind: 'metafield', key: 'palette', type: 'single_line_text_field', current: '', value: pal, raw: pal, note: '', flagged: false, checked: true });
  }
  out.push({
    id: 'compose', label: 'Product description: copied automatically from the page fields on Save', kind: 'compose', locked: true,
    current: htmlToText(product?.descriptionHtml).slice(0, 200), value: '',
    note: 'Always on (RyanG, Dec 16 2026): the Description is never typed by hand. A daily check re-copies it whenever page fields are edited later.', flagged: false,
    checked: true,
  });
  return out;
}

/** Image choices: processed shots first, then the page's candidates. */
export function imageChoices(result) {
  const d = result?.data || {};
  const urls = [d.Picture_Whole, d.image_url_front, d.image_url_back, ...(result?.image_candidates || [])]
    .map((u) => (typeof u === 'string' ? u : u?.url || u?.src || '')).filter((u) => /^https:\/\//i.test(u));
  return [...new Set(urls)].slice(0, 10);
}

export const SAVE_MUTATION = `mutation Save($product: ProductUpdateInput!, $media: [CreateMediaInput!]) {
  productUpdate(product: $product, media: $media) { product { id media(first: 50) { nodes { id } } } userErrors { field message } }
}`;
// productDeleteMedia is deprecated: detach the old photos from the product instead (they stay in Files).
export const DETACH_MEDIA_MUTATION = `mutation Detach($files: [FileUpdateInput!]!) {
  fileUpdate(files: $files) { files { id } userErrors { field message } }
}`;
export const REORDER_MUTATION = `mutation Reorder($id: ID!, $moves: [MoveInput!]!) {
  productReorderMedia(id: $id, moves: $moves) { mediaUserErrors { field message } }
}`;
export const MEDIA_QUERY = `query M($id: ID!) { product(id: $id) { media(first: 50) { nodes { id alt } } } }`;

/** Gallery order the theme expects: bottle photo, front label, back label, nutrition panel, anything else, origin map last. */
export function mediaMoves(nodes = []) {
  const rank = (alt = '') => {
    const a = alt.toLowerCase();
    return a.includes('bottle photo') ? 0 : a.includes('front label') ? 1 : a.includes('back label') ? 2 : a.includes('nutrition panel') ? 3 : a.includes('origin map') ? 5 : 4;
  };
  const sorted = nodes.map((m, i) => ({m, i})).sort((x, y) => rank(x.m.alt) - rank(y.m.alt) || x.i - y.i).map((x) => x.m);
  return sorted.map((m, i) => ({id: m.id, newPosition: String(i)}));
}
export const TAGS_MUTATION = `mutation Tags($id: ID!, $tags: [String!]!) {
  tagsAdd(id: $id, tags: $tags) { userErrors { field message } }
}`;

/** Builds the variables for SAVE_MUTATION and TAGS_MUTATION from the ticked fields. */
export function buildSave(productId, fields, images = [], alt = '', currentMetafields = {}) {
  const product = { id: productId };
  const metafields = [];
  let tags = [];
  for (const f of fields) {
    if (!f.checked) continue;
    if (f.kind === 'description') product.descriptionHtml = descriptionToHtml(f.value);
    else if (f.kind === 'compose') continue;
    else if (f.kind === 'seo') product.seo = { title: f.seoTitle || undefined, description: f.seoDescription || undefined };
    else if (f.kind === 'metafield') {
      metafields.push({ namespace: 'brdry', key: f.key, type: f.type, value: f.raw });
      if (f.key === 'origin' && f.ask) {
        const c = (JSON.parse(f.raw || '[]')[0] || '').trim();
        if (c) tags.push(`country:${COUNTRY_FIX[c.toLowerCase()] || c}`);
      }
    }
    else if (f.kind === 'tags') tags = [...tags, ...f.tags];
  }
  if (metafields.length) product.metafields = metafields;
  // Always rebuilt from the page fields (current + ticked), so the Description never drifts from the page.
  {
    const merged = { ...currentMetafields };
    for (const m of metafields) merged[m.key] = m.value;
    const html = composeDescription(merged);
    if (html) product.descriptionHtml = html;
  }
  // images: [{src, alt}] or plain URLs
  const media = images.map((im) => (typeof im === 'string'
    ? { originalSource: im, mediaContentType: 'IMAGE', alt }
    : { originalSource: im.src, mediaContentType: 'IMAGE', alt: im.alt || alt }));
  // Queue the product for the 5-photo standard (adds the nutrition panel and origin map for review); the hourly photo job picks it up.
  tags.push('photos-queue');
  return { save: { product, media: media.length ? media : null }, tags };
}

const STOP = new Set(['the', 'and', 'non', 'alcoholic', 'alcohol', 'free', 'zero', 'wine', 'wines', 'beer', 'blend', 'pack', 'bottle', 'can', 'cans',
  'product', 'products', 'shop', 'www', 'com', 'https', 'http', 'html', 'collections', 'org', 'net', 'with', 'for', 'from', 'drink', 'drinks', 'dealcoholised', 'dealcoholized']);

/** Words that tell this product apart from its siblings: from the title and the brand page's URL, minus the brand itself. */
export function productKeywords(title = '', url = '', vendor = '') {
  const brand = new Set(String(vendor).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  let path = '';
  try { path = new URL(url).pathname; } catch { path = ''; }
  const words = `${title} ${path}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z]+/);
  return [...new Set(words.filter((w) => w.length >= 3 && !STOP.has(w) && !brand.has(w)))];
}

/** How many of the keywords a photo's label text has. */
export function keywordHits(text = '', keywords = []) {
  const t = String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return keywords.filter((k) => new RegExp(`\\b${k}\\b`).test(t)).length;
}

/**
 * Picks the product shot, front-label close-up and back label from checked photos.
 * found: src -> {photo, score, text}. Label text that names this product (e.g. "Shiraz") beats a sibling's photo,
 * then earlier photos win (the product's own photos and the brand page's main image come first).
 */
export function pickPhotos(list, found, keywords = []) {
  const rank = (u, i) => (found[u].score || 0) + 6 * Math.min(2, keywordHits(found[u].text, keywords)) + Math.max(0, 3 - i * 0.4);
  const scored = list.map((u, i) => ({u, i})).filter(({u}) => found[u]);
  const best = (kind) => scored.filter(({u}) => kind(found[u].photo)).sort((a, b) => rank(b.u, b.i) - rank(a.u, a.i))[0]?.u || '';
  const product = best((p) => p !== 'back' && p !== 'closeup');
  // A close-up only when its text names this product, so a sibling's label isn't used.
  const label = scored.filter(({u}) => found[u].photo === 'closeup' && keywordHits(found[u].text, keywords) > 0)
    .sort((a, b) => rank(b.u, b.i) - rank(a.u, a.i))[0]?.u || '';
  const back = best((p) => p === 'back');
  return {product, label, back};
}

/** Typed origin ("United States > California" or "France, Languedoc") as the list the store keeps. */
export function originRaw(text = '') {
  const parts = String(text).split(/\s*[>,]\s*/).map((x) => x.trim()).filter(Boolean);
  if (parts[0]) parts[0] = COUNTRY_FIX[parts[0].toLowerCase()] || parts[0];
  return JSON.stringify(parts);
}

/** What the photo job needs before Save (it reads the product otherwise): maker page, origin, category colour. */
export function photoHints(fields = [], product = null, typedUrl = '') {
  const f = (id) => fields.find((x) => x.id === id);
  const mf = product?.metafields || {};
  const https = (u) => (/^https:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '');
  const brand_url = cleanUrl(https(f('mf:brand_url')?.raw) || https(typedUrl) || https(mf.brand_url));
  let origin = [];
  for (const o of fields.filter((x) => x.id === 'mf:origin').map((x) => x.raw).concat(mf.origin || '[]')) {
    try { const v = JSON.parse(o || '[]'); if (Array.isArray(v) && v.length) { origin = v; break; } } catch { /* next */ }
  }
  const palette = f('mf:palette')?.raw || mf.palette || '';
  return { ...(brand_url ? { brand_url } : {}), ...(origin.length ? { origin } : {}), ...(palette ? { palette } : {}) };
}

/** A photo review made after `since` (ms), i.e. by the job this window started. */
export function freshReview(value, since) {
  try {
    const r = value ? JSON.parse(value) : null;
    return r?.slots && Date.parse(r.created) >= since - 60_000 ? r : null;
  } catch { return null; }
}

/** RyanG (Dec 14): ABV follows the bottle label; the maker's site only when the label shows no %. */
export function applyLabelAbv(fields = [], product = null, abv = null) {
  if (!abv?.value) return fields;
  const current = product?.metafields?.abv || '';
  const note = `From the bottle label: "${String(abv.quote || '').slice(0, 100)}" (the label wins over the maker's site)`;
  const i = fields.findIndex((f) => f.id === 'mf:abv');
  if (i >= 0) {
    const f = fields[i];
    if (f.value === abv.value) return fields.map((x, j) => (j === i ? {...x, note} : x));
    return fields.map((x, j) => (j === i ? {...x, value: abv.value, raw: abv.value, note, flagged: false, checked: abv.value !== current} : x));
  }
  if (current === abv.value) return fields;
  return [...fields, {id: 'mf:abv', label: 'ABV', kind: 'metafield', key: 'abv', type: 'single_line_text_field', current, value: abv.value, raw: abv.value, note, flagged: false, checked: true}];
}

/** Maker links without ?variant= and other query strings or #fragments. */
export function cleanUrl(u = '') {
  return String(u).trim().replace(/[?#].*$/, '');
}

/** The maker link is for a multi-pack the title doesn't mention: staff check the pack size (and the story's wording). */
export function packNote(link = '', title = '') {
  const m = String(link).toLowerCase().match(/(\d{1,3})[-_ ]?(?:pack|pk|ct|count)\b/);
  if (!m || Number(m[1]) < 2) return '';
  if (new RegExp(`\\b${m[1]}\\b|pack|case`, 'i').test(title)) return '';
  return `This maker link is for a ${m[1]}-pack; check it's the pack size you sell (the story may say "${m[1]} bottles")`;
}
