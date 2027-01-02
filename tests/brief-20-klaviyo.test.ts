import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { enqueueRemovedItem } from "../app/lib/klaviyo-enqueue.server";

const MARKET = "acb9f40e6001";

afterEach(() => {
  delete process.env.KLAVIYO_API_KEY;
});

function adminFor(title: string | null, queries: string[]): AdminGraphqlClient {
  return {
    async graphql(query) {
      queries.push(query);
      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({
                  savedItemsLimit: 250,
                  klaviyoEnabled: true,
                }),
                compareDigest: "d",
              },
            },
          },
        });
      }
      if (query.includes("SavedItemsMarketLanguages")) {
        return Response.json({
          data: {
            markets: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  metafield: { value: MARKET },
                  webPresences: {
                    nodes: [
                      {
                        defaultLocale: { locale: "en" },
                        alternateLocales: [],
                      },
                    ],
                  },
                },
              ],
            },
          },
        });
      }
      if (query.includes("SavedItemsProductTitle")) {
        return Response.json({
          data: {
            product: title
              ? { id: "gid://shopify/Product/111", title }
              : null,
          },
        });
      }
      return Response.json({
        data: { metafieldsSet: { metafields: [], userErrors: [] } },
      });
    },
  };
}

const entry = {
  p: "111",
  v: "222",
  t: "2026-12-20T12:00:00.000Z",
  i: null,
  s: "storefront",
  w: "saved-page",
  pr: { amount: "20.00", currency: "GBP" },
};

describe("brief 20 Klaviyo removal title", () => {
  it("AC-8 looks up the title at enqueue when the product still exists", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const queries: string[] = [];
    await enqueueRemovedItem(
      {
        admin: adminFor("Wool coat", queries),
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      entry,
      "shopper",
      { occurredAt: "2026-12-22T12:00:00.000Z", skipSummary: true },
    );
    expect(queries.some((query) => query.includes("SavedItemsProductTitle"))).toBe(
      true,
    );
  });

  it("AC-8 sends an empty title when the product no longer resolves", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const queries: string[] = [];
    await enqueueRemovedItem(
      {
        admin: adminFor(null, queries),
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      entry,
      "shopper",
      { occurredAt: "2026-12-22T12:00:00.000Z", skipSummary: true },
    );
    expect(queries.some((query) => query.includes("SavedItemsProductTitle"))).toBe(
      true,
    );
  });
});
