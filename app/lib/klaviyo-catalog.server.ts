import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";

const PRODUCT_TITLE_QUERY = `#graphql
  query SavedItemsProductTitle($id: ID!) {
    product(id: $id) {
      id
      title
    }
  }
`;

function productGid(productId: string): string {
  if (productId.startsWith("gid://shopify/Product/")) return productId;
  return `gid://shopify/Product/${productId}`;
}

export async function readProductTitle(
  admin: AdminGraphqlClient,
  productId: string,
): Promise<string | null> {
  try {
    const data = await adminJson<{
      product: { id: string; title: string } | null;
    }>(admin, PRODUCT_TITLE_QUERY, { id: productGid(productId) });
    const title = data.product?.title?.trim();
    return title ? title : null;
  } catch (error) {
    logError("klaviyo_product_title_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
