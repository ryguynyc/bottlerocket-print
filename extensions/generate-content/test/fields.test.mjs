import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFields, buildSave, imageChoices, descriptionToHtml, composeDescription, mapTags, styleTag, paletteFor, originRaw, photoHints, freshReview, applyLabelAbv, cleanUrl, packNote } from '../src/fields.js';

const result = {
  data: {
    description: 'Pale gold, dry, light-bodied, citrus, pine', product_SEO: 'Aplos Ease | NA Spirit\rCalm, herbal, zero proof.',
    country: 'United States', state_province: 'New York', region: '', sub_region: '',
    product_calories: '10', product_sugar_content: '0g', eyes: 'Clear\nbright', product_Story: 'Line one\r\nLine two',
    product_Press: '"Superb" — Wine Enthusiast (2024)', product_Recipes: 'See https://brand.com/recipes for cocktails',
    url_key_Text: 'https://brand.com/p/ease', product_caffeine: '',
    Picture_Whole: '', image_url_front: '',
  },
  gates: { calories: 'VERIFY: label says 15' },
  field_notes: {},
  tags_suggested: ['Vegan', 'Functional', 'Bitter is Better'],
  image_candidates: ['https://brand.com/a.jpg', 'http://insecure.jpg', 'https://brand.com/a.jpg'],
};
const product = { descriptionHtml: '', seo: {}, tags: ['vegan'], metafields: { sugar: '0g', eyes: 'Clear' } };

test('maps fields, skips identical and empty values', () => {
  const f = buildFields(product, result);
  const ids = f.map((x) => x.id);
  assert.ok(!ids.includes('description'));
  assert.equal(f.find((x) => x.id === 'mf:style_line').value, 'Pale gold, dry, light-bodied, citrus, pine');
  assert.ok(f.find((x) => x.id === 'compose').checked && f.find((x) => x.id === 'compose').locked, 'description is always rebuilt');
  assert.ok(!ids.includes('mf:sugar'), 'same value skipped');
  assert.ok(!ids.includes('mf:caffeine'), 'empty skipped');
  assert.equal(f.find((x) => x.id === 'mf:eyes').value, 'Clear bright');
  assert.equal(f.find((x) => x.id === 'mf:eyes').checked, false, 'existing value not ticked');
  assert.equal(f.find((x) => x.id === 'mf:story').value, 'Line one\nLine two');
  assert.equal(f.find((x) => x.id === 'mf:origin').raw, '["United States","New York"]');
  assert.equal(f.find((x) => x.id === 'mf:recipes').value, 'https://brand.com/recipes');
  assert.ok(!ids.includes('mf:press'), 'no URL in press, so no press link');
  assert.deepEqual(f.find((x) => x.id === 'tags').tags, ['mood:bitter-is-better', 'country:United States'], 'vegan already tagged, Functional has no store mood');
  assert.equal(f.find((x) => x.id === 'mf:diet').value, 'Vegan');
});

test('flagged fields are unticked', () => {
  const cal = buildFields(product, result).find((x) => x.id === 'mf:calories');
  assert.equal(cal.flagged, true);
  assert.equal(cal.checked, false);
});

test('save variables only include ticked fields', () => {
  const f = buildFields(product, result);
  const { save, tags } = buildSave('gid://shopify/Product/1', f, [{ src: 'https://brand.com/a.jpg', alt: 'Ease – bottle photo' }], 'Ease', product.metafields);
  assert.match(save.product.descriptionHtml, /^<div class="br-desc">\n<p>United States  New York<\/p>\n<p>Pale gold, dry, light-bodied, citrus, pine<\/p>\n<p>Vegan<\/p>\n<p>Sugar Content 0g<\/p>/, 'flagged calories left out');
  assert.match(save.product.descriptionHtml, /<strong>Eyes:<\/strong> Clear<\/li>/, 'keeps current eyes (not replaced)');
  assert.match(save.product.descriptionHtml, /<h3>Product Story<\/h3>\n<p>Line one<\/p>\n<p>Line two<\/p>/);
  assert.equal(save.media[0].alt, 'Ease – bottle photo');
  assert.equal(save.product.seo.title, 'Aplos Ease | NA Spirit');
  assert.ok(!save.product.metafields.some((m) => m.key === 'calories'));
  assert.ok(!save.product.metafields.some((m) => m.key === 'eyes'));
  assert.ok(save.product.metafields.some((m) => m.key === 'brand_url' && m.type === 'url'));
  assert.deepEqual(tags, ['mood:bitter-is-better', 'country:United States', 'photos-queue']);
  assert.equal(save.media[0].mediaContentType, 'IMAGE');
});

