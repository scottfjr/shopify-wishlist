import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  handleBackInStockRequest,
  resetBackInStockRateLimitForTests,
} from "../app/lib/klaviyo-back-in-stock.server";
import {
  backInStockBody,
  createEventBody,
  setKlaviyoRequestTimeoutForTests,
  setKlaviyoTransportForTests,
  subscribeProfileBody,
} from "../app/lib/klaviyo-client.server";
import {
  klaviyoEventsConfigured,
  klaviyoIsConfigured,
} from "../app/lib/klaviyo-config.server";
import {
  METRIC_REMOVED,
  METRIC_SAVED,
  buildEventPayload,
  profileSummaryProperties,
} from "../app/lib/klaviyo-contract";
import {
  cancelScheduledKlaviyoDrainForTests,
  drainKlaviyoOutbox,
} from "../app/lib/klaviyo-drain.server";
import {
  enqueueImportChanges,
  enqueueMovedToBag,
  enqueueRemovedItem,
  enqueueSavedItem,
} from "../app/lib/klaviyo-enqueue.server";
import {
  clearActiveReservationsForTests,
  deleteSentOutboxEntry,
  readOpenQueueSeqs,
  reservationIsActive,
  setEnqueueRequestBoundForTests,
  setReservationAbandonMsForTests,
} from "../app/lib/klaviyo-outbox.server";
import { languageIfEnabled } from "../app/lib/klaviyo-language.server";
import * as log from "../app/lib/log.server";
import { signAppProxyQuery } from "../app/lib/proxy-auth.server";
import { existingDefinitionResponse } from "./definition-mocks";

const SECRET = "hush";
const NOW = 1_317_327_555;
const MARKET = "acb9f40e6001";

