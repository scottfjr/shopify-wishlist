import { adminJson, type AdminGraphqlClient } from "./admin";
import { isMarketKey } from "./saved-items-ids";
import type { AdminRequest } from "./saved-items.server";
import type { ImportOperation } from "./import-validate.server";

export type CatalogProduct = {
  id: string;
  status: string;
};

export type MarketPublication = {
  marketId: string;
  publicationIds: string[];
};

const MARKETS_QUERY = `#graphql
  query ImportMarketsWithCatalogs($cursor: String) {
    markets(first: 50, after: $cursor) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        metafield(namespace: "$app", key: "saved_items_key") {
          value
        }
        catalogs(first: 20) {
          nodes {
            ... on MarketCatalog {
              status
              publication {
                id
              }
            }
          }
        }
      }
    }
  }
`;

const CUSTOMER_QUERY = `#graphql
  query ImportCustomer($id: ID!) {
    customer(id: $id) {
      id
    }
  }
`;

const PRODUCT_QUERY = `#graphql
  query ImportProduct($id: ID!) {
    product(id: $id) {
      id
      status
    }
  }
`;

const VARIANT_QUERY = `#graphql
  query ImportProductVariant($id: ID!) {
    productVariant(id: $id) {
      id
      product {
        id
      }
    }
  }
`;

const PUBLISHED_QUERY = `#graphql
  query ImportProductPublished($id: ID!, $publicationId: ID!) {
    product(id: $id) {
      publishedOnPublication(publicationId: $publicationId)
    }
  }
`;

function numericId(gid: string): string {
  return gid.slice(gid.lastIndexOf("/") + 1);
}

export async function loadMarketPublications(
  admin: AdminGraphqlClient,
  request: AdminRequest = adminJson,
): Promise<Map<string, MarketPublication>> {
  const markets = new Map<string, MarketPublication>();
  let cursor: string | null = null;
  let hasNextPage = true;
  while (hasNextPage) {
    const data: {
      markets: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          id: string;
          metafield: { value: string } | null;
          catalogs: {
            nodes: Array<{
              status?: string;
              publication?: { id: string } | null;
            }>;
          };
        }>;
      };
    } = await request(admin, MARKETS_QUERY, { cursor });

    for (const node of data.markets.nodes) {
      const key = node.metafield?.value;
      if (!key || !isMarketKey(key)) continue;
      const publicationIds = node.catalogs.nodes
        .filter((catalog) => catalog.status !== "ARCHIVED")
        .map((catalog) => catalog.publication?.id)
        .filter((id): id is string => Boolean(id));
      markets.set(key, { marketId: node.id, publicationIds });
    }
    hasNextPage = data.markets.pageInfo.hasNextPage;
    cursor = data.markets.pageInfo.endCursor;
  }
  return markets;
}

export async function customerExists(
  admin: AdminGraphqlClient,
  customerId: string,
  request: AdminRequest = adminJson,
): Promise<boolean> {
  const data = await request<{ customer: { id: string } | null }>(
    admin,
    CUSTOMER_QUERY,
    { id: `gid://shopify/Customer/${customerId}` },
  );
  return Boolean(data.customer?.id);
}

export async function readProduct(
  admin: AdminGraphqlClient,
  productId: string,
  request: AdminRequest = adminJson,
): Promise<CatalogProduct | null> {
  const data = await request<{
    product: { id: string; status: string } | null;
  }>(admin, PRODUCT_QUERY, { id: `gid://shopify/Product/${productId}` });
  if (!data.product) return null;
  return { id: numericId(data.product.id), status: data.product.status };
}

export async function variantBelongsToProduct(
  admin: AdminGraphqlClient,
  variantId: string,
  productId: string,
  request: AdminRequest = adminJson,
): Promise<boolean> {
  const data = await request<{
    productVariant: { id: string; product: { id: string } } | null;
  }>(admin, VARIANT_QUERY, {
    id: `gid://shopify/ProductVariant/${variantId}`,
  });
  if (!data.productVariant) return false;
  return numericId(data.productVariant.product.id) === productId;
}

export async function productPublishedInMarket(
  admin: AdminGraphqlClient,
  productId: string,
  publicationIds: string[],
  request: AdminRequest = adminJson,
): Promise<boolean> {
  if (!publicationIds.length) return true;
  for (const publicationId of publicationIds) {
    const data = await request<{
      product: { publishedOnPublication: boolean } | null;
    }>(admin, PUBLISHED_QUERY, {
      id: `gid://shopify/Product/${productId}`,
      publicationId,
    });
    if (!data.product?.publishedOnPublication) return false;
  }
  return true;
}

export type OperationRejection =
  | "unknown customer"
  | "unknown product or variant"
  | "product not sold in that market"
  | "unknown market";

export async function rejectAddReason(
  admin: AdminGraphqlClient,
  operation: ImportOperation,
  markets: Map<string, MarketPublication>,
  caches: {
    customers: Map<string, boolean>;
    products: Map<string, CatalogProduct | null>;
    variants: Map<string, boolean>;
    published: Map<string, boolean>;
  },
  request: AdminRequest = adminJson,
): Promise<OperationRejection | null> {
  const market = markets.get(operation.marketKey);
  if (!market) return "unknown market";

  let knownCustomer = caches.customers.get(operation.customerId);
  if (knownCustomer === undefined) {
    knownCustomer = await customerExists(admin, operation.customerId, request);
    caches.customers.set(operation.customerId, knownCustomer);
  }
  if (!knownCustomer) return "unknown customer";

  let product = caches.products.get(operation.productId);
  if (product === undefined) {
    product = await readProduct(admin, operation.productId, request);
    caches.products.set(operation.productId, product);
  }
  if (!product) return "unknown product or variant";

  if (operation.variantId) {
    const variantKey = `${operation.productId}:${operation.variantId}`;
    let belongs = caches.variants.get(variantKey);
    if (belongs === undefined) {
      belongs = await variantBelongsToProduct(
        admin,
        operation.variantId,
        operation.productId,
        request,
      );
      caches.variants.set(variantKey, belongs);
    }
    if (!belongs) return "unknown product or variant";
  }

  if (product.status === "DRAFT" || product.status === "ARCHIVED") {
    return "product not sold in that market";
  }

  const publishedKey = `${operation.marketKey}:${operation.productId}`;
  let published = caches.published.get(publishedKey);
  if (published === undefined) {
    published = await productPublishedInMarket(
      admin,
      operation.productId,
      market.publicationIds,
      request,
    );
    caches.published.set(publishedKey, published);
  }
  if (!published) return "product not sold in that market";
  return null;
}

export async function rejectDeleteReason(
  admin: AdminGraphqlClient,
  operation: ImportOperation,
  markets: Map<string, MarketPublication>,
  caches: {
    customers: Map<string, boolean>;
  },
  request: AdminRequest = adminJson,
): Promise<OperationRejection | null> {
  const market = markets.get(operation.marketKey);
  if (!market) return "unknown market";
  let knownCustomer = caches.customers.get(operation.customerId);
  if (knownCustomer === undefined) {
    knownCustomer = await customerExists(admin, operation.customerId, request);
    caches.customers.set(operation.customerId, knownCustomer);
  }
  if (!knownCustomer) return "unknown customer";
  return null;
}