test('images: https only, deduped', () => assert.deepEqual(imageChoices(result), ['https://brand.com/a.jpg']));
test('description escapes html', () => assert.equal(descriptionToHtml('a<b>'), '<div class="br-desc">\n<p>a&lt;b&gt;</p>\n</div>'));

test('compose matches the migrated layout', () => {
  const html = composeDescription({ made_from: 'Filtered water', origin: '["United States","New York"]', style_line: 'Clear, dry', diet: 'Vegan', abv: '0.0', sugar: '0g', calories: '10', function: 'Relax', eyes: 'Clear', nose: 'Yuzu', story: 'A story.', be_aware: 'Contains: hemp.' });
  assert.equal(html, '<div class="br-desc">\n<p>Filtered water</p>\n<p>United States  New York</p>\n<p>Clear, dry</p>\n<p>Vegan</p>\n<p>ABV 0.0 Sugar Content 0g Calories 10 Function Relax</p>\n<ul class="br-notes">\n<li>\n<strong>Eyes:</strong> Clear</li>\n<li>\n<strong>Nose:</strong> Yuzu</li>\n</ul>\n<h3>Product Story</h3>\n<p>A story.</p>\n<p>Contains: hemp.</p>\n</div>');
});
test('mapTags', () => assert.deepEqual(mapTags(['Luxury', 'Organic', 'Gift'], 'U.S.A.'), { tags: ['mood:luxurious', 'Organic', 'country:United States'], diet: ['Organic'] }));

test('productKeywords + pickPhotos: the Newblood red, not its white sibling', async () => {
  const {productKeywords, pickPhotos} = await import('../src/fields.js');
  const kw = productKeywords('Newblood NA Red Blend', 'https://nuganestate.com.au/product/newblood-non-alcoholic-shiraz', 'Newblood');
  assert.ok(kw.includes('shiraz') && kw.includes('red') && !kw.includes('newblood') && !kw.includes('blend'));
  const list = ['red', 'redlabel', 'vineyard', 'rose', 'white'];
  const found = {
    red: {photo: 'upright', score: 13, text: 'NEWBLOOD NON ALCOHOLIC SHIRAZ'},
    redlabel: {photo: 'closeup', score: -1, text: 'NEWBLOOD Shiraz 2022'},
    vineyard: {photo: 'upright', score: 10.2, text: 'x'},
    rose: {photo: 'upright', score: 13, text: 'NEWBLOOD ROSE'},
    white: {photo: 'upright', score: 18, text: 'NEWBLOOD SAUVIGNON BLANC'},
  };
  assert.deepEqual(pickPhotos(list, found, kw), {product: 'red', label: 'redlabel', back: ''});
  // No keyword match on a close-up: no front label picked.
  assert.equal(pickPhotos(['a'], {a: {photo: 'closeup', score: -1, text: 'OTHER'}}, kw).label, '');
});

test('mediaMoves: a lone new front label goes after the bottle, map last', async () => {
  const {mediaMoves} = await import('../src/fields.js');
  const moves = mediaMoves([{id: 'b', alt: 'X – bottle photo'}, {id: 'm', alt: 'X – origin map'}, {id: 'l', alt: 'X – front label'}]);
  assert.deepEqual(moves.map((m) => m.id), ['b', 'l', 'm']);
});

test('ABV from the bridge is offered like any other field', async () => {
  const {buildFields} = await import('../src/fields.js');
  const f = buildFields({metafields: {}, tags: []}, {data: {product_abv_proof: '<0.5%'}, field_notes: {abv_class: 'From the maker: "<0.5% ABV"'}}).find((x) => x.id === 'mf:abv');
  assert.ok(f && f.checked && /From the maker/.test(f.note));
});

