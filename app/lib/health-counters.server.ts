import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";

const KEY = "unmatched_market_count";

const READ = `#graphql
  query UnmatchedMarketCount {
    shop {
      id
      metafield(namespace: "$app", key: "unmatched_market_count") {
        value
        compareDigest
      }
    }
  }
`;

const WRITE = `#graphql
  mutation SetUnmatchedMarketCount($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { message code }
    }
  }
`;

export async function readUnmatchedMarketCount(
  admin: AdminGraphqlClient,
): Promise<number | null> {
  try {
    const data = await adminJson<{
      shop: { metafield: { value: string } | null };
    }>(admin, READ);
    if (!data.shop.metafield?.value) return 0;
    const parsed = Number(data.shop.metafield.value);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  } catch (error) {
    logError("unmatched_market_count_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function recordUnmatchedMarket(
  admin: AdminGraphqlClient,
): Promise<void> {
  try {
    const data = await adminJson<{
      shop: {
        id: string;
        metafield: { value: string; compareDigest: string } | null;
      };
    }>(admin, READ);
    const current = data.shop.metafield?.value
      ? Number(data.shop.metafield.value)
      : 0;
    const next =
      Number.isInteger(current) && current >= 0 ? current + 1 : 1;
    await adminJson(admin, WRITE, {
      metafields: [
        {
          ownerId: data.shop.id,
          namespace: "$app",
          key: KEY,
          type: "number_integer",
          value: String(next),
          compareDigest: data.shop.metafield?.compareDigest ?? null,
        },
      ],
    });
  } catch (error) {
    logError("unmatched_market_count_write_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
