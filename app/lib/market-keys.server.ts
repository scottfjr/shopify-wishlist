import { randomBytes } from "node:crypto";
import { adminJson, type AdminGraphqlClient } from "./admin";
import { settleDefinitionCreate } from "./definition-create.server";
import { logError, logInfo } from "./log.server";

export const MARKET_KEY_NAMESPACE = "$app";
export const MARKET_KEY_METAFIELD = "saved_items_key";
const MAX_CREATE_ATTEMPTS = 3;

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

const MARKET_KEY_QUERY = `#graphql
  query MarketSavedItemsKey($id: ID!) {
    market(id: $id) {
      id
      name
      metafield(namespace: "$app", key: "saved_items_key") {
        value
      }
    }
  }
`;

const MARKET_KEY_DEFINITION_QUERY = `#graphql
  query MarketKeyDefinition {
    metafieldDefinitions(
      first: 1
      ownerType: MARKET
      namespace: "$app"
      key: "saved_items_key"
    ) {
      nodes {
        id
      }
    }
  }
`;

const CREATE_MARKET_KEY_DEFINITION_MUTATION = `#graphql
  mutation CreateMarketKeyDefinition(
    $definition: MetafieldDefinitionInput!
  ) {
    metafieldDefinitionCreate(definition: $definition) {
      createdDefinition {
        id
      }
      userErrors {
        field
        message
        code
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
        code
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

export async function listMarketKeys(
  admin: AdminGraphqlClient,
): Promise<MarketKeyRecord[]> {
  return listMarkets(admin);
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

async function readMarketKey(
  admin: AdminGraphqlClient,
  marketId: string,
): Promise<string | null> {
  const data = await adminJson<{
    market: { metafield: { value: string } | null } | null;
  }>(admin, MARKET_KEY_QUERY, { id: marketId });
  return data.market?.metafield?.value ?? null;
}

function isStaleWrite(
  userErrors: Array<{ code?: string | null; message: string }>,
): boolean {
  return userErrors.some(
    (error) =>
      error.code === "STALE_OBJECT" || error.code === "TAKEN",
  );
}

export const MARKET_KEY_DEFINITION_TYPE = "$app:saved_items_key";

export async function ensureMarketKeyDefinition(
  admin: AdminGraphqlClient,
): Promise<void> {
  const existing = await adminJson<{
    metafieldDefinitions: { nodes: Array<{ id: string }> };
  }>(admin, MARKET_KEY_DEFINITION_QUERY);
  if (existing.metafieldDefinitions.nodes.length > 0) return;

  const created = await adminJson<{
    metafieldDefinitionCreate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CREATE_MARKET_KEY_DEFINITION_MUTATION, {
    definition: {
      name: "Saved items key",
      namespace: MARKET_KEY_NAMESPACE,
      key: MARKET_KEY_METAFIELD,
      type: "single_line_text_field",
      ownerType: "MARKET",
      description: "Opaque key that identifies this market's saved-items list",
      access: {
        admin: "MERCHANT_READ",
        storefront: "PUBLIC_READ",
      },
    },
  });

  settleDefinitionCreate(
    MARKET_KEY_DEFINITION_TYPE,
    created.metafieldDefinitionCreate.userErrors,
  );
}

export async function syncMarketKeys(
  admin: AdminGraphqlClient,
): Promise<SyncMarketsResult> {
  try {
    await ensureMarketKeyDefinition(admin);
    const markets = await listMarkets(admin);
    const created: SyncMarketsResult["created"] = [];
    const unchanged: SyncMarketsResult["unchanged"] = [];

    for (const market of markets) {
      if (market.key) {
        unchanged.push({
          marketId: market.marketId,
          marketName: market.marketName,
          key: market.key,
        });
        continue;
      }

      let settled = false;
      for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt += 1) {
        // Re-read immediately before writing so a concurrent sync that already
        // stored a key is observed, then create only if the metafield is still
        // absent. compareDigest: null makes that create fail instead of
        // overwriting a key written between the re-read and this mutation.
        const currentKey = await readMarketKey(admin, market.marketId);
        if (currentKey) {
          unchanged.push({
            marketId: market.marketId,
            marketName: market.marketName,
            key: currentKey,
          });
          settled = true;
          break;
        }

        const key = generateMarketKey();
        const result = await adminJson<{
          metafieldsSet: {
            userErrors: Array<{
              field: string[] | null;
              message: string;
              code?: string | null;
            }>;
          };
        }>(admin, SET_KEYS_MUTATION, {
          metafields: [
            {
              ownerId: market.marketId,
              namespace: MARKET_KEY_NAMESPACE,
              key: MARKET_KEY_METAFIELD,
              type: "single_line_text_field",
              value: key,
              compareDigest: null,
            },
          ],
        });

        if (!result.metafieldsSet.userErrors.length) {
          created.push({
            marketId: market.marketId,
            marketName: market.marketName,
            key,
          });
          settled = true;
          break;
        }

        if (!isStaleWrite(result.metafieldsSet.userErrors)) {
          throw new Error(
            result.metafieldsSet.userErrors
              .map((error) => error.message)
              .join("; "),
          );
        }
      }

      if (!settled) {
        const survivingKey = await readMarketKey(admin, market.marketId);
        if (!survivingKey) {
          throw new Error(
            `Could not create a saved-items key for market ${market.marketId}`,
          );
        }
        unchanged.push({
          marketId: market.marketId,
          marketName: market.marketName,
          key: survivingKey,
        });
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
