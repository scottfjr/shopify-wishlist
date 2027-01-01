import '@shopify/ui-extensions';

// @ts-expect-error Shopify generates this module declaration for the extension entry.
declare module './src/ProfileBlock.jsx' {
  const shopify: import('@shopify/ui-extensions/customer-account.profile.block.render').Api;
  const globalThis: { shopify: typeof shopify };
}
