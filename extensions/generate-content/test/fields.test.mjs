import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFields, buildSave, imageChoices, descriptionToHtml } from '../src/fields.js';

const result = {
  data: {
    description: 'Bright and dry.\r\nGreat with oysters.', product_SEO: 'Aplos Ease | NA Spirit\rCalm, herbal, zero proof.',
    country: 'United States', state_province: 'New York', region: '', sub_region: '',
    product_calories: '10', product_sugar_content: '0g', eyes: 'Clear\nbright', product_Story: 'Line one\r\nLine two',
    product_Press: '"Superb" — Wine Enthusiast (2024)', product_Recipes: 'See https://brand.com/recipes for cocktails',
    url_key_Text: 'https://brand.com/p/ease', product_caffeine: '',
    Picture_Whole: '', image_url_front: '',
  },
  gates: { calories: 'VERIFY: label says 15' },
  field_notes: {},
  tags_suggested: ['Vegan', 'Functional'],
  image_candidates: ['https://brand.com/a.jpg', 'http://insecure.jpg', 'https://brand.com/a.jpg'],
};
const product = { descriptionHtml: '', seo: {}, tags: ['vegan'], metafields: { sugar: '0g', eyes: 'Clear' } };

test('maps fields, skips identical and empty values', () => {
  const f = buildFields(product, result);
  const ids = f.map((x) => x.id);
  assert.ok(ids.includes('description'));
  assert.ok(!ids.includes('mf:sugar'), 'same value skipped');
  assert.ok(!ids.includes('mf:caffeine'), 'empty skipped');
  assert.equal(f.find((x) => x.id === 'mf:eyes').value, 'Clear bright');
  assert.equal(f.find((x) => x.id === 'mf:eyes').checked, false, 'existing value not ticked');
  assert.equal(f.find((x) => x.id === 'mf:story').value, 'Line one\nLine two');
  assert.equal(f.find((x) => x.id === 'mf:origin').raw, '["United States","New York"]');
  assert.equal(f.find((x) => x.id === 'mf:recipes').value, 'https://brand.com/recipes');
  assert.ok(!ids.includes('mf:press'), 'no URL in press, so no press link');
  assert.deepEqual(f.find((x) => x.id === 'tags').tags, ['Functional']);
});

test('flagged fields are unticked', () => {
  const cal = buildFields(product, result).find((x) => x.id === 'mf:calories');
  assert.equal(cal.flagged, true);
  assert.equal(cal.checked, false);
});

test('save variables only include ticked fields', () => {
  const f = buildFields(product, result);
  const { save, tags } = buildSave('gid://shopify/Product/1', f, ['https://brand.com/a.jpg'], 'Ease');
  assert.match(save.product.descriptionHtml, /<p>Bright and dry.<\/p>\n<p>Great with oysters.<\/p>/);
  assert.equal(save.product.seo.title, 'Aplos Ease | NA Spirit');
  assert.ok(!save.product.metafields.some((m) => m.key === 'calories'));
  assert.ok(!save.product.metafields.some((m) => m.key === 'eyes'));
  assert.ok(save.product.metafields.some((m) => m.key === 'brand_url' && m.type === 'url'));
  assert.deepEqual(tags, ['Functional']);
  assert.equal(save.media[0].mediaContentType, 'IMAGE');
});

test('images: https only, deduped', () => assert.deepEqual(imageChoices(result), ['https://brand.com/a.jpg']));
test('description escapes html', () => assert.equal(descriptionToHtml('a<b>'), '<div class="br-desc">\n<p>a&lt;b&gt;</p>\n</div>'));
