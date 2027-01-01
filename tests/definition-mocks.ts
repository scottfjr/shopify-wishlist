// Existing tests assume the store already has the definitions earlier
// briefs created. Reply as present so those tests keep covering their
// original paths. Round 5 tests omit this helper and start with none.
export function existingDefinitionResponse(query: string): Response | null {
  if (query.includes("SettingsChangeLogDefinition")) {
    return Response.json({
      data: {
        metaobjectDefinitionByType: {
          id: "gid://shopify/MetaobjectDefinition/1",
        },
      },
    });
  }
  if (query.includes("EnsureSettingsChangeDefinition")) {
    return Response.json({
      data: {
        metaobjectDefinitionCreate: {
          metaobjectDefinition: { id: "gid://shopify/MetaobjectDefinition/1" },
          userErrors: [],
        },
      },
    });
  }
  // Create names contain the lookup names, so match mutations first.
  if (query.includes("EnsurePrivacyDefinition")) {
    return Response.json({
      data: {
        metaobjectDefinitionCreate: {
          metaobjectDefinition: { id: "gid://shopify/MetaobjectDefinition/privacy" },
          userErrors: [],
        },
      },
    });
  }
  if (query.includes("PrivacyDefinition")) {
    return Response.json({
      data: {
        metaobjectDefinitionByType: {
          id: "gid://shopify/MetaobjectDefinition/privacy",
        },
      },
    });
  }
  // Create names contain the query names, so match mutations first.
  if (
    query.includes("CreateShopSettingsDefinition") ||
    query.includes("CreateMarketKeyDefinition") ||
    query.includes("CreateCustomerSavedItemsDefinition")
  ) {
    return Response.json({
      data: {
        metafieldDefinitionCreate: {
          createdDefinition: { id: "gid://shopify/MetafieldDefinition/1" },
          userErrors: [],
        },
      },
    });
  }
  if (
    query.includes("ShopSettingsDefinition") ||
    query.includes("MarketKeyDefinition") ||
    query.includes("CustomerSavedItemsDefinition")
  ) {
    return Response.json({
      data: {
        metafieldDefinitions: {
          nodes: [{ id: "gid://shopify/MetafieldDefinition/1" }],
        },
      },
    });
  }
  return null;
}
