import { describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  resolveRenderedMarketKey,
  syncMarketKeys,
} from "../app/lib/market-keys.server";

type MarketRow = {
  id: string;
  name: string;
  key: string | null;
};

function mockAdmin(markets: MarketRow[]): {
  admin: AdminGraphqlClient;
  writes: Array<Record<string, unknown>>;
} {
  const writes: Array<Record<string, unknown>> = [];
  const admin: AdminGraphqlClient = {
    async graphql(query, options) {
      if (query.includes("MarketsWithSavedItemsKey")) {
        return Response.json({
          data: {
            markets: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: markets.map((market) => ({
                id: market.id,
                name: market.name,
                metafield: market.key ? { value: market.key } : null,
              })),
            },
          },
        });
      }

      if (query.includes("SetMarketSavedItemsKeys")) {
        const metafields = (options?.variables?.metafields ?? []) as Array<{
          ownerId: string;
          value: string;
        }>;
        for (const field of metafields) {
          writes.push(field);
          const market = markets.find((row) => row.id === field.ownerId);
          if (market) market.key = field.value;
        }
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
        });
      }

      throw new Error(`Unexpected query: ${query}`);
    },
  };

  return { admin, writes };
}

describe("AC-5 sync markets writes keys and is idempotent", () => {
  it("AC-5 creates a key for every market missing one and changes nothing on re-run", async () => {
    const markets: MarketRow[] = [
      { id: "gid://shopify/Market/1", name: "Primary", key: null },
      { id: "gid://shopify/Market/2", name: "EU", key: "existingkey1" },
    ];
    const { admin, writes } = mockAdmin(markets);

    const first = await syncMarketKeys(admin);
    expect(first.created).toHaveLength(1);
    expect(first.created[0]?.marketId).toBe("gid://shopify/Market/1");
    expect(first.unchanged).toHaveLength(1);
    expect(markets[0]?.key).toBeTruthy();
    expect(markets[1]?.key).toBe("existingkey1");
    expect(writes).toHaveLength(1);

    const second = await syncMarketKeys(admin);
    expect(second.created).toHaveLength(0);
    expect(second.unchanged).toHaveLength(2);
    expect(writes).toHaveLength(1);
    expect(markets[1]?.key).toBe("existingkey1");
  });
});

describe("AC-6 deleted market key is recreated", () => {
  it("AC-6 creates a new key when a market metafield is missing", async () => {
    const markets: MarketRow[] = [
      { id: "gid://shopify/Market/1", name: "Primary", key: "oldkey" },
    ];
    const { admin } = mockAdmin(markets);
    markets[0]!.key = null;

    const result = await syncMarketKeys(admin);
    expect(result.created).toHaveLength(1);
    expect(markets[0]?.key).toBeTruthy();
    expect(markets[0]?.key).not.toBe("oldkey");
  });
});

describe("AC-9 market key resolution fails soft", () => {
  it("AC-9 returns an empty unavailable state when the key is missing", () => {
    expect(resolveRenderedMarketKey(null)).toEqual({
      marketKey: null,
      resolutionFailed: true,
      savingAvailable: false,
    });
  });
});
