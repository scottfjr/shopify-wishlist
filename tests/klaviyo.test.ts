import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  handleBackInStockRequest,
  resetBackInStockRateLimitForTests,
} from "../app/lib/klaviyo-back-in-stock.server";
import {
  backInStockBody,
  createEventBody,
  setKlaviyoTransportForTests,
  subscribeProfileBody,
} from "../app/lib/klaviyo-client.server";
import { klaviyoIsConfigured } from "../app/lib/klaviyo-config.server";
import {
  buildEventPayload,
  profileSummaryProperties,
} from "../app/lib/klaviyo-contract";
import { drainKlaviyoOutbox } from "../app/lib/klaviyo-drain.server";
import { enqueueSavedItem } from "../app/lib/klaviyo-enqueue.server";
import { languageIfEnabled } from "../app/lib/klaviyo-language.server";
import { signAppProxyQuery } from "../app/lib/proxy-auth.server";
import { existingDefinitionResponse } from "./definition-mocks";

const SECRET = "hush";
const NOW = 1_317_327_555;
const MARKET = "acb9f40e6001";

afterEach(() => {
  delete process.env.KLAVIYO_API_KEY;
  delete process.env.KLAVIYO_LIST_ID;
  setKlaviyoTransportForTests(null);
  resetBackInStockRateLimitForTests();
});

function signedQuery(overrides: Record<string, string> = {}): string {
  return signAppProxyQuery(
    {
      shop: "shop-name.myshopify.com",
      logged_in_customer_id: "42",
      path_prefix: "/apps/saved-items",
      timestamp: String(NOW),
      ...overrides,
    },
    SECRET,
  );
}

function settingsAdmin(settings: Record<string, unknown> = {}): AdminGraphqlClient {
  return {
    async graphql(query) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({
                  savedItemsLimit: 250,
                  unavailableItems: "show",
                  backInStockConsentLabels: { en: "Email me about this item" },
                  ...settings,
                }),
                compareDigest: "digest-1",
              },
            },
          },
        });
      }
      if (query.includes("SavedItemsCustomerContact")) {
        return Response.json({
          data: {
            customer: {
              id: "gid://shopify/Customer/42",
              locale: "en",
              defaultEmailAddress: { emailAddress: "shopper@example.com" },
            },
          },
        });
      }
      if (query.includes("KlaviyoConfigurationFault")) {
        return Response.json({
          data: { shop: { metafield: null } },
        });
      }
      return Response.json({ data: {} });
    },
  };
}

describe("Klaviyo configuration", () => {
  it("stays inert without a key or without a list id", () => {
    expect(klaviyoIsConfigured()).toBe(false);
    process.env.KLAVIYO_API_KEY = "pk_test";
    expect(klaviyoIsConfigured()).toBe(false);
    process.env.KLAVIYO_LIST_ID = "LIST1";
    expect(klaviyoIsConfigured()).toBe(true);
  });
});

describe("Klaviyo contract payloads", () => {
  it("builds the v1 event payload and per-market summary keys", () => {
    expect(
      buildEventPayload({
        productId: "111",
        variantId: "222",
        productTitle: "Coat",
        priceWhenSaved: { amount: "20.00", currency: "GBP" },
        marketKey: MARKET,
        language: "en",
        source: "storefront",
        surface: "pdp",
        savedAt: "2026-12-24T10:00:00.000Z",
        historical: false,
      }),
    ).toMatchObject({
      contract_version: 1,
      shopify_product_id: "111",
      size_selected: true,
      historical: false,
    });
    expect(Object.keys(
      buildEventPayload({
        productId: "111",
        variantId: null,
        productTitle: null,
        priceWhenSaved: null,
        marketKey: MARKET,
        language: null,
        source: "storefront",
        surface: "bag",
        savedAt: "2026-12-24T10:00:00.000Z",
        historical: false,
      }),
    ).sort()).toEqual(
      [
        "contract_version",
        "shopify_product_id",
        "shopify_variant_id",
        "product_title",
        "size_selected",
        "price_when_saved",
        "market",
        "language",
        "source",
        "surface",
        "saved_at",
        "historical",
      ].sort(),
    );
    expect(profileSummaryProperties(MARKET, 2, "2026-12-24T10:00:00.000Z")).toEqual({
      [`saved_items_count_${MARKET}`]: 2,
      [`saved_items_last_saved_at_${MARKET}`]: "2026-12-24T10:00:00.000Z",
    });
  });

  it("sends unique_id and backfill on Create Event", () => {
    const body = createEventBody({
      email: "shopper@example.com",
      metric: "Saved Item",
      properties: { historical: true },
      time: "2026-12-24T10:00:00.000Z",
      uniqueId: "evt-1",
      backfill: true,
    }) as {
      data: { attributes: { unique_id: string; backfill: boolean } };
    };
    expect(body.data.attributes.unique_id).toBe("evt-1");
    expect(body.data.attributes.backfill).toBe(true);
  });

  it("uses the Shopify catalog variant id and captured list consent", () => {
    expect(
      backInStockBody({ email: "shopper@example.com", variantId: "222" }),
    ).toMatchObject({
      data: {
        relationships: {
          variant: { data: { id: "$shopify:::$default:::222" } },
        },
      },
    });
    expect(
      subscribeProfileBody({ email: "shopper@example.com", listId: "LIST1" }),
    ).toMatchObject({
      data: {
        attributes: {
          profiles: {
            data: [
              {
                attributes: {
                  subscriptions: { email: { marketing: { consent: "SUBSCRIBED" } } },
                },
              },
            ],
          },
        },
        relationships: { list: { data: { id: "LIST1" } } },
      },
    });
  });
});