afterEach(() => {
  cancelScheduledKlaviyoDrainForTests();
  setReservationAbandonMsForTests(null);
  setEnqueueRequestBoundForTests(null);
  clearActiveReservationsForTests();
  delete process.env.KLAVIYO_API_KEY;
  setKlaviyoTransportForTests(null);
  setKlaviyoRequestTimeoutForTests(null);
  resetBackInStockRateLimitForTests();
  vi.restoreAllMocks();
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

function settingsAdmin(
  settings: Record<string, unknown> = { klaviyoListId: "LIST1" },
): AdminGraphqlClient {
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
  it("needs a key for events and a list id for back-in-stock", () => {
    expect(klaviyoEventsConfigured()).toBe(false);
    expect(klaviyoIsConfigured("")).toBe(false);
    process.env.KLAVIYO_API_KEY = "pk_test";
    expect(klaviyoEventsConfigured()).toBe(true);
    expect(klaviyoIsConfigured("")).toBe(false);
    expect(klaviyoIsConfigured("LIST1")).toBe(true);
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
      price_when_saved_amount: "20.00",
      price_when_saved_currency: "GBP",
      market_key: MARKET,
      historical: false,
    });
    const withoutSize = buildEventPayload({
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
    });
    expect(withoutSize.size_selected).toBe(false);
    expect(typeof withoutSize.shopify_product_id).toBe("string");
    expect(withoutSize.price_when_saved_amount).toBeUndefined();
    expect(withoutSize.price_when_saved_currency).toBeUndefined();
    expect(Object.keys(withoutSize).sort()).toEqual(
      [
        "contract_version",
        "shopify_product_id",
        "shopify_variant_id",
        "product_title",
        "size_selected",
        "market_key",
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
          variant: {
            data: { type: "catalog-variant", id: "$shopify:::$default:::222" },
          },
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
    expect(
      JSON.stringify(
        subscribeProfileBody({ email: "shopper@example.com", listId: "LIST1" }),
      ),
    ).not.toContain("historical_import");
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
      async () => settingsAdmin({}),
      NOW,
    );
    expect(await response.json()).toMatchObject({ offered: false });
  });

  it("refuses a submit with the consent box unchecked", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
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
        return { status: 202, body: "", retryAfterMs: null };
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

  it("does not treat an unrelated 409 as a duplicate subscription", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const calls: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      calls.push(url);
      return { status: 409, body: "conflict", retryAfterMs: null };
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
        }),
      }),
      SECRET,
      async () => settingsAdmin(),
      NOW,
    );
    expect(response.status).toBe(503);
    expect(calls).toEqual([
      "https://a.klaviyo.com/api/back-in-stock-subscriptions",
    ]);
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
        if (query.includes("KlaviyoQueueBackoff")) {
          return Response.json({ data: { shop: { metafield: null } } });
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
          const key = String(options?.variables?.key ?? "");
          if (key.startsWith("klaviyo_del_")) {
            return Response.json({ data: { shop: { metafield: null } } });
          }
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
        if (query.includes("ReadKlaviyoOutboxEntry")) {
          return Response.json({
            data: {
              metaobjectByHandle: {
                id: "gid://shopify/Metaobject/1",
                handle,
              },
            },
          });
        }
        return Response.json({ data: {} });
      },
    };

    await drainKlaviyoOutbox(admin);
    const event = sent.find(
      (body) =>
        (body as { data?: { type?: string } }).data?.type === "event",
    );
    expect(event).toMatchObject({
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

type MemoryRow = {
  id: string;
  handle: string;
  fields: Array<{ key: string; value: string }>;
};

function memoryOutboxAdmin(options?: {
  rows?: MemoryRow[];
  states?: Record<string, Record<string, unknown>>;
  listDelayMs?: number;
  listReadDelayMs?: number;
  contactDelayMs?: number;
  holdFirstCreateMs?: number;
  holdFirstCreate?: Promise<void>;
  holdClaimedStateReadMs?: number;
  holdRefreshWrite?: Promise<void>;
  contactDelayCustomer?: string;
  initialBackoff?: string;
  failMetaobjectDelete?: boolean;
  failSentWrite?: boolean;
  failBackoffWrite?: boolean;
  failListOnce?: boolean;
  failSentWriteHandle?: string;
  holdListCall?: number;
  holdList?: Promise<void>;
  staleHeldList?: boolean;
  initialSequences?: Record<string, string>;
  holdShopLookup?: Promise<void>;
  holdShopLookupAfterFirst?: Promise<void>;
  holdInitialStateWrite?: Promise<void>;
  holdDefinition?: Promise<void>;
  closeReply?: "timeout-after-commit" | "timeout-before-commit";
  loseCreateReply?: boolean;
  holdStateReadAfterConflict?: Promise<void>;
  failCloseAndReread?: boolean;
  failCloseCustomer?: string;
  closeWritesFail?: { on: boolean };
  failReservationReadCustomer?: string;
  reservationReadsFail?: { on: boolean };
  failReservationReadsAfter?: number;
  shopLookupCount?: { n: number };
  listId?: string;
  customerIds?: Record<string, string>;
}): AdminGraphqlClient {
  const rows = options?.rows ?? [];
  const states = options?.states ?? {};
  const digests: Record<string, string> = {};
  const sequences: Record<string, { value: string; digest: string }> = {};
  for (const [key, value] of Object.entries(options?.initialSequences ?? {})) {
    sequences[key] = { value, digest: "q0" };
  }
  for (const handle of Object.keys(states)) digests[handle] = "d1";
  let backoff: string | null = options?.initialBackoff ?? null;
  let backoffDigest: string | null = options?.initialBackoff ? "b0" : null;
  let nextId = rows.length + 1;
  let digestSeq = 1;
  let seqDigest = 1;
  let creates = 0;
  let shopLookups = 0;
  let closeTimeouts = 0;
  let closeFailures = 0;
  let failNextQueueRead = false;
  let reservationReads = 0;
  let stateConflicted = false;
  let heldInitialStateWrite = false;
  let heldClaimedRead = false;
  let listFailed = false;
  let listCalls = 0;
  return {
    async graphql(query, request) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      if (query.includes("KlaviyoOutboxDefinition")) {
        if (options?.holdDefinition) {
          await Promise.race([
            options.holdDefinition,
            new Promise((_, reject) => {
              const signal = request?.signal;
              if (!signal) return;
              if (signal.aborted) {
                reject(signal.reason ?? new Error("aborted"));
                return;
              }
              signal.addEventListener("abort", () => {
                reject(signal.reason ?? new Error("aborted"));
              });
            }),
          ]);
        }
        return Response.json({
          data: { metaobjectDefinitionByType: { id: "def" } },
        });
      }
      if (query.includes("CreateKlaviyoOutboxEntry")) {
        creates += 1;
        if (creates === 1 && options?.holdFirstCreate) {
          await Promise.race([
            options.holdFirstCreate,
            new Promise((_, reject) => {
              const signal = request?.signal;
              if (!signal) return;
              if (signal.aborted) {
                reject(signal.reason ?? new Error("aborted"));
                return;
              }
              signal.addEventListener("abort", () => {
                reject(signal.reason ?? new Error("aborted"));
              });
            }),
          ]);
        }
        if (creates === 1 && options?.holdFirstCreateMs) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.holdFirstCreateMs),
          );
        }
        const metaobject = request?.variables?.metaobject as {
          handle: string;
          fields: Array<{ key: string; value: string }>;
        };
        const row = {
          id: `gid://shopify/Metaobject/${nextId}`,
          handle: metaobject.handle,
          fields: metaobject.fields,
        };
        nextId += 1;
        rows.push(row);
        if (creates === 1 && options?.loseCreateReply) {
          throw new Error("row create timed out");
        }
        return Response.json({
          data: {
            metaobjectCreate: {
              metaobject: { id: row.id, handle: row.handle },
              userErrors: [],
            },
          },
        });
      }
      if (query.includes("ReadKlaviyoOutboxEntry")) {
        const handle = String(
          (request?.variables?.handle as { handle?: string } | undefined)?.handle ??
            "",
        );
        const row = rows.find((entry) => entry.handle === handle);
        return Response.json({
          data: {
            metaobjectByHandle: row ? { id: row.id, handle: row.handle } : null,
          },
        });
      }
      if (query.includes("ListKlaviyoOutbox")) {
        if (options?.failListOnce && !listFailed) {
          listFailed = true;
          throw new Error("outbox list failed");
        }
        if (options?.listDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.listDelayMs));
        }
        listCalls += 1;
        const snapshot = options?.staleHeldList ? [...rows] : rows;
        if (options?.holdList && listCalls === options.holdListCall) {
          await options.holdList;
        }
        return Response.json({
          data: {
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: snapshot,
            },
          },
        });
      }
      if (
        query.includes("KlaviyoOutboxShop") ||
        query.includes("KlaviyoFaultShop")
      ) {
        shopLookups += 1;
        if (options?.shopLookupCount) options.shopLookupCount.n = shopLookups;
        if (options?.holdShopLookup) await options.holdShopLookup;
        if (options?.holdShopLookupAfterFirst && shopLookups > 1) {
          await Promise.race([
            options.holdShopLookupAfterFirst,
            new Promise((_, reject) => {
              const signal = request?.signal;
              if (!signal) return;
              if (signal.aborted) {
                reject(signal.reason ?? new Error("aborted"));
                return;
              }
              signal.addEventListener("abort", () => {
                reject(signal.reason ?? new Error("aborted"));
              });
            }),
          ]);
        }
        return Response.json({ data: { shop: { id: "gid://shopify/Shop/1" } } });
      }
      if (query.includes("SetKlaviyoOutboxState")) {
        const metafields = (request?.variables?.metafields ?? []) as Array<{
          key: string;
          value: string;
          compareDigest?: string | null;
        }>;
        if (
          options?.holdInitialStateWrite &&
          !heldInitialStateWrite &&
          !metafields[0]!.key.startsWith("klaviyo_qseq_") &&
          (metafields[0]!.compareDigest ?? null) == null
        ) {
          heldInitialStateWrite = true;
          await Promise.race([
            options.holdInitialStateWrite,
            new Promise((_, reject) => {
              const signal = request?.signal;
              if (!signal) return;
              if (signal.aborted) {
                reject(signal.reason ?? new Error("aborted"));
                return;
              }
              signal.addEventListener("abort", () => {
                reject(signal.reason ?? new Error("aborted"));
              });
            }),
          ]);
        }
        if (metafields[0]!.key.startsWith("klaviyo_qseq_")) {
          const key = metafields[0]!.key;
          const expected = metafields[0]!.compareDigest ?? null;
          const current = sequences[key]?.digest ?? null;
          if (expected !== current) {
            return Response.json({
              data: {
                metafieldsSet: {
                  metafields: [],
                  userErrors: [{ message: "stale", code: "STALE_OBJECT" }],
                },
              },
            });
          }
          const previous = sequences[key];
          seqDigest += 1;
          sequences[key] = {
            value: metafields[0]!.value,
            digest: `q${seqDigest}`,
          };
          const written = JSON.parse(metafields[0]!.value) as {
            open?: Array<{ seq: number }>;
          };
          const closing = (written.open ?? []).length === 0;
          if (closing && options?.failCloseAndReread && closeFailures < 8) {
            closeFailures += 1;
            sequences[key] = previous ?? sequences[key]!;
            failNextQueueRead = true;
            throw new Error("reservation close failed");
          }
          if (
            closing &&
            options?.failCloseCustomer &&
            key === `klaviyo_qseq_${options.failCloseCustomer}` &&
            (options.closeWritesFail?.on ?? true)
          ) {
            sequences[key] = previous ?? sequences[key]!;
            throw new Error("reservation close failed");
          }
          if (closing && options?.closeReply && closeTimeouts === 0) {
            closeTimeouts += 1;
            if (options.closeReply === "timeout-before-commit" && previous) {
              sequences[key] = previous;
            }
            throw new Error("reservation close timed out");
          }
          return Response.json({
            data: { metafieldsSet: { metafields: [], userErrors: [] } },
          });
        }
        const handle = metafields[0]!.key.replace("klaviyo_outbox_", "");
        const nextState = JSON.parse(metafields[0]!.value) as {
          status?: string;
          claimedBy?: string | null;
        };
        const previous = states[handle] as { claimedBy?: string | null } | undefined;
        if (
          options?.holdRefreshWrite &&
          previous?.claimedBy &&
          nextState.claimedBy === previous.claimedBy
        ) {
          await options.holdRefreshWrite;
        }
        if (
          options?.failSentWriteHandle &&
          handle === options.failSentWriteHandle &&
          nextState.status === "sent"
        ) {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ message: "stale", code: "STALE_OBJECT" }],
              },
            },
          });
        }
        if (options?.failSentWrite && nextState.status === "sent") {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ message: "stale", code: "STALE_OBJECT" }],
              },
            },
          });
        }
        const expected = metafields[0]!.compareDigest ?? null;
        const current = digests[handle] ?? null;
        if (expected !== current) {
          stateConflicted = true;
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ message: "stale", code: "STALE_OBJECT" }],
              },
            },
          });
        }
        states[handle] = JSON.parse(metafields[0]!.value) as Record<string, unknown>;
        digestSeq += 1;
        digests[handle] = `d${digestSeq}`;
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
        });
      }
      if (query.includes("KlaviyoOutboxState")) {
        const key = String(request?.variables?.key ?? "");
        if (key.startsWith("klaviyo_qseq_")) {
          if (failNextQueueRead) {
            failNextQueueRead = false;
            throw new Error("reservation re-read failed");
          }
          if (
            options?.failReservationReadCustomer &&
            key === `klaviyo_qseq_${options.failReservationReadCustomer}`
          ) {
            reservationReads += 1;
            if (
              (options.reservationReadsFail?.on ?? true) &&
              reservationReads > (options.failReservationReadsAfter ?? 0)
            ) {
              throw new Error("reservation read failed");
            }
          }
          const stored = sequences[key];
          return Response.json({
            data: {
              shop: {
                metafield: stored
                  ? { value: stored.value, compareDigest: stored.digest }
                  : null,
              },
            },
          });
        }
        const handle = key.replace("klaviyo_outbox_", "");
        if (
          options?.holdStateReadAfterConflict &&
          stateConflicted &&
          request?.signal
        ) {
          await Promise.race([
            options.holdStateReadAfterConflict,
            new Promise((_, reject) => {
              const signal = request?.signal;
              if (!signal) return;
              if (signal.aborted) {
                reject(signal.reason ?? new Error("aborted"));
                return;
              }
              signal.addEventListener("abort", () => {
                reject(signal.reason ?? new Error("aborted"));
              });
            }),
          ]);
        }
        const state = states[handle];
        if (
          options?.holdClaimedStateReadMs &&
          !heldClaimedRead &&
          state &&
          typeof state.claimedBy === "string"
        ) {
          heldClaimedRead = true;
          await new Promise((resolve) =>
            setTimeout(resolve, options.holdClaimedStateReadMs),
          );
        }
        return Response.json({
          data: {
            shop: {
              metafield: state
                ? {
                    value: JSON.stringify(state),
                    compareDigest: digests[handle] ?? "d1",
                  }
                : null,
            },
          },
        });
      }
      if (query.includes("SetKlaviyoQueueBackoff")) {
        if (options?.failBackoffWrite) {
          return Response.json({
            data: {
              metafieldsSet: {
                userErrors: [{ message: "backoff write failed" }],
              },
            },
          });
        }
        const metafields = (request?.variables?.metafields ?? []) as Array<{
          value: string;
          compareDigest?: string | null;
        }>;
        const expected = metafields[0]?.compareDigest ?? null;
        if (expected !== backoffDigest) {
          return Response.json({
            data: {
              metafieldsSet: {
                userErrors: [{ message: "stale", code: "STALE_OBJECT" }],
              },
            },
          });
        }
        backoff = metafields[0]?.value ?? null;
        digestSeq += 1;
        backoffDigest = `b${digestSeq}`;
        return Response.json({
          data: { metafieldsSet: { userErrors: [] } },
        });
      }
      if (query.includes("KlaviyoQueueBackoff")) {
        return Response.json({
          data: {
            shop: {
              metafield: backoff
                ? { value: backoff, compareDigest: backoffDigest }
                : null,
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
                value: JSON.stringify({
                  savedItemsLimit: 250,
                  sendImportEvents: true,
                  ...(options?.listId ? { klaviyoListId: options.listId } : {}),
                }),
                compareDigest: "s1",
              },
            },
          },
        });
      }
      if (query.includes("SavedItemsCustomerContact")) {
        const id = String(request?.variables?.id ?? "");
        const decimal = id.replace("gid://shopify/Customer/", "");
        if (
          options?.contactDelayMs &&
          (!options.contactDelayCustomer ||
            options.contactDelayCustomer === decimal)
        ) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.contactDelayMs),
          );
        }
        return Response.json({
          data: {
            customer: {
              id,
              locale: "en",
              defaultEmailAddress: {
                emailAddress:
                  options?.customerIds?.[decimal] ?? `${decimal}@example.com`,
              },
            },
          },
        });
      }
        if (query.includes("CustomerSavedItemsList")) {
        if (options?.listReadDelayMs) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.listReadDelayMs),
          );
        }
        return Response.json({
          data: {
            customer: {
              id: String(request?.variables?.id ?? "gid://shopify/Customer/42"),
              metafield: { value: "[]", compareDigest: "l1" },
            },
          },
        });
      }
      if (query.includes("SavedItemsProductTitle")) {
        return Response.json({
          data: { product: { id: "gid://shopify/Product/111", title: "Coat" } },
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
                      { defaultLocale: { locale: "en" }, alternateLocales: [] },
                    ],
                  },
                },
              ],
            },
          },
        });
      }
      if (query.includes("ClearKlaviyoConfigurationFault")) {
        return Response.json({
          data: { metafieldsDelete: { userErrors: [] } },
        });
      }
      if (query.includes("DeleteKlaviyoOutboxEntry")) {
        if (options?.failMetaobjectDelete) {
          return Response.json({
            data: {
              metaobjectDelete: {
                deletedId: null,
                userErrors: [{ message: "delete failed" }],
              },
            },
          });
        }
        const id = String(request?.variables?.id ?? "");
        const index = rows.findIndex((row) => row.id === id);
        if (index >= 0) rows.splice(index, 1);
        return Response.json({
          data: { metaobjectDelete: { deletedId: id, userErrors: [] } },
        });
      }
      if (query.includes("DeleteKlaviyoOutboxState")) {
        return Response.json({
          data: { metafieldsDelete: { userErrors: [] } },
        });
      }
      return Response.json({ data: {} });
    },
  };
}

