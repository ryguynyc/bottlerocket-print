// Gift details the storefront cart saves as order attributes (theme snippet br-gift.liquid):
// Gift = Yes, Gift wrap = <style> | None, Gift to, Gift from, Gift note.
const attr = (list, key) => {
  const hit = (list || []).find((a) => String(a.key).toLowerCase() === key.toLowerCase());
  return hit ? String(hit.value || '').trim() : '';
};

export function giftFromOrder(order) {
  const a = order?.customAttributes || [];
  const wrapLines = (order?.lineItems?.nodes || []).filter((li) => li.product?.handle === 'gift-wrap' && li.currentQuantity > 0);
  const wrapAttr = attr(a, 'Gift wrap');
  const wrap = wrapLines.length
    ? wrapLines.map((li) => `${li.variantTitle && li.variantTitle !== 'Default Title' ? li.variantTitle : li.title}${li.currentQuantity > 1 ? ` × ${li.currentQuantity}` : ''}`).join(', ')
    : (wrapAttr && wrapAttr !== 'None' ? wrapAttr : '');
  const to = attr(a, 'Gift to');
  const from = attr(a, 'Gift from');
  const message = attr(a, 'Gift note');
  return {order: order?.name || '', wrap, to, from, message, found: Boolean(to || from || message)};
}

export function cardPayload({to, from, message, order, wrap, size}) {
  return {t: to || '', f: from || '', m: (message || '').slice(0, 600), o: order || '', w: wrap || '', s: size === 'letter' ? 'letter' : '4x6'};
}
