// Gift note card (Order > Print > Gift note), drawn as finished HTML for Shopify's print preview.
// Styles come from docs/gift-note.html (the older script version of this page).
import TEMPLATE from '../docs/gift-note.html';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const LOGO = 'https://cdn.shopify.com/s/files/1/1011/8502/8400/files/bottlerocket-dry-logo-purple-2026.jpg?v=1797270562';

// d: {t: to, f: from, m: message, o: order name, w: wrap, s: '4x6' | 'letter'}
export function buildGiftNoteHTML(d) {
  let head = TEMPLATE.slice(0, TEMPLATE.indexOf('<body>'));
  const letter = d.s === 'letter';
  if (letter) head = head.replace('@page{size:6in 4in;margin:0}', '@page{size:letter;margin:0}');
  const m = String(d.m || '').slice(0, 600);
  const len = m.length, fs = len > 400 ? 11 : len > 250 ? 12.5 : len > 140 ? 14.5 : len > 60 ? 17 : 21;
  const line = (cls, label, val) => val
    ? `<div class="${cls}"><span>${label}</span>${esc(val)}</div>`
    : `<div class="${cls}" style="visibility:hidden">.</div>`;
  const meta = letter ? 'Cut on the dashed line. ' + (d.o ? 'Order ' + d.o : '') + (d.w ? ' · Wrap: ' + d.w : '') : '';
  return `${head}<body${letter ? ' class="letter"' : ''}>` +
    `<div class="sheet"><div class="card" style="--fs:${fs}pt">` +
    `<img class="logo" src="${LOGO}" alt="Bottlerocket Dry">` +
    line('to', 'To', d.t) + `<div class="msg">${esc(m)}</div>` + line('from', 'From', d.f) +
    `</div><div class="meta">${esc(meta)}</div></div></body></html>`;
}