function pendingRow(
  handle: string,
  customerId: string,
  eventType: string,
  extras: Record<string, string> = {},
): MemoryRow {
  return {
    id: `gid://shopify/Metaobject/${handle}`,
    handle,
    fields: [
      { key: "event_id", value: handle },
      { key: "message_type", value: extras.message_type ?? "event" },
      { key: "event_type", value: eventType },
      {
        key: "payload",
        value: extras.payload ?? JSON.stringify({ historical: false, language: "en" }),
      },
      { key: "customer_id", value: customerId },
      { key: "market_key", value: MARKET },
      { key: "occurred_at", value: extras.occurred_at ?? "2026-12-24T10:00:00.000Z" },
      { key: "enqueued_at", value: extras.enqueued_at ?? "2026-12-24T10:00:00.000Z" },
      { key: "queue_seq", value: extras.queue_seq ?? "1" },
      { key: "language_source", value: extras.language_source ?? "shopper" },
    ],
  };
}

const pendingState = {
  status: "pending",
  attempts: 0,
  lastError: null,
  sentAt: null,
  nextAttemptAt: null,
};

describe("round 1 drain and enqueue reproductions", () => {
  it("enqueues and delivers a save when the key is set and the list id is missing", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin();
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
    await drainKlaviyoOutbox(admin);
    expect(sent.some((url) => url.includes("/api/events"))).toBe(true);
    expect(sent.some((url) => url.includes("/api/profile-import"))).toBe(true);
  });

  it("captures save, removal and move Create Event payloads against contract v1", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: Array<{ data: { attributes: Record<string, unknown> } }> = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (url.includes("/api/events")) sent.push(JSON.parse(init.body));
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin();
    const item = {
      p: "111",
      v: "222",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: { amount: "20.00", currency: "GBP" },
    };
    const context = {
      admin,
      customerId: "42",
      marketKey: MARKET,
      locale: "en",
      languageSource: "shopper" as const,
    };
    await enqueueSavedItem(context, item);
    await enqueueRemovedItem(context, item, "shopper");
    await enqueueMovedToBag(context, item);
    await drainKlaviyoOutbox(admin);
    const metrics = sent.map(
      (body) =>
        (
          body.data.attributes.metric as {
            data: { attributes: { name: string } };
          }
        ).data.attributes.name,
    );
    expect(metrics).toEqual([
      "Saved Item",
      "Removed Saved Item",
      "Moved Saved Item To Bag",
    ]);
    const savedProperties = {
      contract_version: 1,
      shopify_product_id: "111",
      shopify_variant_id: "222",
      product_title: "Coat",
      size_selected: true,
      price_when_saved_amount: "20.00",
      price_when_saved_currency: "GBP",
      market_key: MARKET,
      language: "en",
      source: "storefront",
      surface: "pdp",
      saved_at: "2026-12-24T10:00:00.000Z",
      historical: false,
    };
    expect(sent[0]!.data.attributes.properties).toEqual(savedProperties);
    expect(sent[1]!.data.attributes.properties).toEqual({
      ...savedProperties,
      removal_reason: "shopper",
    });
    expect(sent[2]!.data.attributes.properties).toEqual(savedProperties);
  });

  it("emits a historical removal then save when import replaces a variant", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const created: string[] = [];
    const admin = memoryOutboxAdmin();
    const original = admin.graphql.bind(admin);
    admin.graphql = async (query, request) => {
      if (query.includes("CreateKlaviyoOutboxEntry")) {
        const fields = (
          request?.variables?.metaobject as {
            fields: Array<{ key: string; value: string }>;
          }
        ).fields;
        created.push(fields.find((field) => field.key === "event_type")!.value);
      }
      return original(query, request);
    };
    await enqueueImportChanges(
      admin,
      "42",
      MARKET,
      [
        {
          p: "111",
          v: "222",
          t: "2026-12-24T10:00:00.000Z",
          i: null,
          s: "import",
          pr: null,
        },
      ],
      [
        {
          p: "111",
          v: "333",
          t: "2026-12-24T11:00:00.000Z",
          i: "2026-12-24T11:00:00.000Z",
          s: "import",
          pr: null,
        },
      ],
      [
        {
          action: "delete",
          productId: "111",
          variantId: "222",
          outcome: "deleted",
        },
        {
          action: "add",
          productId: "111",
          variantId: "333",
          outcome: "added",
        },
      ],
    );
    expect(created.filter((name) => name !== "profile_summary")).toEqual([
      METRIC_REMOVED,
      METRIC_SAVED,
    ]);
  });

  it("counts a thrown transport error and still delivers the next customer", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const delivered: string[] = [];
    setKlaviyoTransportForTests(async (_url, init) => {
      const body = JSON.parse(init.body) as {
        data: { attributes: { profile?: { data: { attributes: { email: string } } } } };
      };
      const email = body.data.attributes.profile?.data.attributes.email;
      if (email === "42@example.com") throw new Error("socket hang up");
      if (email) delivered.push(email);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const states = {
      "evt-a": { ...pendingState },
      "evt-b": { ...pendingState },
    };
    const admin = memoryOutboxAdmin({
      rows: [
        pendingRow("evt-a", "42", "Saved Item"),
        pendingRow("evt-b", "43", "Saved Item", {
          enqueued_at: "2026-12-24T10:00:01.000Z",
        }),
      ],
      states,
    });
    await drainKlaviyoOutbox(admin);
    expect(states["evt-a"]!.attempts).toBe(1);
    expect(states["evt-a"]!.lastError).toBe("socket hang up");
    expect(states["evt-a"]!.status).toBe("pending");
    expect(delivered).toContain("43@example.com");
  });

  it("does not mark a row dead on a 429 after seven failures", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setKlaviyoTransportForTests(async () => ({
      status: 429,
      body: "rate limited",
      retryAfterMs: 5_000,
    }));
    const states = {
      "evt-429": { ...pendingState, attempts: 7 },
    };
    const admin = memoryOutboxAdmin({
      rows: [pendingRow("evt-429", "42", "Saved Item")],
      states,
    });
    await drainKlaviyoOutbox(admin);
    expect(states["evt-429"]!.status).toBe("pending");
    expect(states["evt-429"]!.attempts).toBe(7);
  });

  it("treats a second drain during a running drain as a no-op", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    let releaseSend: () => void = () => undefined;
    const holdSend = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let sends = 0;
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      sends += 1;
      if (sends === 1) await holdSend;
      const body = JSON.parse(init.body) as {
        data: { attributes: { unique_id: string } };
      };
      order.push(body.data.attributes.unique_id);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin({
      rows: [
        pendingRow("evt-first", "42", "Saved Item", { queue_seq: "1" }),
        pendingRow("evt-second", "42", "Saved Item", { queue_seq: "2" }),
      ],
      states: {
        "evt-first": { ...pendingState },
        "evt-second": { ...pendingState },
      },
    });
    const running = drainKlaviyoOutbox(admin);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await drainKlaviyoOutbox(admin);
    releaseSend();
    await running;
    expect(order).toEqual(["evt-first", "evt-second"]);
  });

  it("leaves a sent row sent when the retention delete fails", async () => {
    const admin = memoryOutboxAdmin({
      rows: [pendingRow("evt-sent", "42", "Saved Item")],
      states: {
        "evt-sent": {
          ...pendingState,
          status: "sent",
          sentAt: "2026-12-01T10:00:00.000Z",
        },
      },
      failMetaobjectDelete: true,
    });
    await deleteSentOutboxEntry(admin, {
      id: "gid://shopify/Metaobject/evt-sent",
      handle: "evt-sent",
      eventId: "evt-sent",
      messageType: "event",
      eventType: "Saved Item",
      payload: {},
      customerId: "42",
      marketKey: MARKET,
      occurredAt: "2026-12-24T10:00:00.000Z",
      enqueuedAt: "2026-12-24T10:00:00.000Z",
      queueSeq: 1,
      languageSource: "shopper",
      state: {
        status: "sent",
        attempts: 0,
        lastError: null,
        sentAt: "2026-12-01T10:00:00.000Z",
        nextAttemptAt: null,
        claimedBy: null,
        claimedAt: null,
      },
      stateDigest: "d1",
    });
    const listed = await admin.graphql(
      'query KlaviyoOutboxState { shop { metafield { value } } }',
      { variables: { key: "klaviyo_outbox_evt-sent" } },
    );
    const body = (await listed.json()) as {
      data: { shop: { metafield: { value: string } | null } };
    };
    expect(JSON.parse(body.data.shop.metafield!.value).status).toBe("sent");
  });
});

