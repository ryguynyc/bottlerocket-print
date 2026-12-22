// Reads and writes for the product checklist. Everything lives in Shopify:
//   product brdry.*            story, press_quote, press, recipes (already used by the website), short_video (new)
//   product brdry.workspace    json {more, files, steps, notes} for staff only
//   shop    $app:brand  b-xxx  json {vlog, story} shared by all of a brand's products
//   shop    $app traffic_ideas, sales_total; brdry.traffic_ideas_start fills the ideas board until staff first change it
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function admin(query, variables, tries = 5) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors?.length) {
    if (tries > 1 && json.errors.some((e) => e.extensions?.code === 'THROTTLED')) { await sleep(1500); return admin(query, variables, tries - 1); }
    throw new Error(json.errors.map((e) => e.message).join('; '));
  }
  return json.data;
}

const PRODUCT = `id title status vendor productType createdAt totalInventory
  featuredMedia { preview { image { url(transform: {maxWidth: 240, maxHeight: 240}) } } }
  media(first: 12) { nodes { mediaContentType alt } }
  story: metafield(namespace: "brdry", key: "story") { value }
  recipe: metafield(namespace: "brdry", key: "recipes") { value }
  quote: metafield(namespace: "brdry", key: "press_quote") { value }
  press: metafield(namespace: "brdry", key: "press") { value }
  short: metafield(namespace: "brdry", key: "short_video") { value }`;

const flat = (n) => ({
  ...n,
  image: n.featuredMedia?.preview?.image?.url || '',
  media: n.media.nodes.map((m) => ({type: m.mediaContentType, alt: m.alt})),
  story: n.story?.value || '', recipe: n.recipe?.value || '', quote: n.quote?.value || '', press: n.press?.value || '', short: n.short?.value || '',
});

/** Every product, a page at a time, so the list can fill in while the rest loads. */
export async function loadProducts(onPage) {
  let after = null;
  do {
    const d = await admin(`query P($after: String) { products(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${PRODUCT} } } }`, {after});
    onPage(d.products.nodes.map(flat));
    after = d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null;
  } while (after);
}

export async function loadShop() {
  const brands = {};
  let after = null, first = null;
  do {
    const d = await admin(`query S($after: String) { shop { id
      ideas: metafield(namespace: "$app", key: "traffic_ideas") { jsonValue }
      firstIdeas: metafield(namespace: "brdry", key: "traffic_ideas_start") { jsonValue }
      sales: metafield(namespace: "$app", key: "sales_total") { jsonValue }
      metafields(namespace: "$app:brand", first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { key jsonValue } } } }`, {after});
    first ||= d.shop;
    for (const m of d.shop.metafields.nodes) brands[m.key] = m.jsonValue;
    after = d.shop.metafields.pageInfo.hasNextPage ? d.shop.metafields.pageInfo.endCursor : null;
  } while (after);
  return {id: first.id, ideas: first.ideas?.jsonValue || first.firstIdeas?.jsonValue || [], sales: first.sales?.jsonValue || null, brands};
}

export async function loadOrders(since) {
  const out = [];
  let after = null;
  do {
    const d = await admin(`query O($after: String, $q: String) { orders(first: 50, after: $after, query: $q, sortKey: CREATED_AT) { pageInfo { hasNextPage endCursor } nodes {
      createdAt test cancelledAt displayFinancialStatus lineItems(first: 50) { nodes { currentQuantity product { id } } } } } }`,
    {after, q: since ? `created_at:>'${since}'` : null});
    out.push(...d.orders.nodes);
    after = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null;
  } while (after);
  return out;
}

const SET = `mutation M($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { code message } } }`;
const fail = (errs) => { if (errs?.length) throw new Error(errs.map((e) => e.message).join('; ')); };

