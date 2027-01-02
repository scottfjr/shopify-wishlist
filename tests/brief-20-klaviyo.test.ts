import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { enqueueRemovedItem } from "../app/lib/klaviyo-enqueue.server";

const MARKET = "acb9f40e6001";

afterEach(() => {
  delete process.env.KLAVIYO_API_KEY;
});

describe("brief 20 Klaviyo removal from the entry", () => {
  it("AC-8 sends an empty title and skips the product lookup", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const queries: string[] = [];
    const admin: AdminGraphqlClient = {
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
          throw new Error("title lookup is forbidden for page removals");
        }
        return Response.json({ data: {} });
      },
    };

    await enqueueRemovedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      {
        p: "111",
        v: "222",
        t: "2026-12-20T12:00:00.000Z",
        i: null,
        s: "storefront",
        w: "saved-page",
        pr: { amount: "20.00", currency: "GBP" },
      },
      "shopper",
      {
        occurredAt: "2026-12-22T12:00:00.000Z",
        skipSummary: true,
        titleFromEntry: true,
      },
    );

    expect(queries.some((query) => query.includes("SavedItemsProductTitle"))).toBe(
      false,
    );
  });
});