describe("round 2 drain and size-change reproductions", () => {
  it("delivers the first enqueue first when that request is held open", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { properties: { shopify_product_id: string } } };
      };
      order.push(body.data.attributes.properties.shopify_product_id);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin({ holdFirstCreateMs: 40 });
    const context = {
      admin,
      customerId: "42",
      marketKey: MARKET,
      locale: "en",
      languageSource: "shopper" as const,
    };
    const first = enqueueSavedItem(context, {
      p: "111",
      v: "222",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: { amount: "20.00", currency: "GBP" },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = enqueueSavedItem(context, {
      p: "333",
      v: "444",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: { amount: "20.00", currency: "GBP" },
    });
    await Promise.all([first, second]);
    await drainKlaviyoOutbox(admin);
    expect(order).toEqual(["111", "333"]);
  });

  it("orders equal timestamps by the durable sequence", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { unique_id: string } };
      };
      order.push(body.data.attributes.unique_id);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin({
      rows: [
        pendingRow("evt-later", "42", "Saved Item", { queue_seq: "2" }),
        pendingRow("evt-first", "42", "Saved Item", { queue_seq: "1" }),
      ],
      states: {
        "evt-later": { ...pendingState },
        "evt-first": { ...pendingState },
      },
    });
    await drainKlaviyoOutbox(admin);
    expect(order).toEqual(["evt-first", "evt-later"]);
  });

  it("does not send the next row when the sent transition is rejected", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { unique_id: string } };
      };
      order.push(body.data.attributes.unique_id);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const states = {
      "evt-one": { ...pendingState },
      "evt-two": { ...pendingState },
    };
    const admin = memoryOutboxAdmin({
      rows: [
        pendingRow("evt-one", "42", "Saved Item", { queue_seq: "1" }),
        pendingRow("evt-two", "42", "Saved Item", { queue_seq: "2" }),
      ],
      states,
      failSentWrite: true,
    });
    await drainKlaviyoOutbox(admin);
    expect(order).toEqual(["evt-one"]);
    expect(states["evt-two"]!.status).toBe("pending");
  });

  it("does not send while a persisted backoff is active", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    let sends = 0;
    setKlaviyoTransportForTests(async () => {
      sends += 1;
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin({
      rows: [pendingRow("evt-backoff", "42", "Saved Item")],
      states: { "evt-backoff": { ...pendingState } },
      initialBackoff: new Date(Date.now() + 60_000).toISOString(),
    });
    await drainKlaviyoOutbox(admin);
    expect(sends).toBe(0);
  });
});

