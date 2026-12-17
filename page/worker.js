// Cloudflare Worker "bottlerocket-pages": the printable pages for the admin Print actions.
// Shopify's print preview fetches the src URL and shows it only if the page is finished HTML
// (no scripts) with CORS open to the admin, so the pages are drawn here, from data in ?p=.
//   /labels.html?p=<base64url JSON>     shelf label sheet   (&tab=1 adds an on-screen Print button)
//   /gift-note.html?p=<base64url JSON>  gift note card
import {buildLabelsHTML} from './labels.js';
import {buildGiftNoteHTML} from './giftnote.js';

export function decodePayload(s) {
  const b64 = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
}

// Payload: {b: storefront URL, d: date text, o: show outside-the-cut text,
//           i: [[handle, vendor, title, type, tags, sku, price, size, copies], ...]}
export function labelsFromPayload(p) {
  const list = [];
  for (const r of p.i || []) {
    const it = {h: r[0], v: r[1] || '', t: r[2] || '', c: r[3] || '', g: r[4] || [], k: r[5] || '', p: r[6], s: r[7] || ''};
    for (let n = 0; n < Math.min(Number(r[8]) || 1, 32); n++) list.push(it);
  }
  return buildLabelsHTML(list, String(p.b || '').replace(/\/+$/, ''), {date: p.d, showOut: p.o !== false});
}

const PRINT_BAR = '<style>@media print{.br-printbar{display:none!important}}</style>' +
  '<div class="br-printbar" style="position:fixed;top:12px;right:12px;z-index:9;font:14px -apple-system,Segoe UI,sans-serif;background:#fff;border:1px solid #ccc;border-radius:10px;padding:10px 12px;box-shadow:0 2px 8px rgba(0,0,0,.15)">' +
  '<button type="button" onclick="window.print()" style="font:inherit;font-weight:600;background:#560E78;color:#fff;border:0;border-radius:8px;padding:8px 16px;cursor:pointer">Print</button>' +
  '<div style="margin-top:6px;color:#555;font-size:12px">Scale 100%, margins None, Background graphics on</div></div>';

const CORS = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': '*'};
const page = (html, status = 200) => new Response(html, {status, headers: {...CORS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex'}});
const msg = (t) => `<!doctype html><meta charset="utf-8"><title>Print</title><p style="font:14px sans-serif;padding:20px">${t}</p>`;

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: CORS});
    const url = new URL(request.url);
    const path = url.pathname.replace(/\.html$/, '').replace(/\/+$/, '');
    const p = url.searchParams.get('p');
    const tab = url.searchParams.get('tab') === '1';
    let html;
    try {
      if (path === '/labels') {
        html = p ? labelsFromPayload(decodePayload(p)) : msg('No label data. In Shopify admin: Products, select products, Print, Labels &amp; cards.');
      } else if (path === '/gift-note') {
        html = p ? buildGiftNoteHTML(decodePayload(p)) : msg('No gift note to print. Open this from an order: Print, Gift note.');
      } else if (path === '') {
        return page(msg('Bottlerocket print pages: OK'));
      } else {
        return page(msg('Not found'), 404);
      }
    } catch (e) {
      return page(msg('Could not read the print data. Close this and try Print again.'), 400);
    }
    if (tab && p) html = html.replace('</body>', PRINT_BAR + '</body>');
    return page(html);
  },
};
