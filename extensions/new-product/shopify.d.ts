import '@shopify/ui-extensions';

//@ts-ignore
declare module './src/NewProductAction.jsx' {
  const shopify: import('@shopify/ui-extensions/admin.product-index.action.render').Api;
  const globalThis: { shopify: typeof shopify };
}