describe("round 4 singleton drain", () => {
  it("delivers a row enqueued while the drain is running, in queue order", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    let releaseSend: () => void = () => undefined;
    const holdSend = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let sends = 0;
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      sends += 1;
      if (sends === 1) await holdSend;
      const body = JSON.parse(init.body) as {
        data: { attributes: { properties: { shopify_product_id: string } } };
      };
      order.push(body.data.attributes.properties.shopify_product_id);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin();
    const context = {
      admin,
      customerId: "42",
      marketKey: MARKET,
      locale: "en",
      languageSource: "shopper" as const,
    };
    await enqueueSavedItem(context, {
      p: "111",
      v: "222",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: { amount: "20.00", currency: "GBP" },
    });
    const running = drainKlaviyoOutbox(admin);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await enqueueSavedItem(context, {
      p: "333",
      v: "444",
      t: "2026-12-24T10:00:01.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: { amount: "20.00", currency: "GBP" },
    });
    releaseSend();
    await running;
    expect(order).toEqual(["111", "333"]);
  });

  it("releases the guard when a drain throws so the next trigger can drain", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    let sends = 0;
    setKlaviyoTransportForTests(async (url) => {
      if (url.includes("/api/events")) sends += 1;
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin({
      rows: [pendingRow("evt-throw", "42", "Saved Item")],
      states: { "evt-throw": { ...pendingState } },
      failListOnce: true,
    });
    await drainKlaviyoOutbox(admin);
    expect(sends).toBe(0);
    await drainKlaviyoOutbox(admin);
    expect(sends).toBe(1);
  });

  it("parks the queue on a 429 without charging an attempt", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    let sends = 0;
    setKlaviyoTransportForTests(async () => {
      sends += 1;
      return { status: 429, body: "rate limited", retryAfterMs: 60_000 };
    });
    const states = {
      "evt-park": { ...pendingState, attempts: 2 },
    };
    const admin = memoryOutboxAdmin({
      rows: [pendingRow("evt-park", "42", "Saved Item")],
      states,
    });
    await drainKlaviyoOutbox(admin);
    expect(sends).toBe(1);
    expect(states["evt-park"]!.status).toBe("pending");
    expect(states["evt-park"]!.attempts).toBe(2);
    await drainKlaviyoOutbox(admin);
    expect(sends).toBe(1);
  });
});

describe("round 3 drain gate reproductions", () => {
  it("does not pass a reserved position that is not yet published", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { metric: { data: { attributes: { name: string } } } } };
      };
      order.push(body.data.attributes.metric.data.attributes.name);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseCreate: () => void = () => undefined;
    const holdFirstCreate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const admin = memoryOutboxAdmin({ holdFirstCreate });
    const context = {
      admin,
      customerId: "42",
      marketKey: MARKET,
      locale: "en",
      languageSource: "shopper" as const,
    };
    const item = {
      p: "111",
      v: "222",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp" as const,
      pr: { amount: "20.00", currency: "GBP" },
    };
    const save = enqueueSavedItem(context, item);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await enqueueRemovedItem(context, item, "shopper");
    await drainKlaviyoOutbox(admin);
    expect(order).toEqual([]);
    releaseCreate();
    await save;
    await drainKlaviyoOutbox(admin);
    expect(order[0]).toBe("Saved Item");
    expect(order).toContain("Removed Saved Item");
    expect(order.indexOf("Saved Item")).toBeLessThan(
      order.indexOf("Removed Saved Item"),
    );
  });

  it("keeps a 429 pending when the backoff write is rejected", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setKlaviyoTransportForTests(async () => ({
      status: 429,
      body: "rate limited",
      retryAfterMs: 5_000,
    }));
    const states = {
      "evt-429-write": { ...pendingState, attempts: 7 },
    };
    const admin = memoryOutboxAdmin({
      rows: [pendingRow("evt-429-write", "42", "Saved Item")],
      states,
      failBackoffWrite: true,
    });
    await drainKlaviyoOutbox(admin);
    expect(states["evt-429-write"]!.status).toBe("pending");
    expect(states["evt-429-write"]!.attempts).toBe(7);
  });
});

