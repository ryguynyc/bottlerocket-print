// Entry for docs/labels.html (served by GitHub Pages). The admin Print action opens
// labels.html#<base64url JSON> and this draws the label sheet from that data.
// Payload: {b: storefront URL, d: date text, o: show outside-the-cut text, i: [[handle, vendor, title, type, tags, sku, price, variantTitle, copies], ...]}
import {buildLabelsHTML} from './labels.js';

function decode(hash) {
  const b64 = hash.replace(/^#/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

let html;
try {
  const p = decode(location.hash);
  const list = [];
  for (const r of p.i || []) {
    const it = {h: r[0], v: r[1] || '', t: r[2] || '', c: r[3] || '', g: r[4] || [], k: r[5] || '', p: r[6], s: r[7] || ''};
    for (let n = 0; n < (r[8] || 1); n++) list.push(it);
  }
  html = buildLabelsHTML(list, String(p.b || '').replace(/\/+$/, ''), {date: p.d, showOut: p.o !== false});
} catch (e) {
  html = '<!doctype html><p style="font:14px sans-serif;padding:20px">No label data. Open this page from Shopify admin: Products, select products, Print, Shelf labels.</p>';
}
document.open();
document.write(html);
document.close();