/** One plain field on the product (story, press_quote, ...). Empty removes it. */
export async function setField(ownerId, key, type, value) {
  if (!value) {
    fail((await admin(`mutation D($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { message } } }`, {m: [{ownerId, namespace: 'brdry', key}]})).metafieldsDelete.userErrors);
    return;
  }
  fail((await admin(SET, {m: [{ownerId, namespace: 'brdry', key, type, value}]})).metafieldsSet.userErrors);
}

/**
 * Change a shared json field without losing what a colleague saved a moment ago: read the newest
 * copy, apply the change to it, and only save if nobody saved in between (else start over).
 */
export async function change(ownerId, namespace, key, fn) {
  for (let i = 0; i < 4; i++) {
    const d = await admin(`query G($id: ID!, $ns: String!, $key: String!) { node(id: $id) { ... on HasMetafields { metafield(namespace: $ns, key: $key) { jsonValue compareDigest } } } }`, {id: ownerId, ns: namespace, key});
    const cur = d.node?.metafield;
    const next = fn(cur?.jsonValue ?? null);
    const errs = (await admin(SET, {m: [{ownerId, namespace, key, type: 'json', value: JSON.stringify(next), compareDigest: cur?.compareDigest ?? null}]})).metafieldsSet.userErrors;
    if (!errs.length) return next;
    if (!errs.some((e) => e.code === 'STALE_OBJECT')) fail(errs);
  }
  throw new Error('Someone else is saving this at the same time. Try again in a moment.');
}

export async function loadWorkspace(id) {
  const d = await admin(`query W($id: ID!) { product(id: $id) { ${PRODUCT} ws: metafield(namespace: "brdry", key: "workspace") { jsonValue } } }`, {id});
  if (!d.product) throw new Error('This product is no longer in Shopify.');
  return {product: flat(d.product), ws: d.product.ws?.jsonValue || {}};
}

export async function setStatus(id, status) {
  fail((await admin(`mutation U($p: ProductUpdateInput!) { productUpdate(product: $p) { userErrors { message } } }`, {p: {id, status}})).productUpdate.userErrors);
}

export const MAX_FILE = 20e6;
/** Photo or PDF -> Shopify Files. Shopify processes it for a few seconds, so its picture shows a little later. */
export async function uploadFile(file, alt) {
  const image = /^image\/(jpeg|png|webp|gif|heic)$/.test(file.type);
  if (!image && file.type !== 'application/pdf') throw new Error(`${file.name}: only photos and PDFs can be added here. For a video, paste its link instead.`);
  if (file.size > MAX_FILE) throw new Error(`${file.name} is over 20 MB.`);
  const kind = image ? 'IMAGE' : 'FILE';
  const d = await admin(`mutation S($i: [StagedUploadInput!]!) { stagedUploadsCreate(input: $i) { stagedTargets { url resourceUrl parameters { name value } } userErrors { message } } }`,
    {i: [{resource: kind, filename: file.name, mimeType: file.type, httpMethod: 'POST'}]});
  fail(d.stagedUploadsCreate.userErrors);
  const t = d.stagedUploadsCreate.stagedTargets[0];
  const form = new FormData();
  for (const p of t.parameters) form.append(p.name, p.value);
  form.append('file', file);
  const up = await fetch(t.url, {method: 'POST', body: form});
  if (!up.ok) throw new Error(`${file.name} did not upload (${up.status}).`);
  const c = await admin(`mutation F($f: [FileCreateInput!]!) { fileCreate(files: $f) { files { id } userErrors { message } } }`,
    {f: [{contentType: kind, originalSource: t.resourceUrl, alt}]});
  fail(c.fileCreate.userErrors);
  return {fileId: c.fileCreate.files[0].id, name: file.name, kind};
}

export async function fileUrls(ids) {
  if (!ids.length) return {};
  const d = await admin(`query F($ids: [ID!]!) { nodes(ids: $ids) { id ... on MediaImage { image { url } } ... on GenericFile { url } } }`, {ids});
  return Object.fromEntries(d.nodes.filter(Boolean).map((n) => [n.id, n.image?.url || n.url || '']));
}