describe("round 5 scan and bookkeeping reproductions", () => {
  it("rescans when a reservation closes between the list and the open-position read", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { metric: { data: { attributes: { name: string } } } } };
      };
      order.push(body.data.attributes.metric.data.attributes.name);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseCreate: () => void = () => undefined;
    const holdFirstCreate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let releaseList: () => void = () => undefined;
    const holdList = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    const admin = memoryOutboxAdmin({
      holdFirstCreate,
      holdList,
      holdListCall: 3,
      staleHeldList: true,
    });
    const context = {
      admin,
      customerId: "42",
      marketKey: MARKET,
      locale: "en",
      languageSource: "shopper" as const,
    };
    const item = {
      p: "111",
      v: "222",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp" as const,
      pr: { amount: "20.00", currency: "GBP" },
    };
    const save = enqueueSavedItem(context, item);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await enqueueRemovedItem(context, item, "shopper");
    const draining = drainKlaviyoOutbox(admin);
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseCreate();
    await save;
    releaseList();
    await draining;
    expect(order[0]).toBe("Saved Item");
    expect(order.indexOf("Saved Item")).toBeLessThan(
      order.indexOf("Removed Saved Item"),
    );
  });

  it("abandons a stranded reservation so later rows can drain", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { unique_id: string } };
      };
      order.push(body.data.attributes.unique_id);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin({
      rows: [pendingRow("evt-later", "42", "Saved Item", { queue_seq: "2" })],
      states: { "evt-later": { ...pendingState } },
      initialSequences: {
        klaviyo_qseq_42: JSON.stringify({
          seq: 2,
          open: [{ seq: 1, at: "2020-01-01T00:00:00.000Z" }],
        }),
      },
    });
    await drainKlaviyoOutbox(admin);
    expect(order).toEqual(["evt-later"]);
  });

  it("keeps the 429 pause in process memory when the backoff write is rejected", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    let sends = 0;
    setKlaviyoTransportForTests(async () => {
      sends += 1;
      return { status: 429, body: "rate limited", retryAfterMs: 90_000 };
    });
    const admin = memoryOutboxAdmin({
      rows: [
        pendingRow("evt-a", "42", "Saved Item"),
        pendingRow("evt-b", "43", "Saved Item", {
          enqueued_at: "2026-12-24T10:00:01.000Z",
        }),
      ],
      states: {
        "evt-a": { ...pendingState, attempts: 7 },
        "evt-b": { ...pendingState },
      },
      failBackoffWrite: true,
    });
    await drainKlaviyoOutbox(admin);
    expect(sends).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await drainKlaviyoOutbox(admin);
    expect(sends).toBe(1);
  });

  it("uses current time for a retry that becomes due during a long send", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const delivered: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { unique_id: string } };
      };
      if (body.data.attributes.unique_id === "evt-slow") {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      delivered.push(body.data.attributes.unique_id);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin({
      rows: [
        pendingRow("evt-slow", "42", "Saved Item"),
        pendingRow("evt-due", "43", "Saved Item", {
          enqueued_at: "2026-12-24T10:00:01.000Z",
        }),
      ],
      states: {
        "evt-slow": { ...pendingState },
        "evt-due": {
          ...pendingState,
          nextAttemptAt: new Date(Date.now() + 150).toISOString(),
        },
      },
    });
    await drainKlaviyoOutbox(admin);
    expect(delivered).toEqual(["evt-slow", "evt-due"]);
  });

  it("writes the retry deadline from the failure completion time", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setKlaviyoTransportForTests(async (url) => {
      if (url.includes("/api/events")) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        return { status: 503, body: "unavailable", retryAfterMs: null };
      }
      return { status: 202, body: "", retryAfterMs: null };
    });
    const states = { "evt-late": { ...pendingState } };
    const admin = memoryOutboxAdmin({
      rows: [pendingRow("evt-late", "42", "Saved Item")],
      states,
    });
    const started = Date.now();
    await drainKlaviyoOutbox(admin);
    const due = Date.parse(String(states["evt-late"]!.nextAttemptAt));
    expect(due).toBeGreaterThan(started + 1200);
  });

  it("still delivers another customer after a local state conflict", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const delivered: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { unique_id: string } };
      };
      delivered.push(body.data.attributes.unique_id);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = memoryOutboxAdmin({
      rows: [
        pendingRow("evt-a", "42", "Saved Item"),
        pendingRow("evt-b", "43", "Saved Item", {
          enqueued_at: "2026-12-24T10:00:01.000Z",
        }),
      ],
      states: {
        "evt-a": { ...pendingState },
        "evt-b": { ...pendingState },
      },
      failSentWriteHandle: "evt-a",
    });
    await drainKlaviyoOutbox(admin);
    expect(delivered).toContain("evt-a");
    expect(delivered).toContain("evt-b");
  });
});

describe("round 6 live reservation recovery", () => {
  it("does not abandon a create held open across the recovery cutoff", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { metric: { data: { attributes: { name: string } } } } };
      };
      order.push(body.data.attributes.metric.data.attributes.name);
      return { status: 202, body: "", retryAfterMs: null };
    });
    setReservationAbandonMsForTests(40);
    let releaseCreate: () => void = () => undefined;
    const holdFirstCreate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const admin = memoryOutboxAdmin({ holdFirstCreate });
    const context = {
      admin,
      customerId: "42",
      marketKey: MARKET,
      locale: "en",
      languageSource: "shopper" as const,
    };
    const item = {
      p: "111",
      v: "222",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp" as const,
      pr: { amount: "20.00", currency: "GBP" },
    };
    const save = enqueueSavedItem(context, item);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await enqueueRemovedItem(context, item, "shopper");
    await new Promise((resolve) => setTimeout(resolve, 60));
    await drainKlaviyoOutbox(admin);
    expect(order).toEqual([]);
    releaseCreate();
    await save;
    await drainKlaviyoOutbox(admin);
    expect(order[0]).toBe("Saved Item");
    expect(order.indexOf("Saved Item")).toBeLessThan(
      order.indexOf("Removed Saved Item"),
    );
  });
});