test('category tag and colour follow the store', () => {
  assert.equal(styleTag('Wine', [], 'Deep ruby Newblood Red'), 'Red');
  assert.equal(styleTag('Wine Proxy', [], 'Pale salmon pink'), 'Rose');
  assert.equal(styleTag('Wine', [], 'Pale straw, sparkling brut'), 'Sparkling');
  assert.equal(styleTag('Wine', ['White'], 'ruby'), '');
  assert.equal(styleTag('Ready-to-Drink', [], ''), 'Ready-To-Drink');
  assert.equal(styleTag('Spirits', [], 'amber'), '');
  assert.equal(paletteFor('Wine', ['Red'], ''), 'red_wine');
  assert.equal(paletteFor('Wine', ['Sparkling'], 'Oddbird Rosé'), 'rose');
  assert.equal(paletteFor('Wine Proxy', ['White'], ''), 'white_wine');
  assert.equal(paletteFor('Tea', [], ''), 'tea_kombucha');
  assert.equal(paletteFor('Mixers', [], ''), 'rtd');
  assert.equal(paletteFor('Beer', [], ''), 'beer');
});

test('asks for the origin when the maker gives none, and tags the typed country', () => {
  const f = buildFields({ title: 'Juni', tags: [], metafields: {} }, { data: { product_Story: 'x' } });
  const o = f.find((x) => x.id === 'mf:origin');
  assert.ok(o && o.ask && !o.checked);
  const typed = { ...o, value: 'USA > California', raw: originRaw('USA > California'), checked: true };
  const { save, tags } = buildSave('gid://shopify/Product/1', [typed], [], '', {});
  assert.deepEqual(JSON.parse(save.product.metafields[0].value), ['United States', 'California']);
  assert.ok(tags.includes('country:United States'));
});

test('photo job hints come from what Generate found', () => {
  const fields = [
    { id: 'mf:brand_url', raw: 'https://woodys.wine/products/x' },
    { id: 'mf:origin', raw: '[]' },
    { id: 'mf:origin', raw: '["United States","California"]', ask: true },
    { id: 'mf:palette', raw: 'rose' },
  ];
  assert.deepEqual(photoHints(fields, { metafields: {} }, ''), { brand_url: 'https://woodys.wine/products/x', origin: ['United States', 'California'], palette: 'rose' });
  assert.deepEqual(photoHints([], { metafields: { origin: '["France"]', palette: 'red_wine' } }, 'https://maker.com/p'), { brand_url: 'https://maker.com/p', origin: ['France'], palette: 'red_wine' });
});

test('only a review made by this window counts', () => {
  const now = Date.parse('2026-12-14T18:40:00Z');
  assert.ok(freshReview(JSON.stringify({ created: '2026-12-14T18:41:30Z', slots: { bottle: {} } }), now));
  assert.equal(freshReview(JSON.stringify({ created: '2026-12-14T17:00:00Z', slots: { bottle: {} } }), now), null);
  assert.equal(freshReview('', now), null);
});

test('the bottle label ABV wins over the site', () => {
  const site = [{ id: 'mf:abv', key: 'abv', kind: 'metafield', type: 'single_line_text_field', value: '0.5%', raw: '0.5%', checked: true, current: '' }];
  const out = applyLabelAbv(site, { metafields: {} }, { value: '0.0%', quote: '0% ABV' });
  assert.equal(out[0].value, '0.0%'); assert.equal(out[0].raw, '0.0%'); assert.equal(out[0].checked, true);
  const added = applyLabelAbv([], { metafields: {} }, { value: '<0.5%', quote: 'ALC <0.5% VOL' });
  assert.equal(added[0].value, '<0.5%');
  assert.equal(applyLabelAbv([], { metafields: { abv: '<0.5%' } }, { value: '<0.5%', quote: '' }).length, 0);
  assert.deepEqual(applyLabelAbv(site, null, null), site);
});

test('sparkling rosé gets the Sparkling tag', () => {
  assert.equal(styleTag('Wine Proxy', [], 'Pale pink', 'carbonated A dry sparkling rosé'), 'Sparkling');
  assert.equal(styleTag('Wine Proxy', [], 'Pale pink', 'still'), 'Rose');
});

test('maker links lose ?variant= and flag a pack size', () => {
  assert.equal(cleanUrl('https://woodys.wine/products/woodys-mini-rose-187ml-24-pack?variant=488280484'), 'https://woodys.wine/products/woodys-mini-rose-187ml-24-pack');
  assert.match(packNote('https://woodys.wine/products/woodys-mini-rose-187ml-24-pack', "Woody's Rose"), /24-pack/);
  assert.equal(packNote('https://x.com/products/ipa-6-pack', 'IPA 6-Pack'), '');
  assert.equal(packNote('https://x.com/products/ipa', 'IPA'), '');
});
