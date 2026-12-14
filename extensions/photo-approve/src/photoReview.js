// Review queue for the photo standard (photos/run.py fills it): approve swaps in the three new photos,
// reject drops them from the queue. Shared by the product-page card and the "Approve photos" bulk action.

export async function admin(query, variables) {
  const res = await fetch('shopify:admin/api/graphql.json', {method: 'POST', body: JSON.stringify({query, variables})});
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}

export const REVIEW_QUERY = `query R($id: ID!) { product(id: $id) {
  id title tags
  media(first: 50) { nodes { id alt ... on MediaImage { image { url } } } }
  review: metafield(namespace: "brdry", key: "photo_review") { value }
} }`;

const ROLE = {bottle: 'bottle photo', front: 'front label', back: 'back label', panel: 'nutrition panel', map: 'origin map'};
export const SLOT_LABEL = {bottle: 'Bottle photo', front: 'Front label', back: 'Back label', panel: 'Nutrition panel', map: 'Origin map'};

export function roleOf(alt = '') {
  const a = alt.toLowerCase();
  return Object.keys(ROLE).find((k) => a.includes(ROLE[k])) || '';
}

export function parseReview(product) {
  try { return product?.review?.value ? JSON.parse(product.review.value) : null; } catch { return null; }
}

/** Current photos the new ones replace (same role), for the backup and the detach. */
export function replaced(product, review) {
  // Slots being replaced, plus slots the run says to clear (a made-up or misplaced back label with nothing real to replace it).
  const slots = [...Object.keys(review?.slots || {}), ...(review?.remove || [])];
  return (product?.media?.nodes || []).filter((m) => slots.includes(roleOf(m.alt)));
}

const SET = `mutation S($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`;
const DEL = `mutation D($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { message } } }`;
const FILES = `mutation F($files: [FileUpdateInput!]!) { fileUpdate(files: $files) { userErrors { field message } } }`;
const UNTAG = `mutation T($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { userErrors { message } } }`;

function check(d, key) {
  const errs = d?.[key]?.userErrors || [];
  if (errs.length) throw new Error(errs.map((e) => e.message).join('; '));
}

/** Backs up the old photos (ids kept in brdry.photo_backup; the files stay in Files), swaps in the new ones, orders the gallery. */
export async function approve(productId) {
  const {product} = await admin(REVIEW_QUERY, {id: productId});
  const review = parseReview(product);
  if (!review?.slots) throw new Error('No photos waiting for review on this product.');
  const old = replaced(product, review);
  const sets = [{ownerId: productId, namespace: 'brdry', key: 'photo_backup', type: 'json',
    value: JSON.stringify({date: new Date().toISOString(), media: old.map((m) => ({id: m.id, alt: m.alt, url: m.image?.url || ''}))})}];
  const back = review.slots.panel || (review.slots.back?.kind === 'panel' ? review.slots.back : null);
  if (back) {
    sets.push({ownerId: productId, namespace: 'brdry', key: 'back_label_source', type: 'json',
      value: JSON.stringify({url: back.source, quote: back.quote || '', checked: back.checked || ''})});
  }
  check(await admin(SET, {m: sets}), 'metafieldsSet');
  const files = [
    ...old.map((m) => ({id: m.id, referencesToRemove: [productId]})),
    ...Object.values(review.slots).map((s) => ({id: s.file_id, referencesToAdd: [productId]})),
  ];
  check(await admin(FILES, {files}), 'fileUpdate');
  // Newly attached files can take a moment to show up as product media.
  for (let i = 0; i < 6; i++) {
    const {product: p} = await admin(REVIEW_QUERY, {id: productId});
    const ids = new Set((p.media?.nodes || []).map((m) => m.id));
    if (Object.values(review.slots).every((s) => ids.has(s.file_id)) || i === 5) {
      const moves = mediaMoves(p.media?.nodes || []);
      if (moves.length) await admin(REORDER_MUTATION, {id: productId, moves}).catch(() => null);
      break;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  await done(productId, ['photo-review', 'Needs photos']);
}

export async function reject(productId) {
  await done(productId, ['photo-review']);
}

async function done(productId, tags) {
  check(await admin(DEL, {m: [{ownerId: productId, namespace: 'brdry', key: 'photo_review'}]}), 'metafieldsDelete');
  await admin(UNTAG, {id: productId, tags}).catch(() => null);
}

const REORDER_MUTATION = `mutation Reorder($id: ID!, $moves: [MoveInput!]!) {
  productReorderMedia(id: $id, moves: $moves) { mediaUserErrors { field message } }
}`;

/** Gallery order the theme expects: bottle photo, front label, back label, nutrition panel, anything else, origin map last. */
export function mediaMoves(nodes = []) {
  const rank = (alt = '') => {
    const a = alt.toLowerCase();
    return a.includes('bottle photo') ? 0 : a.includes('front label') ? 1 : a.includes('back label') ? 2 : a.includes('nutrition panel') ? 3 : a.includes('origin map') ? 5 : 4;
  };
  const sorted = nodes.map((m, i) => ({m, i})).sort((x, y) => rank(x.m.alt) - rank(y.m.alt) || x.i - y.i).map((x) => x.m);
  return sorted.map((m, i) => ({id: m.id, newPosition: String(i)}));
}