describe("round 7 contended reservation registration", () => {
  it("keeps the winner active when a competing write loses", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    let releaseShop: () => void = () => undefined;
    const holdShopLookup = new Promise<void>((resolve) => {
      releaseShop = resolve;
    });
    let releaseCreate: () => void = () => undefined;
    const holdFirstCreate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const admin = memoryOutboxAdmin({ holdShopLookup, holdFirstCreate });
    const context = {
      admin,
      customerId: "42",
      marketKey: MARKET,
      locale: "en",
      languageSource: "shopper" as const,
    };
    const item = {
      p: "111",
      v: "222",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp" as const,
      pr: { amount: "20.00", currency: "GBP" },
    };
    const save = enqueueSavedItem(context, item);
    const removal = enqueueRemovedItem(context, item, "shopper");
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseShop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reservationIsActive("42", 1)).toBe(true);
    releaseCreate();
    await Promise.all([save, removal]);
    expect(reservationIsActive("42", 1)).toBe(false);
  });

  it("delivers save then removal when contending enqueues wait past the cutoff", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const order: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (!url.includes("/api/events")) {
        return { status: 202, body: "", retryAfterMs: null };
      }
      const body = JSON.parse(init.body) as {
        data: { attributes: { metric: { data: { attributes: { name: string } } } } };
      };
      order.push(body.data.attributes.metric.data.attributes.name);
      return { status: 202, body: "", retryAfterMs: null };
    });
    setReservationAbandonMsForTests(40);
    let releaseShop: () => void = () => undefined;
    const holdShopLookup = new Promise<void>((resolve) => {
      releaseShop = resolve;
    });
    let releaseCreate: () => void = () => undefined;
    const holdFirstCreate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const admin = memoryOutboxAdmin({ holdShopLookup, holdFirstCreate });
    const context = {
      admin,
      customerId: "42",
      marketKey: MARKET,
      locale: "en",
      languageSource: "shopper" as const,
    };
    const item = {
      p: "111",
      v: "222",
      t: "2026-12-24T10:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp" as const,
      pr: { amount: "20.00", currency: "GBP" },
    };
    const save = enqueueSavedItem(context, item);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const removal = enqueueRemovedItem(context, item, "shopper");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 60));
    releaseShop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await drainKlaviyoOutbox(admin);
    expect(order).toEqual([]);
    expect(reservationIsActive("42", 1)).toBe(true);
    releaseCreate();
    await Promise.all([save, removal]);
    await drainKlaviyoOutbox(admin);
    expect(order[0]).toBe("Saved Item");
    expect(order.indexOf("Saved Item")).toBeLessThan(
      order.indexOf("Removed Saved Item"),
    );
  });
});

describe("round 8 initial state and settings list id", () => {
  const item = {
    p: "111",
    v: "222",
    t: "2026-12-24T10:00:00.000Z",
    i: null,
    s: "storefront",
    w: "pdp" as const,
    pr: { amount: "20.00", currency: "GBP" },
  };

  it("adopts a drain write and still queues one summary", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseState: () => void = () => undefined;
    const holdInitialStateWrite = new Promise<void>((resolve) => {
      releaseState = resolve;
    });
    const admin = memoryOutboxAdmin({ holdInitialStateWrite });
    const save = enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    await drainKlaviyoOutbox(admin);
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
    releaseState();
    await save;
    await drainKlaviyoOutbox(admin);
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
    expect(sent.filter((url) => url.includes("/api/profile-import"))).toHaveLength(1);
  });

  it("adopts an existing state when the initial write times out", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setEnqueueRequestBoundForTests(150);
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const holdInitialStateWrite = new Promise<void>(() => undefined);
    const admin = memoryOutboxAdmin({ holdInitialStateWrite });
    const save = enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await drainKlaviyoOutbox(admin);
    await save;
    await drainKlaviyoOutbox(admin);
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
    expect(sent.filter((url) => url.includes("/api/profile-import"))).toHaveLength(1);
  });

  it("offers back-in-stock from the settings list id and not from the environment", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    process.env.KLAVIYO_LIST_ID = "ENVLIST";
    const query = signedQuery({ marketKey: MARKET, language: "en" });
    const missing = await handleBackInStockRequest(
      new Request(
        `https://app.example/apps/saved-items/back-in-stock?${query}`,
      ),
      SECRET,
      async () => settingsAdmin({}),
      NOW,
    );
    expect(await missing.json()).toMatchObject({ offered: false });
    const offered = await handleBackInStockRequest(
      new Request(
        `https://app.example/apps/saved-items/back-in-stock?${query}`,
      ),
      SECRET,
      async () => settingsAdmin({ klaviyoListId: "LIST1" }),
      NOW,
    );
    expect(await offered.json()).toMatchObject({ offered: true });
    delete process.env.KLAVIYO_LIST_ID;
  });
});

describe("round 9 publication bookkeeping", () => {
  const item = {
    p: "111",
    v: "222",
    t: "2026-12-24T10:00:00.000Z",
    i: null,
    s: "storefront",
    w: "pdp" as const,
    pr: { amount: "20.00", currency: "GBP" },
  };

  async function saveAndDrain(admin: AdminGraphqlClient) {
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    await enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await drainKlaviyoOutbox(admin);
    return sent;
  }

  it("keeps the summary when a later shop lookup times out after delivery", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    let releaseLookup: () => void = () => undefined;
    const holdShopLookupAfterFirst = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const admin = memoryOutboxAdmin({ holdShopLookupAfterFirst });
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const save = enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseLookup();
    await drainKlaviyoOutbox(admin);
    await save;
    await drainKlaviyoOutbox(admin);
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
    expect(sent.filter((url) => url.includes("/api/profile-import"))).toHaveLength(1);
  });

  it("does not look the shop up again after reservation", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const shopLookupCount = { n: 0 };
    const admin = memoryOutboxAdmin({ shopLookupCount });
    await enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    expect(shopLookupCount.n).toBe(2);
  });

  it("queues the summary when the close reply times out after commit", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const admin = memoryOutboxAdmin({ closeReply: "timeout-after-commit" });
    const sent = await saveAndDrain(admin);
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
    expect(sent.filter((url) => url.includes("/api/profile-import"))).toHaveLength(1);
  });

  it("queues the summary when the close reply times out before commit", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const admin = memoryOutboxAdmin({ closeReply: "timeout-before-commit" });
    const sent = await saveAndDrain(admin);
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
    expect(sent.filter((url) => url.includes("/api/profile-import"))).toHaveLength(1);
  });

  it("times out a stalled preflight and still delivers a later save", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setEnqueueRequestBoundForTests(40);
    const holdDefinition = new Promise<void>(() => undefined);
    const stalled = memoryOutboxAdmin({ holdDefinition });
    await enqueueSavedItem(
      {
        admin: stalled,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    const admin = memoryOutboxAdmin();
    const sent = await saveAndDrain(admin);
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
    expect(sent.filter((url) => url.includes("/api/profile-import"))).toHaveLength(1);
  });
});

