// Builds the printable 3" x 13/16" shelf label sheet (16 per letter page) as one static HTML string.
// Same layout and colors as the theme page /collections/all?view=labels. QR codes are drawn here as SVG,
// so the printed document needs no scripts or network.
import qrcode from 'qrcode-generator';

const RTD_GRADIENT = 'linear-gradient(to bottom,#560E78,#B91B8D,#C0F705,#1BBBFF,#FF751F)';
export const LABEL_COLORS = {
  'Red Wine': '#560E78', 'Rose Wine': '#B91B8D', 'White Wine': '#C0F705',
  'Spirits': '#1BBBFF', 'Beer': '#FF751F', 'Tea': '#CC6500', 'Kombucha': '#CC6500',
  'Ready-to-Drink': RTD_GRADIENT,
};
const FALLBACK = '#888888';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
function name(it) {
  if (it.v && it.t.toLowerCase().indexOf(it.v.toLowerCase()) === 0) {
    const r = it.t.slice(it.v.length).replace(/^[\s\-–:·]+/, '');
    if (r) return r;
  }
  return it.t;
}
function size(s) {
  if (!s || s === 'Default Title' || s === 'Standard') return '';
  return s.replace(/(\d)\s*mL\b/gi, '$1ml').replace(/(\d)\s*oz\b/gi, '$1oz');
}
const price = (p) => '$' + Number(p || 0).toFixed(2);
function category(it) {
  if (it.c === 'Wine' || it.c === 'Wine Proxy') {
    const g = (it.g || []).join('|').toLowerCase(), t = (it.t || '').toLowerCase();
    if (/(^|\|)red(\||$)/.test(g)) return 'Red Wine';
    if (/(^|\|)ros[eé](\||$)/.test(g) || /\bros[eé](?![a-z])/.test(t)) return 'Rose Wine';
    return 'White Wine';
  }
  return it.c;
}
const color = (it) => LABEL_COLORS[category(it)] || LABEL_COLORS[it.c] || FALLBACK;
function qrSVG(text) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(); let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!q.isDark(r, c)) continue;
      let w = 1; while (c + w < n && q.isDark(r, c + w)) w++;
      d += `M${c} ${r}h${w}v1h-${w}z`; c += w - 1;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path d="${d}" fill="#000"/></svg>`;
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font-family:"Helvetica Neue",Helvetica,Arial,sans-serif;color:#222;background:#fff}
.sheet{width:8.5in;height:11in;padding:0.5in 0.45in;display:grid;grid-template-columns:repeat(2,3.8in);grid-auto-rows:1.2in;align-content:start;break-after:page;page-break-after:always}
.sheet:last-child{break-after:auto;page-break-after:auto}
.cell{position:relative;width:3.8in;height:1.2in}
.lbl{position:absolute;left:0.2in;top:0.15in;width:3in;height:0.8125in;overflow:hidden}
.bar{position:absolute;left:0.2in;top:0.08in;height:0.9525in;width:0.34in;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.cut{position:absolute;left:0.2in;top:0.15in;width:3in;height:0.8125in;border:0.5pt dashed #9a9a9a;z-index:2}
.txt{position:absolute;left:0.42in;top:0.2in;width:1.08in}
.brand{font-weight:800;font-size:8pt;line-height:1.1;text-transform:uppercase;letter-spacing:.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.name{font-size:7.5pt;line-height:1.12;margin-top:1px;max-height:2.3em;overflow:hidden}
.qr{position:absolute;left:1.55in;top:0.11in;width:0.52in;height:0.52in}
.qr svg{width:100%;height:100%;display:block}
.price{position:absolute;right:0.06in;top:0.2in;font-weight:800;font-size:15pt;line-height:1;letter-spacing:-.3px;white-space:nowrap}
.size{position:absolute;right:0.06in;top:0.47in;font-size:7pt;white-space:nowrap}
.cm{position:absolute;border:0 solid #000}
.cm.h{border-top-width:0.6pt;height:0;width:0.12in}
.cm.v{border-left-width:0.6pt;width:0;height:0.12in}
.out{position:absolute;font-size:8pt;white-space:nowrap}
.out.cat{left:0.26in;top:1.09in}.out.sku{left:1.45in;top:1.09in}.out.date{left:2.3in;top:1.09in}
.out.side{left:3.27in;top:0.36in;font-size:7.5pt;line-height:1.25;white-space:normal;width:0.5in}
@page{size:letter portrait;margin:0}
@media screen{body{background:#eee}.sheet{background:#fff;margin:0 auto 12px}}
`;

function labelHTML(it, base, date, showOut) {
  const L = 0.2, T = 0.15, W = 3, H = 0.8125, g = 0.1, m = 0.12;
  const marks = [['h', L - g - m, T], ['h', L + W + g, T], ['h', L - g - m, T + H], ['h', L + W + g, T + H],
    ['v', L, T - g - m], ['v', L + W, T - g - m], ['v', L, T + H + g], ['v', L + W, T + H + g]]
    .map((a) => `<i class="cm ${a[0]}" style="left:${a[1].toFixed(2)}in;top:${a[2].toFixed(2)}in"></i>`).join('');
  const bs = it.v.length > 18 ? ' style="font-size:6.5pt"' : it.v.length > 14 ? ' style="font-size:7pt"' : '';
  const out = showOut
    ? `<div class="out cat">${esc(it.c)}</div><div class="out sku">${esc(it.k)}</div><div class="out date">${esc(date)}</div><div class="out side">Item<br>${esc(it.c)}</div>`
    : '';
  return `<div class="cell">${marks}<div class="bar" style="background:${color(it)}"></div><div class="cut"></div>` +
    `<div class="lbl"><div class="txt"><div class="brand"${bs}>${esc(it.v)}</div><div class="name">${esc(name(it))}</div></div>` +
    `<div class="qr">${qrSVG(base + '/products/' + it.h)}</div>` +
    `<div class="price">${price(it.p)}</div><div class="size">${esc(size(it.s))}</div></div>${out}</div>`;
}

// items: [{h,v,t,c,g,k,p,s}] one per label (repeat for copies). base: storefront URL, no trailing slash.
export function buildLabelsHTML(items, base, opts = {}) {
  const d = opts.date || new Date();
  const date = `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
  const showOut = opts.showOut !== false;
  let sheets = '';
  for (let p = 0; p < items.length; p += 16) {
    sheets += '<div class="sheet">' + items.slice(p, p + 16).map((it) => labelHTML(it, base, date, showOut)).join('') + '</div>';
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shelf labels</title><style>${CSS}</style></head><body>${sheets}</body></html>`;
}

// Flattens Admin API product nodes into one label item per variant.
export function itemsFromProducts(nodes) {
  const out = [];
  for (const pr of nodes) {
    if (!pr) continue;
    for (const v of pr.variants.nodes) {
      out.push({h: pr.handle, v: pr.vendor || '', t: pr.title || '', c: pr.productType || '', g: pr.tags || [],
        k: v.sku || '', p: v.price, s: pr.hasOnlyDefaultVariant ? '' : v.title});
    }
  }
  return out.sort((a, b) => (a.v + a.t).localeCompare(b.v + b.t));
}
