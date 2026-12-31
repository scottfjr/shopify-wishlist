import { adminJson, type AdminGraphqlClient } from "./admin";
import {
  loadMarketPublications,
  productPublishedInMarket,
} from "./import-catalog.server";
import { logError } from "./log.server";
import type { CatalogLookup } from "./admin-presentation";

const NODES_QUERY = `#graphql
  query SavedProductCatalog($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        title
        status
      }
    }
  }
`;

function numericId(gid: string): string {
  return gid.slice(gid.lastIndexOf("/") + 1);
}

function productGid(productId: string): string {
  return productId.startsWith("gid://")
    ? productId
    : `gid://shopify/Product/${productId}`;
}

export async function lookupSavedProducts(
  admin: AdminGraphqlClient,
  productIds: string[],
  marketKey: string,
): Promise<CatalogLookup[]> {
  const unique = [...new Set(productIds)];
  if (!unique.length) return [];

  const found = new Map<
    string,
    { title: string; status: string }
  >();
  try {
    for (let offset = 0; offset < unique.length; offset += 50) {
      const ids = unique.slice(offset, offset + 50).map(productGid);
      const data = await adminJson<{
        nodes: Array<{
          id?: string;
          title?: string;
          status?: string;
        } | null>;
      }>(admin, NODES_QUERY, { ids });
      for (const node of data.nodes) {
        if (!node?.id || typeof node.title !== "string" || !node.status) {
          continue;
        }
        found.set(numericId(node.id), {
          title: node.title,
          status: node.status,
        });
      }
    }
  } catch (error) {
    logError("admin_product_lookup_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return unique.map((productId) => ({
      productId,
      title: null,
      available: true,
    }));
  }

  let publicationIds: string[] = [];
  try {
    const markets = await loadMarketPublications(admin);
    publicationIds = markets.get(marketKey)?.publicationIds ?? [];
  } catch (error) {
    logError("admin_market_publication_lookup_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const rows: CatalogLookup[] = [];
  for (const productId of unique) {
    const product = found.get(productId);
    if (!product) {
      rows.push({ productId, title: null, available: false });
      continue;
    }
    if (product.status === "DRAFT" || product.status === "ARCHIVED") {
      rows.push({ productId, title: product.title, available: false });
      continue;
    }
    let published = true;
    try {
      published = await productPublishedInMarket(
        admin,
        productId,
        publicationIds,
      );
    } catch (error) {
      logError("admin_product_publication_failed", {
        productId,
        error: error instanceof Error ? error.message : String(error),
      });
      published = true;
    }
    rows.push({
      productId,
      title: product.title,
      available: published,
    });
  }
  return rows;
}
