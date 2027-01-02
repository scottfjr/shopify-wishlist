// Existing tests assume the store already has the definitions earlier
// briefs created. Reply as present so those tests keep covering their
// original paths. Round 5 tests omit this helper and start with none.
const writtenTombstones = new Map<
  string,
  { hash: string; completedAt: string | null }
>();

export function resetErasureTombstoneMocksForTests(): void {
  writtenTombstones.clear();
}

export function hardeningQueryResponse(
  query: string,
  variables?: Record<string, unknown>,
): Response | null {
  if (query.includes("EnsureErasureTombstoneDefinition")) {
    return Response.json({
      data: {
        metaobjectDefinitionCreate: {
          metaobjectDefinition: { id: "gid://shopify/MetaobjectDefinition/tombstone" },
          userErrors: [],
        },
      },
    });
  }
  if (query.includes("ErasureTombstoneDefinition")) {
    return Response.json({
      data: {
        metaobjectDefinitionByType: {
          id: "gid://shopify/MetaobjectDefinition/tombstone",
          fieldDefinitions: [{ key: "customer_hash" }, { key: "completed_at" }],
        },
      },
    });
  }
  if (query.includes("ErasureTombstoneShop")) {
    return Response.json({
      data: { shop: { myshopifyDomain: "shop.myshopify.com" } },
    });
  }
  if (query.includes("ReadErasureTombstone")) {
    const handle = String(
      (variables?.handle as { handle?: string } | undefined)?.handle ?? "",
    );
    const stored = writtenTombstones.get(handle);
    return Response.json({
      data: {
        metaobjectByHandle: stored
          ? {
              id: `gid://shopify/Metaobject/${handle}`,
              handle,
              fields: [
                { key: "customer_hash", value: stored.hash },
                ...(stored.completedAt
                  ? [{ key: "completed_at", value: stored.completedAt }]
                  : []),
              ],
            }
          : null,
      },
    });
  }
  if (query.includes("ListErasureTombstones")) {
    return Response.json({
      data: {
        metaobjects: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
        },
      },
    });
  }
  if (query.includes("CreateErasureTombstone")) {
    const metaobject = variables?.metaobject as
      | { handle?: string; fields?: Array<{ key: string; value: string }> }
      | undefined;
    const handle = String(metaobject?.handle ?? "");
    const hash =
      metaobject?.fields?.find((field) => field.key === "customer_hash")?.value ??
      handle;
    if (handle) writtenTombstones.set(handle, { hash, completedAt: null });
    return Response.json({
      data: {
        metaobjectCreate: {
          metaobject: { id: `gid://shopify/Metaobject/${handle}`, handle },
          userErrors: [],
        },
      },
    });
  }
  if (query.includes("UpdateErasureTombstone")) {
    const fields = ((variables?.metaobject as { fields?: Array<{ key: string; value: string }> })
      ?.fields ?? []) as Array<{ key: string; value: string }>;
    const completed = fields.find((field) => field.key === "completed_at")?.value;
    if (completed) {
      for (const [handle, stored] of writtenTombstones) {
        writtenTombstones.set(handle, { ...stored, completedAt: completed });
      }
    }
    return Response.json({
      data: {
        metaobjectUpdate: {
          metaobject: { id: "tombstone" },
          userErrors: [],
        },
      },
    });
  }
  if (query.includes("DeleteErasureTombstone")) {
    return Response.json({
      data: {
        metaobjectDelete: { deletedId: "tombstone", userErrors: [] },
      },
    });
  }
  if (query.includes("SetUnresolvedCreateTimes")) {
    return Response.json({
      data: { metafieldsSet: { userErrors: [] } },
    });
  }
  if (query.includes("UnresolvedCreateTimes")) {
    return Response.json({
      data: {
        shop: {
          id: "gid://shopify/Shop/1",
          metafield: null,
        },
      },
    });
  }
  return null;
}

export function existingDefinitionResponse(
  query: string,
  variables?: Record<string, unknown>,
): Response | null {
  const hardening = hardeningQueryResponse(query, variables);
  if (hardening) return hardening;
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
