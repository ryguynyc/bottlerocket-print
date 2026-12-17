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

// Opened in its own tab (not inside Shopify's print preview): add a Print button that doesn't print.
if (window.top === window && /class="sheet"/.test(html)) {
  const bar = document.createElement('div');
  bar.innerHTML = '<style>@media print{.br-printbar{display:none!important}}</style>' +
    '<div class="br-printbar" style="position:fixed;top:12px;right:12px;z-index:9;font:14px -apple-system,Segoe UI,sans-serif;background:#fff;border:1px solid #ccc;border-radius:10px;padding:10px 12px;box-shadow:0 2px 8px rgba(0,0,0,.15)">' +
    '<button type="button" style="font:inherit;font-weight:600;background:#560E78;color:#fff;border:0;border-radius:8px;padding:8px 16px;cursor:pointer">Print labels</button>' +
    '<div style="margin-top:6px;color:#555;font-size:12px">Letter, 100%, margins None, Background graphics on</div></div>';
  document.body.appendChild(bar);
  bar.querySelector('button').addEventListener('click', () => window.print());
}
