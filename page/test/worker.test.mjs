import test from 'node:test';
import assert from 'node:assert';
import {build} from 'esbuild';
import fs from 'fs';

const r = await build({entryPoints: [new URL('../worker.js', import.meta.url).pathname], bundle: true, format: 'esm', write: false, loader: {'.html': 'text'}});
const mod = await import('data:text/javascript;base64,' + Buffer.from(r.outputFiles[0].text).toString('base64'));
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const get = (path) => mod.default.fetch(new Request('https://x.workers.dev' + path));

test('labels: finished HTML, no scripts, CORS open', async () => {
  const p = enc({b: 'https://bottlerocketdry.com', d: '12/17/2026', o: true, i: [['st-viviana', 'St. Viviana', 'St. Viviana Cabernet', 'Wine', ['Red'], '2001', '12.00', '', 2]]});
  const res = await get('/labels.html?p=' + p);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const html = await res.text();
  assert.ok(!/<script/i.test(html));
  assert.equal(html.match(/class="cell"/g).length, 2);
  assert.ok(html.includes('$12.00') && html.includes('#560E78'));
  fs.writeFileSync('/tmp/t/srv-labels.html', html);
  const tab = await (await get('/labels.html?p=' + p + '&tab=1')).text();
  assert.ok(tab.includes('br-printbar'));
});

test('gift note: finished HTML with escaped text', async () => {
  const html = await (await get('/gift-note.html?p=' + enc({t: 'Sam', f: 'Alex <3', m: 'Happy birthday!', o: '#1010', w: '', s: '4x6'}))).text();
  assert.ok(!/<script/i.test(html));
  assert.ok(html.includes('Alex &lt;3') && html.includes('Happy birthday!'));
  fs.writeFileSync('/tmp/t/srv-gift.html', html);
});

test('bad data gives a message, not a crash', async () => {
  assert.equal((await get('/labels.html?p=%%%')).status, 400);
});