describe("round 10 publication reconciliation", () => {
  const item = {
    p: "111",
    v: "222",
    t: "2026-12-24T10:00:00.000Z",
    i: null,
    s: "storefront",
    w: "pdp" as const,
    pr: { amount: "20.00", currency: "GBP" },
  };

  function expectDeliveredOnce(
    sent: string[],
    errorSpy: ReturnType<typeof vi.spyOn>,
  ) {
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
    expect(sent.filter((url) => url.includes("/api/profile-import"))).toHaveLength(1);
    expect(
      errorSpy.mock.calls.some((call) => call[0] === "klaviyo_enqueue_failed"),
    ).toBe(false);
  }

  it("keeps the summary when the reconciliation read stalls after a conflict", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setEnqueueRequestBoundForTests(40);
    const errorSpy = vi.spyOn(log, "logError");
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseState: () => void = () => undefined;
    const holdInitialStateWrite = new Promise<void>((resolve) => {
      releaseState = resolve;
    });
    const holdStateReadAfterConflict = new Promise<void>(() => undefined);
    const admin = memoryOutboxAdmin({
      holdInitialStateWrite,
      holdStateReadAfterConflict,
    });
    const save = enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await drainKlaviyoOutbox(admin);
    releaseState();
    await save;
    await drainKlaviyoOutbox(admin);
    expectDeliveredOnce(sent, errorSpy);
    expect(await readOpenQueueSeqs(admin, "42")).toEqual([]);
  });

  it("delivers the event and summary after a pre-commit state-write timeout", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setEnqueueRequestBoundForTests(40);
    const errorSpy = vi.spyOn(log, "logError");
    const holdInitialStateWrite = new Promise<void>(() => undefined);
    const admin = memoryOutboxAdmin({ holdInitialStateWrite });
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    await enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await drainKlaviyoOutbox(admin);
    expectDeliveredOnce(sent, errorSpy);
    expect(await readOpenQueueSeqs(admin, "42")).toEqual([]);
  });

  it("reconciles a lost create reply after the row is drained to sent", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const errorSpy = vi.spyOn(log, "logError");
    const admin = memoryOutboxAdmin({ loseCreateReply: true });
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const save = enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await drainKlaviyoOutbox(admin);
    await save;
    await drainKlaviyoOutbox(admin);
    expectDeliveredOnce(sent, errorSpy);
    expect(await readOpenQueueSeqs(admin, "42")).toEqual([]);
  });

  it("lets a later drain close a published position after close and re-read fail", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const errorSpy = vi.spyOn(log, "logError");
    const admin = memoryOutboxAdmin({ failCloseAndReread: true });
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    await enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await drainKlaviyoOutbox(admin);
    await drainKlaviyoOutbox(admin);
    expectDeliveredOnce(sent, errorSpy);
    expect(await readOpenQueueSeqs(admin, "42")).toEqual([]);
  });
});

describe("round 11 cleanup isolation", () => {
  const item = {
    p: "111",
    v: "222",
    t: "2026-12-24T10:00:00.000Z",
    i: null,
    s: "storefront",
    w: "pdp" as const,
    pr: { amount: "20.00", currency: "GBP" },
  };

  it("delivers a healthy customer while another customer's close keeps failing", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const closeWritesFail = { on: true };
    const admin = memoryOutboxAdmin({
      failCloseCustomer: "42",
      closeWritesFail,
    });
    const events: string[] = [];
    const summaries: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      const body = JSON.parse(init.body) as {
        data: {
          attributes: {
            email?: string;
            profile?: { data: { attributes: { email: string } } };
          };
        };
      };
      const email =
        body.data.attributes.email ??
        body.data.attributes.profile?.data.attributes.email;
      if (email && url.includes("/api/events")) events.push(email);
      if (email && url.includes("/api/profile-import")) summaries.push(email);
      return { status: 202, body: "", retryAfterMs: null };
    });
    await enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await enqueueSavedItem(
      {
        admin,
        customerId: "43",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await drainKlaviyoOutbox(admin);
    expect(events.filter((email) => email === "43@example.com")).toHaveLength(1);
    expect(summaries.filter((email) => email === "43@example.com")).toHaveLength(1);
    expect(await readOpenQueueSeqs(admin, "42")).not.toEqual([]);
    await drainKlaviyoOutbox(admin);
    expect(events.filter((email) => email === "43@example.com")).toHaveLength(1);
    expect(summaries.filter((email) => email === "43@example.com")).toHaveLength(1);
    expect(await readOpenQueueSeqs(admin, "42")).not.toEqual([]);
    closeWritesFail.on = false;
    await drainKlaviyoOutbox(admin);
    expect(await readOpenQueueSeqs(admin, "42")).toEqual([]);
    expect(events.filter((email) => email === "42@example.com")).toHaveLength(1);
    expect(summaries.filter((email) => email === "42@example.com")).toHaveLength(1);
  });
});

describe("round 12 reservation read isolation", () => {
  const item = {
    p: "111",
    v: "222",
    t: "2026-12-24T10:00:00.000Z",
    i: null,
    s: "storefront",
    w: "pdp" as const,
    pr: { amount: "20.00", currency: "GBP" },
  };

  it("delivers a healthy customer while another customer's reservation reads fail", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const reservationReadsFail = { on: true };
    const admin = memoryOutboxAdmin({
      rows: [
        pendingRow("evt-42", "42", "Saved Item"),
        pendingRow("sum-42", "42", "profile_summary", {
          message_type: "profile_summary",
          queue_seq: "2",
          enqueued_at: "2026-12-24T10:00:01.000Z",
        }),
      ],
      states: {
        "evt-42": { ...pendingState },
        "sum-42": { ...pendingState },
      },
      initialSequences: {
        klaviyo_qseq_42: JSON.stringify({
          seq: 2,
          open: [{ seq: 1, at: new Date().toISOString() }],
        }),
      },
      failReservationReadCustomer: "42",
      reservationReadsFail,
      failReservationReadsAfter: 2,
    });
    const events: string[] = [];
    const summaries: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      const body = JSON.parse(init.body) as {
        data: {
          attributes: {
            email?: string;
            profile?: { data: { attributes: { email: string } } };
          };
        };
      };
      const email =
        body.data.attributes.email ??
        body.data.attributes.profile?.data.attributes.email;
      if (email && url.includes("/api/events")) events.push(email);
      if (email && url.includes("/api/profile-import")) summaries.push(email);
      return { status: 202, body: "", retryAfterMs: null };
    });
    await enqueueSavedItem(
      {
        admin,
        customerId: "43",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      item,
    );
    await drainKlaviyoOutbox(admin);
    expect(events.filter((email) => email === "43@example.com")).toHaveLength(1);
    expect(summaries.filter((email) => email === "43@example.com")).toHaveLength(1);
    expect(events.filter((email) => email === "42@example.com")).toHaveLength(0);
    await enqueueSavedItem(
      {
        admin,
        customerId: "43",
        marketKey: MARKET,
        locale: "en",
        languageSource: "shopper",
      },
      { ...item, t: "2026-12-24T10:00:01.000Z" },
    );
    await drainKlaviyoOutbox(admin);
    expect(events.filter((email) => email === "43@example.com")).toHaveLength(2);
    expect(summaries.filter((email) => email === "43@example.com")).toHaveLength(2);
    expect(events.filter((email) => email === "42@example.com")).toHaveLength(0);
    reservationReadsFail.on = false;
    await drainKlaviyoOutbox(admin);
    expect(events.filter((email) => email === "42@example.com")).toHaveLength(1);
    expect(summaries.filter((email) => email === "42@example.com")).toHaveLength(1);
    expect(events.filter((email) => email === "43@example.com")).toHaveLength(2);
    expect(await readOpenQueueSeqs(admin, "42")).toEqual([]);
  });
});
