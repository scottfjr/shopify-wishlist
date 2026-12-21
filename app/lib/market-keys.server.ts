import { randomBytes } from "node:crypto";
import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError, logInfo } from "./log.server";

export const MARKET_KEY_NAMESPACE = "$app";
export const MARKET_KEY_METAFIELD = "saved_items_key";

export type MarketKeyRecord = {
  marketId: string;
  marketName: string;
  key: string | null;
};

export type SyncMarketsResult = {
  created: Array<{ marketId: string; marketName: string; key: string }>;
  unchanged: Array<{ marketId: string; marketName: string; key: string }>;
};

const MARKETS_QUERY = `#graphql
  query MarketsWithSavedItemsKey($cursor: String) {
    markets(first: 50, after: $cursor) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        name
        metafield(namespace: "$app", key: "saved_items_key") {
          value
        }
      }
    }
  }
`;

const SET_KEYS_MUTATION = `#graphql
  mutation SetMarketSavedItemsKeys($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        key
        value
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export function generateMarketKey(): string {
  return randomBytes(6).toString("hex");
}

export function resolveRenderedMarketKey(
  metafieldValue: string | null | undefined,
): { marketKey: string | null; resolutionFailed: boolean; savingAvailable: boolean } {
  if (!metafieldValue) {
    logError("market_key_resolution_failed", {
      reason: "missing_saved_items_key",
    });
    return { marketKey: null, resolutionFailed: true, savingAvailable: false };
  }
  return {
    marketKey: metafieldValue,
    resolutionFailed: false,
    savingAvailable: true,
  };
}

async function listMarkets(admin: AdminGraphqlClient): Promise<MarketKeyRecord[]> {
  const markets: MarketKeyRecord[] = [];
  let cursor: string | null = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const data: {
      markets: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          id: string;
          name: string;
          metafield: { value: string } | null;
        }>;
      };
    } = await adminJson(admin, MARKETS_QUERY, { cursor });

    for (const node of data.markets.nodes) {
      markets.push({
        marketId: node.id,
        marketName: node.name,
        key: node.metafield?.value ?? null,
      });
    }

    hasNextPage = data.markets.pageInfo.hasNextPage;
    cursor = data.markets.pageInfo.endCursor;
  }

  return markets;
}

export async function syncMarketKeys(
  admin: AdminGraphqlClient,
): Promise<SyncMarketsResult> {
  try {
    const markets = await listMarkets(admin);
    const created: SyncMarketsResult["created"] = [];
    const unchanged: SyncMarketsResult["unchanged"] = [];
    const writes: Array<{
      ownerId: string;
      namespace: string;
      key: string;
      type: string;
      value: string;
    }> = [];

    for (const market of markets) {
      if (market.key) {
        unchanged.push({
          marketId: market.marketId,
          marketName: market.marketName,
          key: market.key,
        });
        continue;
      }
      const key = generateMarketKey();
      created.push({
        marketId: market.marketId,
        marketName: market.marketName,
        key,
      });
      writes.push({
        ownerId: market.marketId,
        namespace: MARKET_KEY_NAMESPACE,
        key: MARKET_KEY_METAFIELD,
        type: "single_line_text_field",
        value: key,
      });
    }

    for (let index = 0; index < writes.length; index += 25) {
      const batch = writes.slice(index, index + 25);
      const result = await adminJson<{
        metafieldsSet: {
          userErrors: Array<{ field: string[] | null; message: string }>;
        };
      }>(admin, SET_KEYS_MUTATION, { metafields: batch });
      if (result.metafieldsSet.userErrors.length) {
        throw new Error(
          result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
        );
      }
    }

    logInfo("sync_markets_completed", {
      created: created.length,
      unchanged: unchanged.length,
    });
    return { created, unchanged };
  } catch (error) {
    logError("sync_markets_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
