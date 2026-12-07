import '@shopify/ui-extensions';

//@ts-ignore
declare module './src/PrintActionExtension.jsx' {
  const shopify: import('@shopify/ui-extensions/admin.product-index.selection-print-action.render').Api;
  const globalThis: { shopify: typeof shopify };
}

//@ts-ignore
declare module './src/labels.js' {
  const shopify: import('@shopify/ui-extensions/admin.product-index.selection-print-action.render').Api;
  const globalThis: { shopify: typeof shopify };
}
