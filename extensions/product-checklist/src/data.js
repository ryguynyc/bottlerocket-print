// Pure logic for the product checklist: what counts as done, best sellers, search and sorting.
// No Shopify calls in here, so it is all tested in test/data.test.mjs.

/** The checklist. Back labels are shown but not scored: many makers never publish a usable one. */
export const ITEMS = [
  {key: 'bottle', label: 'Bottle photo', scored: true},
  {key: 'front', label: 'Front label', scored: true},
  {key: 'back', label: 'Back label', scored: false},
  {key: 'map', label: 'Map', scored: true},
  {key: 'story', label: 'Story', scored: true},
  {key: 'recipe', label: 'Recipe', scored: true},
  {key: 'press', label: 'Press quote', scored: true},
  {key: 'short', label: 'Short video', scored: true},
  {key: 'vlog', label: 'Brand vlog', scored: true},
];
export const SCORED = ITEMS.filter((i) => i.scored);

export const STEPS = [
  ['contacted', 'Brand contacted'],
  ['dated', 'Filming date set'],
  ['filmed', 'Filmed'],
  ['posted', 'Posted on YouTube'],
];

const ROLES = {bottle: 'bottle photo', front: 'front label', back: 'back label', map: 'origin map', panel: 'nutrition panel'};
export function roleOf(alt) {
  const a = String(alt || '').toLowerCase();
  return Object.keys(ROLES).find((k) => a.includes(ROLES[k])) || '';
}

const plain = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/[’‘]/g, "'");

/** Shop metafield key for a brand. Every product of the same vendor shares one. */
export function brandKey(vendor) {
  const s = plain(vendor).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `b-${s || 'none'}`.slice(0, 64);
}

/** Which tab a product belongs on. The shop's own items (gift options, the rate probe) are left out. */
export function tabOf(p) {
  if (p.vendor === 'Bottlerocket Dry') return null;
  return {ACTIVE: 'live', DRAFT: 'draft', ARCHIVED: 'archived'}[p.status] || null;
}

export function checksOf(p, brand) {
  const roles = (p.media || []).map((m) => (m.type === 'IMAGE' ? roleOf(m.alt) || 'photo' : 'video'));
  return {
    // A photo staff uploaded by hand has no "bottle photo" name yet, but the product does have a photo.
    bottle: roles.includes('bottle') || roles.includes('photo'),
    front: roles.includes('front'),
    back: roles.includes('back'),
    map: roles.includes('map'),
    story: Boolean(p.story),
    recipe: Boolean(p.recipe),
    press: Boolean(p.quote),
    short: Boolean(p.short) || roles.includes('video'),
    vlog: Boolean(brand?.vlog),
  };
}
export const scoreOf = (checks) => SCORED.filter((i) => checks[i.key]).length;

/** A YouTube link in any of its shapes -> {id, url}, or null. */
export function youtube(raw) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(String(raw).trim()) ? String(raw).trim() : `https://${String(raw).trim()}`); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  const path = u.pathname.split('/').filter(Boolean);
  let id = '', short = false;
  if (host === 'youtu.be') id = path[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (path[0] === 'watch') id = u.searchParams.get('v');
    else if (['shorts', 'embed', 'live', 'v'].includes(path[0])) { id = path[1]; short = path[0] === 'shorts'; }
  }
  if (!/^[\w-]{11}$/.test(id || '')) return null;
  return {id, url: short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`};
}

export function httpsUrl(raw) {
  try {
    const u = new URL(String(raw).trim());
    return u.protocol === 'https:' ? u.href : '';
  } catch { return ''; }
}

// ---- Best sellers ------------------------------------------------------------------------------
// Shopify only lets the app read the last 60 days of orders, so sales older than FOLD_DAYS are added
// to a saved running total ({through, t}) and only newer orders are counted live.
const DAY = 86400e3;
export const FOLD_DAYS = 30;
export const WINDOW_DAYS = 59;
const num = (gid) => String(gid).split('/').pop();

export function tally(orders, start = {}) {
  const t = Object.fromEntries(Object.entries(start).map(([k, v]) => [k, [...v]]));
  for (const o of orders) {
    if (o.test || o.cancelledAt || !['PAID', 'PARTIALLY_REFUNDED'].includes(o.displayFinancialStatus)) continue;
    const seen = new Set();
    for (const l of o.lineItems.nodes) {
      if (!l.product || !(l.currentQuantity > 0)) continue;
      const id = num(l.product.id);
      t[id] ||= [0, 0];
      t[id][0] += l.currentQuantity;
      if (!seen.has(id)) t[id][1] += 1;
      seen.add(id);
    }
  }
  return t;
}

/** orders = everything after saved.through. Returns the totals and, when it is time, the new saved state. */
export function sales(saved, orders, now = Date.now()) {
  const after = saved?.through ? orders.filter((o) => o.createdAt > saved.through) : orders;
  const totals = tally(after, saved?.t);
  const cutoff = new Date(now - FOLD_DAYS * DAY).toISOString();
  const old = after.filter((o) => o.createdAt <= cutoff);
  const due = saved ? Date.parse(cutoff) - Date.parse(saved.through) > DAY : old.length > 0;
  const since = saved?.since || after.map((o) => o.createdAt).sort()[0] || '';
  return {
    totals,
    since,
    // Nobody opened the page for so long that some orders slipped out of Shopify's 60 days uncounted.
    gap: Boolean(saved?.gap || (saved && now - Date.parse(saved.through) > WINDOW_DAYS * DAY)),
    save: due ? {through: cutoff, since, t: tally(old, saved?.t), gap: Boolean(saved?.gap || (saved && now - Date.parse(saved.through) > WINDOW_DAYS * DAY))} : null,
  };
}
export const soldOf = (totals, p) => totals?.[num(p.id)] || [0, 0];

// ---- List --------------------------------------------------------------------------------------
const byTitle = (a, b) => a.title.localeCompare(b.title);
const SORTS = {
  most: (a, b) => b.sold[0] - a.sold[0] || b.sold[1] - a.sold[1] || byTitle(a, b),
  least: (a, b) => a.sold[0] - b.sold[0] || a.sold[1] - b.sold[1] || byTitle(a, b),
  todo: (a, b) => a.score - b.score || SORTS.most(a, b),
  newest: (a, b) => (b.createdAt > a.createdAt ? 1 : b.createdAt < a.createdAt ? -1 : byTitle(a, b)),
  title: byTitle,
};

/** rows = products with {tab, checks, score, sold}. */
export function pick(rows, {tab, q = '', vendor = '', type = '', missing = '', sort = 'most'}) {
  const words = plain(q).split(/\s+/).filter(Boolean);
  return rows
    .filter((r) => r.tab === tab && (!vendor || r.vendor === vendor) && (!type || r.productType === type) && (!missing || !r.checks[missing]))
    .filter((r) => { const hay = plain(`${r.title} ${r.vendor}`); return words.every((w) => hay.includes(w)); })
    .sort(SORTS[sort] || SORTS.most);
}

export const newId = () => Math.random().toString(36).slice(2, 10);