describe("language gating", () => {
  it("keeps a locale only when the market enables it", () => {
    expect(languageIfEnabled("en", ["en", "fr"])).toBe("en");
    expect(languageIfEnabled("de", ["en", "fr"])).toBeNull();
  });
});

describe("back-in-stock proxy", () => {
  it("refuses an unsigned request", async () => {
    const response = await handleBackInStockRequest(
      new Request("https://app.example/apps/saved-items/back-in-stock"),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(response.status).toBe(401);
  });

  it("does not offer alerts when the list id is missing", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const query = signedQuery({ marketKey: MARKET, language: "en" });
    const response = await handleBackInStockRequest(
      new Request(
        `https://app.example/apps/saved-items/back-in-stock?${query}`,
      ),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(await response.json()).toMatchObject({ offered: false });
  });

  it("refuses a submit with the consent box unchecked", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    process.env.KLAVIYO_LIST_ID = "LIST1";
    const query = signedQuery();
    const response = await handleBackInStockRequest(
      new Request(`https://app.example/apps/saved-items/back-in-stock?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: MARKET,
          productId: "111",
          variantId: "222",
          consent: false,
          language: "en",
        }),
      }),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "consent_required" });
  });

  it("subscribes a signed-in shopper with the record email, then the list", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    process.env.KLAVIYO_LIST_ID = "LIST1";
    const calls: Array<{ url: string; body: string }> = [];
    setKlaviyoTransportForTests(async (url, init) => {
      calls.push({ url, body: init.body });
      return { status: 202, body: "", retryAfterMs: null };
    });
    const query = signedQuery();
    const response = await handleBackInStockRequest(
      new Request(`https://app.example/apps/saved-items/back-in-stock?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: MARKET,
          productId: "111",
          variantId: "222",
          consent: true,
          language: "en",
          email: "attacker@example.com",
        }),
      }),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.url)).toEqual([
      "https://a.klaviyo.com/api/back-in-stock-subscriptions",
      "https://a.klaviyo.com/api/profile-subscription-bulk-create-jobs",
    ]);
    expect(calls[0]!.body).toContain("shopper@example.com");
    expect(calls[0]!.body).not.toContain("attacker@example.com");
    expect(calls[1]!.body).toContain("SUBSCRIBED");
    expect(calls[1]!.body).toContain("LIST1");
  });

  it("rate-limits a guest email and product pair", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    process.env.KLAVIYO_LIST_ID = "LIST1";
    setKlaviyoTransportForTests(async () => ({
      status: 202,
      body: "",
      retryAfterMs: null,
    }));
    const query = signedQuery({ logged_in_customer_id: "" });
    const body = {
      marketKey: MARKET,
      productId: "111",
      variantId: "222",
      consent: true,
      language: "en",
      email: "guest@example.com",
    };
    for (let i = 0; i < 5; i += 1) {
      const response = await handleBackInStockRequest(
        new Request(`https://app.example/apps/saved-items/back-in-stock?${query}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        SECRET,
        async () => settingsAdmin(),
        NOW,
      );
      expect(response.status).toBe(200);
    }
    const limited = await handleBackInStockRequest(
      new Request(`https://app.example/apps/saved-items/back-in-stock?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(limited.status).toBe(429);
  });

  it("refuses a malformed guest email and treats a duplicate as success", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    process.env.KLAVIYO_LIST_ID = "LIST1";
    const query = signedQuery({ logged_in_customer_id: "" });
    const bad = await handleBackInStockRequest(
      new Request(`https://app.example/apps/saved-items/back-in-stock?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: MARKET,
          productId: "111",
          variantId: "222",
          consent: true,
          language: "en",
          email: "not-an-email",
        }),
      }),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(bad.status).toBe(400);

    setKlaviyoTransportForTests(async (url) => {
      if (url.includes("back-in-stock")) {
        return { status: 409, body: "already subscribed", retryAfterMs: null };
      }
      return { status: 202, body: "", retryAfterMs: null };
    });
    const duplicate = await handleBackInStockRequest(
      new Request(`https://app.example/apps/saved-items/back-in-stock?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: MARKET,
          productId: "111",
          variantId: "222",
          consent: true,
          language: "en",
          email: "guest@example.com",
        }),
      }),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(duplicate.status).toBe(200);
  });

  it("returns cannot_offer when Klaviyo rejects a continue-selling product", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    process.env.KLAVIYO_LIST_ID = "LIST1";
    setKlaviyoTransportForTests(async () => ({
      status: 400,
      body: "Cannot subscribe to a variant that is continue selling",
      retryAfterMs: null,
    }));
    const query = signedQuery();
    const response = await handleBackInStockRequest(
      new Request(`https://app.example/apps/saved-items/back-in-stock?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: MARKET,
          productId: "111",
          variantId: "222",
          consent: true,
          language: "en",
        }),
      }),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "cannot_offer" });
  });
});

describe("outbox enqueue and drain", () => {
  it("does not enqueue when Klaviyo is not configured", async () => {
    let created = 0;
    const admin: AdminGraphqlClient = {
      async graphql(query) {
        if (query.includes("CreateKlaviyoOutboxEntry")) created += 1;
        return Response.json({ data: {} });
      },
    };
    await enqueueSavedItem(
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
        t: "2026-12-24T10:00:00.000Z",
        i: null,
        s: "storefront",
        w: "pdp",
        pr: { amount: "20.00", currency: "GBP" },
      },
    );
    expect(created).toBe(0);
  });

  it("sends a held event with historical true and backfill true", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    process.env.KLAVIYO_LIST_ID = "LIST1";
    const sent: unknown[] = [];
    setKlaviyoTransportForTests(async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return { status: 202, body: "", retryAfterMs: null };
    });

    const handle = "evt-held";
    const enqueuedAt = "2026-12-22T10:00:00.000Z";
    let state = {
      status: "pending",
      attempts: 0,
      lastError: null,
      claimedBy: null,
      claimedAt: null,
      sentAt: null,
      nextAttemptAt: null,
    };
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
        const existing = existingDefinitionResponse(query);
        if (existing) return existing;
        if (query.includes("KlaviyoOutboxDefinition")) {
          return Response.json({
            data: { metaobjectDefinitionByType: { id: "def" } },
          });
        }
        if (query.includes("ListKlaviyoOutbox")) {
          return Response.json({
            data: {
              metaobjects: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: "gid://shopify/Metaobject/1",
                    handle,
                    fields: [
                      { key: "event_id", value: handle },
                      { key: "message_type", value: "event" },
                      { key: "event_type", value: "Saved Item" },
                      {
                        key: "payload",
                        value: JSON.stringify({
                          historical: false,
                          language: "en",
                        }),
                      },
                      { key: "customer_id", value: "42" },
                      { key: "market_key", value: MARKET },
                      { key: "occurred_at", value: enqueuedAt },
                      { key: "enqueued_at", value: enqueuedAt },
                      { key: "language_source", value: "shopper" },
                    ],
                  },
                ],
              },
            },
          });
        }
        if (query.includes("KlaviyoOutboxShop") || query.includes("KlaviyoFaultShop")) {
          return Response.json({ data: { shop: { id: "gid://shopify/Shop/1" } } });
        }
        if (query.includes("SetKlaviyoOutboxState")) {
          const metafields = (options?.variables?.metafields ?? []) as Array<{
            value: string;
          }>;
          state = JSON.parse(metafields[0]!.value) as typeof state;
          return Response.json({
            data: { metafieldsSet: { metafields: [], userErrors: [] } },
          });
        }
        if (query.includes("KlaviyoOutboxState")) {
          return Response.json({
            data: {
              shop: {
                metafield: {
                  value: JSON.stringify(state),
                  compareDigest: "d1",
                },
              },
            },
          });
        }
        if (query.includes("ShopSavedItemsSettings")) {
          return Response.json({
            data: {
              shop: {
                id: "gid://shopify/Shop/1",
                metafield: {
                  value: JSON.stringify({ savedItemsLimit: 250 }),
                  compareDigest: "s1",
                },
              },
            },
          });
        }
        if (query.includes("SavedItemsCustomerContact")) {
          return Response.json({
            data: {
              customer: {
                id: "gid://shopify/Customer/42",
                locale: "en",
                defaultEmailAddress: { emailAddress: "shopper@example.com" },
              },
            },
          });
        }
        if (query.includes("ClearKlaviyoConfigurationFault")) {
          return Response.json({
            data: { metafieldsDelete: { userErrors: [] } },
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
        return Response.json({ data: {} });
      },
    };

    await drainKlaviyoOutbox(admin, Date.parse("2026-12-24T12:00:00.000Z"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      data: {
        attributes: {
          unique_id: handle,
          backfill: true,
          properties: { historical: true },
        },
      },
    });
  });
});
