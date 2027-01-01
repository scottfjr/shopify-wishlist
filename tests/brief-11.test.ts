import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  snapshotCsv,
  snapshotFromLists,
  topProductsByMarket,
} from "../app/lib/analytics-snapshot.server";
import { lookupCustomerIdByEmail } from "../app/lib/customer-lookup.server";
import {
  cancelScheduledErasureDrainForTests,
  eraseCustomer,
  eraseShopStores,
  processErasureJobs,
} from "../app/lib/erasure.server";
import { setThrottleSleepForTests } from "../app/lib/admin-cost.server";
import {
  setKlaviyoRequestTimeoutForTests,
  setKlaviyoTransportForTests,
} from "../app/lib/klaviyo-client.server";
import {
  cancelScheduledKlaviyoDrainForTests,
  drainKlaviyoOutbox,
} from "../app/lib/klaviyo-drain.server";
import {
  setClaimWriteAckDelayForTests,
  setDrainClaimAcquirePauseForTests,
  setDrainClaimMarkPauseForTests,
  setDrainClaimPauseForTests,
  setErasureClaimPauseForTests,
  setErasureDeletePauseForTests,
  setErasureOwnershipPauseForTests,
  setOutboxClaimMsForTests,
} from "../app/lib/klaviyo-outbox.server";
import { computeHealthSummary } from "../app/lib/health.server";
import {
  handleCustomerRedact,
  handleDataRequest,
  handleShopRedact,
} from "../app/lib/privacy.server";
import { authorizeScheduler } from "../app/lib/scheduler-auth.server";
import type { SavedItem } from "../app/lib/saved-items.server";
import { existingDefinitionResponse } from "./definition-mocks";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

const COST = {
  throttleStatus: {
    maximumAvailable: 4000,
    currentlyAvailable: 3900,
    restoreRate: 200,
  },
};

const IMPORT_FIELDS = [
  "status",
  "created_at",
  "item_count",
  "results",
  "results_2",
  "results_3",
  "results_4",
  "results_5",
  "results_6",
  "results_7",
  "results_8",
  "caller",
  "shop",
  "validate_only",
  "operations",
  "operations_2",
  "operations_3",
  "operations_4",
  "operations_5",
  "operations_6",
  "operations_7",
  "operations_8",
  "progress",
].map((key) => ({ key }));

function item(product: string): SavedItem {
  return {
    p: product,
    v: null,
    t: "2026-12-01T00:00:00.000Z",
    i: null,
    s: "storefront",
    w: "pdp",
    pr: null,
  };
}

function json(data: unknown): Response {
  return Response.json({ data, extensions: { cost: COST } });
}

afterEach(() => {
  cancelScheduledErasureDrainForTests();
  cancelScheduledKlaviyoDrainForTests();
  setThrottleSleepForTests(null);
  setKlaviyoTransportForTests(null);
  setKlaviyoRequestTimeoutForTests(null);
  setOutboxClaimMsForTests(null);
  setDrainClaimPauseForTests(null);
  setErasureClaimPauseForTests(null);
  setClaimWriteAckDelayForTests(null);
  setDrainClaimAcquirePauseForTests(null);
  setDrainClaimMarkPauseForTests(null);
  setErasureDeletePauseForTests(null);
  setErasureOwnershipPauseForTests(null);
  vi.restoreAllMocks();
});

describe("analytics snapshot", () => {
  it("stores full counts, shows top 20, and exports every product", () => {
    const lists = [
      {
        marketKey: "uk",
        items: Array.from({ length: 25 }, (_, index) => item(String(index + 1))),
      },
    ];
    const snapshot = snapshotFromLists(lists, "2026-12-31T00:00:00.000Z");
    expect(snapshot.counts).toHaveLength(25);
    expect(topProductsByMarket(snapshot, 20).uk).toHaveLength(20);
    const csv = snapshotCsv(snapshot);
    expect(csv.trim().split("\n")).toHaveLength(26);
    expect(csv).toContain("produced_at,product,market,count");
    expect(csv).toContain("2026-12-31T00:00:00.000Z");
    expect(csv).not.toMatch(/customer/i);
  });
});

describe("email lookup", () => {
  it("returns the id only when exactly one customer matches", async () => {
    const admin: AdminGraphqlClient = {
      async graphql() {
        return json({
          customers: {
            nodes: [
              {
                id: "gid://shopify/Customer/9",
                defaultEmailAddress: { emailAddress: "A@Example.com" },
              },
            ],
          },
        });
      },
    };
    await expect(lookupCustomerIdByEmail(admin, "a@example.com")).resolves.toEqual({
      match: "email_unique",
      customerId: "9",
    });
  });

  it("leaves zero or several matches not determinable", async () => {
    const admin: AdminGraphqlClient = {
      async graphql() {
        return json({ customers: { nodes: [] } });
      },
    };
    await expect(lookupCustomerIdByEmail(admin, "a@example.com")).resolves.toEqual({
      match: "not_determinable",
    });
  });
});

function privacyAdmin(options: {
  metafields?: Array<{ namespace: string; key: string }>;
  customerMissing?: boolean;
  created?: Array<Record<string, unknown>>;
}): AdminGraphqlClient {
  return {
    async graphql(query, graphqlOptions) {
      const brief17 = existingDefinitionResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
      if (query.includes("PrivacyDefinition")) {
        return json({
          metaobjectDefinitionByType: { id: "gid://shopify/MetaobjectDefinition/1" },
        });
      }
      if (query.includes("CreatePrivacyEntry")) {
        options.created?.push(
          (graphqlOptions?.variables?.metaobject ?? {}) as Record<string, unknown>,
        );
        return json({
          metaobjectCreate: {
            metaobject: { id: "req", handle: "req" },
            userErrors: [],
          },
        });
      }
      if (query.includes("CustomerAppMetafields")) {
        return json({
          customer: options.customerMissing
            ? null
            : {
                id: "gid://shopify/Customer/9",
                metafields: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: options.metafields ?? [
                    { namespace: "$app", key: "list_uk" },
                  ],
                },
              },
        });
      }
      if (query.includes("ImportBatchDefinition")) {
        return json({
          metaobjectDefinitionByType: {
            id: "def",
            fieldDefinitions: IMPORT_FIELDS,
          },
        });
      }
      if (query.includes("ImportBatches")) {
        return json({
          shop: { id: "gid://shopify/Shop/1" },
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        });
      }
      if (query.includes("KlaviyoOutboxDefinition")) {
        return json({ metaobjectDefinitionByType: { id: "def" } });
      }
      if (query.includes("ListKlaviyoOutbox")) {
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        });
      }
      if (query.includes("ListPrivacyEntries")) {
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
}

describe("privacy handlers", () => {
  it("rejects a malformed data request without writing", async () => {
    const admin = { graphql: vi.fn() } as unknown as AdminGraphqlClient;
    const response = await handleDataRequest({
      shop: "shop.myshopify.com",
      topic: "customers/data_request",
      payload: { shop_domain: "shop.myshopify.com" },
      admin,
    });
    expect(response.status).toBe(400);
    expect(admin.graphql).not.toHaveBeenCalled();
  });

  it("records a data request and sends nothing", async () => {
    const created: Array<Record<string, unknown>> = [];
    const response = await handleDataRequest({
      shop: "shop.myshopify.com",
      topic: "CUSTOMERS_DATA_REQUEST",
      payload: {
        shop_domain: "shop.myshopify.com",
        customer: { id: 9, email: "a@example.com" },
      },
      admin: privacyAdmin({ created }),
    });
    expect(response.status).toBe(200);
    expect(created).toHaveLength(1);
    const fields = created[0]?.fields as Array<{ key: string; value: string }>;
    expect(fields.find((field) => field.key === "categories")?.value).toContain(
      "saved lists",
    );
  });

  it("records a top-level customers/redact identity and returns", async () => {
    const created: Array<Record<string, unknown>> = [];
    const response = await handleCustomerRedact({
      shop: "shop.myshopify.com",
      topic: "customers/redact",
      payload: {
        shop_domain: "shop.myshopify.com",
        id: 9,
        email: "a@example.com",
      },
      admin: privacyAdmin({ created }),
    });
    expect(response.status).toBe(200);
    expect(created).toHaveLength(1);
  });

  it("returns 503 when admin is unreachable", async () => {
    const response = await handleCustomerRedact({
      shop: "shop.myshopify.com",
      topic: "customers/redact",
      payload: {
        shop_domain: "shop.myshopify.com",
        customer: { id: 9 },
      },
      admin: null,
    });
    expect(response.status).toBe(503);
  });

  it("shop redact deletes sessions even when admin is gone", async () => {
    const deleted: string[] = [];
    const response = await handleShopRedact({
      shop: "shop.myshopify.com",
      topic: "shop/redact",
      payload: { shop_domain: "shop.myshopify.com" },
      admin: null,
      deleteSessions: async (shop) => {
        deleted.push(shop);
      },
    });
    expect(response.status).toBe(200);
    expect(deleted).toEqual(["shop.myshopify.com"]);
  });
});

describe("erasure", () => {
  it("clears a stand-in app-owned customer metafield and is idempotent", async () => {
    const deleted: string[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
      const brief17 = existingDefinitionResponse(query, options?.variables);
      if (brief17) return brief17;
        if (query.includes("DeleteCustomerAppMetafields")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
          }>;
          deleted.push(...fields.map((field) => field.key));
          return json({
            metafieldsDelete: { deletedMetafields: [], userErrors: [] },
          });
        }
        if (query.includes("CustomerAppMetafields")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  { namespace: "$app", key: "list_uk" },
                  { namespace: "$app", key: "back_in_stock" },
                ],
              },
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListKlaviyoOutbox")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("ErasureShopId")) {
          return json({ shop: { id: "gid://shopify/Shop/1" } });
        }
        if (query.includes("DeleteShopMetafield")) {
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("ImportBatchDefinition")) {
          return json({
            metaobjectDefinitionByType: {
              id: "def",
              fieldDefinitions: IMPORT_FIELDS,
            },
          });
        }
        if (query.includes("ImportBatches")) {
          return json({
            shop: { id: "gid://shopify/Shop/1" },
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({
            metaobjectDefinitionByType: { id: "def" },
          });
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await eraseCustomer(admin, "9");
    expect(deleted).toEqual(["list_uk", "back_in_stock"]);
    await eraseCustomer(admin, "9");
    expect(deleted).toEqual([
      "list_uk",
      "back_in_stock",
      "list_uk",
      "back_in_stock",
    ]);
  });

  it("shop erase is a logged no-op without admin", async () => {
    await expect(
      eraseShopStores(null, "shop.myshopify.com"),
    ).resolves.toBeUndefined();
  });

  it("leaves a job pending when email lookup fails", async () => {
    const updates: string[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
      const brief17 = existingDefinitionResponse(query, options?.variables);
      if (brief17) return brief17;
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "job",
                  handle: "job",
                  fields: [
                    { key: "shop", value: "shop.myshopify.com" },
                    { key: "received_at", value: "2026-12-01T00:00:00.000Z" },
                    { key: "customer_id", value: "" },
                    { key: "email", value: "a@example.com" },
                    { key: "status", value: "pending" },
                    { key: "last_error", value: "" },
                  ],
                },
              ],
            },
          });
        }
        if (query.includes("CustomersByExactEmail")) {
          throw new Error("lookup failed");
        }
        if (query.includes("UpdatePrivacyEntry")) {
          const fields = (options?.variables?.metaobject as {
            fields: Array<{ key: string; value: string }>;
          }).fields;
          updates.push(
            fields.find((field) => field.key === "status")?.value ?? "",
          );
          return json({ metaobjectUpdate: { userErrors: [] } });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await processErasureJobs(admin, "shop.myshopify.com");
    expect(updates).toEqual(["pending"]);
  });
});

function healthAdmin(options: {
  dead?: boolean;
  skippedOnly?: boolean;
  erasureAgeDays?: number;
  failedImport?: boolean;
  abandonedImport?: boolean;
  unreadableImport?: boolean;
  unreadableOutbox?: boolean;
  unreadableErasure?: boolean;
}): AdminGraphqlClient {
  const enqueuedAt = options.skippedOnly
    ? new Date().toISOString()
    : "2026-12-01T00:00:00.000Z";
  return {
    async graphql(query, graphqlOptions) {
      const brief17 = existingDefinitionResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
      if (query.includes("KlaviyoOutboxDefinition")) {
        return json({ metaobjectDefinitionByType: { id: "def" } });
      }
      if (query.includes("ListKlaviyoOutbox")) {
        if (options.unreadableOutbox) throw new Error("outbox unreadable");
        const nodes =
          options.dead || options.skippedOnly
            ? [
                {
                  id: "1",
                  handle: "e1",
                  fields: [
                    { key: "event_id", value: "e1" },
                    { key: "message_type", value: "event" },
                    { key: "event_type", value: "saved" },
                    { key: "payload", value: "{}" },
                    { key: "customer_id", value: "9" },
                    { key: "market_key", value: "uk" },
                    { key: "occurred_at", value: "2026-12-01T00:00:00.000Z" },
                    { key: "enqueued_at", value: enqueuedAt },
                    { key: "queue_seq", value: "1" },
                    { key: "language_source", value: "shopper" },
                  ],
                },
              ]
            : [];
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes,
          },
        });
      }
      if (query.includes("KlaviyoOutboxState")) {
        const key = String(graphqlOptions?.variables?.key ?? "");
        if (key.startsWith("klaviyo_del_")) {
          return json({ shop: { metafield: null } });
        }
        return json({
          shop: {
            metafield: {
              value: JSON.stringify({
                status: options.dead ? "dead" : "skipped",
                attempts: 1,
                lastError: null,
                sentAt: null,
                nextAttemptAt: null,
              }),
              compareDigest: "s",
            },
          },
        });
      }
      if (query.includes("ShopSavedItemsSettings")) {
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: {
              value: JSON.stringify({ outboxPendingFaultHours: 24 }),
              compareDigest: "s",
            },
          },
        });
      }
      if (query.includes("UnmatchedMarketCount")) {
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: { value: "0" },
          },
        });
      }
      if (query.includes("UnqueuedKlaviyoCount")) {
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: { value: "0" },
          },
        });
      }
      if (
        query.includes("ShopSettingsDefinition") ||
        query.includes("MarketKeyDefinition")
      ) {
        return json({
          metafieldDefinitions: {
            nodes: [{ id: "gid://shopify/MetafieldDefinition/1" }],
          },
        });
      }
      if (query.includes("PrivacyDefinition")) {
        return json({ metaobjectDefinitionByType: { id: "def" } });
      }
      if (query.includes("ListPrivacyEntries")) {
        const type = graphqlOptions?.variables?.type;
        if (options.unreadableErasure && type === "$app:erasure_job") {
          throw new Error("erasure unreadable");
        }
        const nodes =
          type === "$app:erasure_job" && options.erasureAgeDays != null
            ? [
                {
                  id: "job",
                  handle: "job",
                  fields: [
                    { key: "shop", value: "shop.myshopify.com" },
                    {
                      key: "received_at",
                      value: new Date(
                        Date.now() -
                          options.erasureAgeDays * 24 * 60 * 60 * 1000,
                      ).toISOString(),
                    },
                    { key: "customer_id", value: "9" },
                    { key: "email", value: "" },
                    { key: "status", value: "pending" },
                    { key: "last_error", value: "" },
                  ],
                },
              ]
            : [];
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes,
          },
        });
      }
      if (query.includes("ImportBatchDefinition")) {
        return json({
          metaobjectDefinitionByType: {
            id: "def",
            fieldDefinitions: IMPORT_FIELDS,
          },
        });
      }
      if (query.includes("ImportBatchStateIndex")) {
        if (options.unreadableImport) throw new Error("import index unreadable");
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafields: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: options.abandonedImport
                ? [
                    { key: "imp-1_s", value: "failed" },
                    { key: "imp-1_x", value: "abandoned" },
                  ]
                : options.failedImport
                  ? [{ key: "imp-1_s", value: "failed" }]
                  : [],
            },
          },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
}

describe("health summary", () => {
  it("reports a fault when a queue has a dead entry", async () => {
    const summary = await computeHealthSummary(healthAdmin({ dead: true }));
    expect(summary.outbox.dead).toBe(1);
    expect(summary.faults).toContain("dead_outbox");
    expect(summary.healthy).toBe(false);
  });

  it("reports healthy when the queue is inside the threshold with only skipped entries", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ skippedOnly: true }),
    );
    expect(summary.outbox.skipped).toBe(1);
    expect(summary.healthy).toBe(true);
  });

  it("faults when an erasure job has been pending more than 7 days", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ erasureAgeDays: 8 }),
    );
    expect(summary.faults).toContain("stale_erasure_job");
  });

  it("counts a genuinely failed import batch from version status", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ failedImport: true }),
    );
    expect(summary.failedImportBatches).toBe(1);
    expect(summary.faults).toContain("failed_import");
    expect(summary.healthy).toBe(false);
  });

  it("treats an unreadable health source as unknown and not healthy", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ unreadableImport: true }),
    );
    expect(summary.failedImportBatches).toBeNull();
    expect(summary.faults).toContain("unknown_import");
    expect(summary.healthy).toBe(false);
  });

  it("does not count an abandoned import tombstone as a failed batch", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ abandonedImport: true }),
    );
    expect(summary.failedImportBatches).toBe(0);
    expect(summary.faults).not.toContain("failed_import");
    expect(summary.healthy).toBe(true);
  });

  it("reports an unreadable outbox without aborting the rest of the summary", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ unreadableOutbox: true, failedImport: true }),
    );
    expect(summary.outbox.pending).toBeNull();
    expect(summary.outbox.dead).toBeNull();
    expect(summary.faults).toContain("unknown_outbox");
    expect(summary.failedImportBatches).toBe(1);
    expect(summary.faults).toContain("failed_import");
    expect(summary.healthy).toBe(false);
  });

  it("reports unreadable erasure jobs as unknown rather than zero", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ unreadableErasure: true }),
    );
    expect(summary.pendingErasureJobs).toBeNull();
    expect(summary.faults).toContain("unknown_erasure");
    expect(summary.healthy).toBe(false);
  });
});

describe("scheduler health credential", () => {
  it("rejects a bad credential", async () => {
    const request = new Request("https://app.example/scheduler/health", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer nope",
      },
      body: JSON.stringify({ shop: "sfjr-wishlist-dev.myshopify.com" }),
    });
    const result = await authorizeScheduler(request, "secret");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it("fails closed when the credential is unset", async () => {
    const request = new Request("https://app.example/scheduler/health", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer secret",
      },
      body: JSON.stringify({ shop: "sfjr-wishlist-dev.myshopify.com" }),
    });
    const result = await authorizeScheduler(request, "");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });
});

describe("storefront analytics artefacts", () => {
  it("marks a moved bag line and ships the diagnostic event", () => {
    const bag = readFileSync(
      join(root, "extensions/saved-items/assets/saved-items-page-bag.js"),
      "utf8",
    );
    expect(bag).toContain('_saved_items: "1"');
    const analytics = readFileSync(
      join(root, "extensions/saved-items/assets/saved-items-analytics.js"),
      "utf8",
    );
    expect(analytics).toContain("saved_items:diagnostic");
    expect(analytics).toContain("saved_items:save");
    expect(analytics).toContain("if (root.SavedItemsAnalytics) return;");
    const pixel = readFileSync(join(root, "docs/saved-items-pixel.js"), "utf8");
    expect(pixel).toContain("saved_items:diagnostic");
    const docs = readFileSync(join(root, "docs/analytics.md"), "utf8");
    expect(docs).toContain("unknown");
    expect(docs).toContain("saved_items:diagnostic");
  });

  it("emits a bag-page removal with the stored surface, variant, and price", async () => {
    const window = new Window({ url: "https://shop.example/apps/saved-items" });
    window.document.body.innerHTML = `
      <script type="application/json" data-saved-items-state>${JSON.stringify({
        marketKey: "640264ab53e5",
        signedIn: true,
        customerId: "101",
        items: [
          {
            p: "11",
            v: "22",
            t: "2026-12-22T12:00:00.000Z",
            w: "bag",
            pr: { amount: "19.99", currency: "GBP" },
          },
        ],
        proxyPath: "/apps/saved-items",
        locale: "en",
      })}</script>
      <div data-saved-items-page></div>
    `;
    const published: Array<{ name: string; data: Record<string, unknown> }> = [];
    (window as unknown as { Shopify: unknown }).Shopify = {
      analytics: {
        publish(name: string, data: Record<string, unknown>) {
          published.push({ name, data });
        },
      },
    };
    window.fetch = (async () =>
      new Response(JSON.stringify({ items: [], count: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof window.fetch;
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document =
      window.document;
    window.eval(
      readFileSync(
        join(root, "extensions/saved-items/assets/saved-items-analytics.js"),
        "utf8",
      ),
    );
    await window.fetch("/apps/saved-items/remove", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        marketKey: "640264ab53e5",
        productId: "11",
        surface: "saved-page",
      }),
    });
    const removal = published.find((entry) => entry.name === "saved_items:remove");
    expect(removal?.data.surface).toBe("bag");
    expect(removal?.data.variant_id).toBe("22");
    expect(removal?.data.price_amount).toBe("19.99");
    expect(removal?.data.price_currency).toBe("GBP");
    expect(removal?.data.product_id).toBe("11");
  });
});

describe("webhook HMAC helper shape", () => {
  it("documents that Shopify signs the raw body", () => {
    const body = '{"shop_domain":"shop.myshopify.com"}';
    const digest = createHmac("sha256", "secret")
      .update(body, "utf8")
      .digest("base64");
    expect(digest.length).toBeGreaterThan(10);
  });
});

describe("compliance shop and topic binding", () => {
  it("rejects a mismatched payload shop without writing", async () => {
    const admin = { graphql: vi.fn() } as unknown as AdminGraphqlClient;
    const response = await handleDataRequest({
      shop: "shop.myshopify.com",
      topic: "customers/data_request",
      payload: {
        shop_domain: "other.myshopify.com",
        customer: { id: 9, email: "a@example.com" },
      },
      admin,
    });
    expect(response.status).toBe(400);
    expect(admin.graphql).not.toHaveBeenCalled();
  });

  it("rejects a mismatched authenticated topic without writing", async () => {
    const admin = { graphql: vi.fn() } as unknown as AdminGraphqlClient;
    const deleted: string[] = [];
    const response = await handleShopRedact({
      shop: "shop.myshopify.com",
      topic: "customers/redact",
      payload: { shop_domain: "shop.myshopify.com" },
      admin,
      deleteSessions: async (shop) => {
        deleted.push(shop);
      },
    });
    expect(response.status).toBe(400);
    expect(admin.graphql).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
  });
});

describe("unresolved data requests", () => {
  it("records categories as not determinable when the customer cannot be matched", async () => {
    const created: Array<Record<string, unknown>> = [];
    const admin = privacyAdmin({ created });
    const original = admin.graphql.bind(admin);
    admin.graphql = (async (query, options) => {
      if (query.includes("CustomersByExactEmail")) {
        return json({ customers: { nodes: [] } });
      }
      return original(query, options);
    }) as typeof admin.graphql;
    const response = await handleDataRequest({
      shop: "shop.myshopify.com",
      topic: "customers/data_request",
      payload: {
        shop_domain: "shop.myshopify.com",
        customer: { email: "nobody@example.com" },
      },
      admin,
    });
    expect(response.status).toBe(200);
    const fields = created[0]?.fields as Array<{ key: string; value: string }>;
    expect(fields.find((field) => field.key === "match")?.value).toBe(
      "not_determinable",
    );
    expect(fields.find((field) => field.key === "categories")?.value).toContain(
      "not determinable",
    );
  });
});

describe("pixel schema", () => {
  it("rejects a payload that carries an email address", async () => {
    const { readFileSync } = await import("node:fs");
    const { runInNewContext } = await import("node:vm");
    const handlers: Record<string, (event: { customData: unknown }) => void> =
      {};
    const logs: unknown[][] = [];
    runInNewContext(readFileSync(join(root, "docs/saved-items-pixel.js"), "utf8"), {
      analytics: {
        subscribe(name: string, handler: (event: { customData: unknown }) => void) {
          handlers[name] = handler;
        },
      },
      console: {
        log: (...args: unknown[]) => {
          logs.push(args);
        },
      },
    });
    handlers["saved_items:save"]?.({
      customData: {
        event_id: "e1",
        schema_version: 1,
        product_id: "11",
        variant_id: null,
        market_key: "uk",
        size_selected: false,
        price_amount: null,
        price_currency: null,
        language: "en",
        surface: "pdp",
        email: "a@example.com",
      },
    });
    expect(logs.some((entry) => entry[0] === "saved_items_pixel_invalid")).toBe(
      true,
    );
  });
});

describe("snapshot sharding", () => {
  it("stores more than 2,100 products without exceeding the JSON metafield limit", async () => {
    const { writeAnalyticsSnapshot, readAnalyticsSnapshot, ANALYTICS_SNAPSHOT_JSON_LIMIT } =
      await import("../app/lib/analytics-snapshot.server");
    const lists = [
      {
        marketKey: "uk",
        items: Array.from({ length: 2100 }, (_, index) => item(String(index + 1))),
      },
    ];
    const snapshot = snapshotFromLists(lists, "2026-12-31T00:00:00.000Z");
    const stored = new Map<string, string>();
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
      const brief17 = existingDefinitionResponse(query, options?.variables);
      if (brief17) return brief17;
        if (query.includes("query AnalyticsSnapshotShard")) {
          const key = String(options?.variables?.key);
          return json({ shop: { metafield: { value: stored.get(key) ?? null } } });
        }
        if (query.includes("AnalyticsSnapshotKeys")) {
          return json({
            shop: {
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [...stored.keys()].map((key) => ({ key })),
              },
            },
          });
        }
        if (query.includes("DeleteAnalyticsSnapshotShards")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
          }>;
          for (const field of fields) stored.delete(field.key);
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("query AnalyticsSnapshot")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: stored.has("analytics_snapshot")
                ? { value: stored.get("analytics_snapshot"), compareDigest: "s" }
                : null,
            },
          });
        }
        if (query.includes("SetAnalyticsSnapshot")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
            value: string;
          }>;
          for (const field of fields) {
            expect(Buffer.byteLength(field.value, "utf8")).toBeLessThanOrEqual(
              ANALYTICS_SNAPSHOT_JSON_LIMIT,
            );
            stored.set(field.key, field.value);
          }
          return json({ metafieldsSet: { userErrors: [] } });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await writeAnalyticsSnapshot(admin, snapshot);
    expect([...stored.keys()].some((key) => key.startsWith("analytics_snapshot_"))).toBe(
      true,
    );
    const read = await readAnalyticsSnapshot(admin);
    expect(read && read !== "unreadable" && read.counts).toHaveLength(2100);
    expect(read && read !== "unreadable" && read.producedAt).toBe(
      "2026-12-31T00:00:00.000Z",
    );
  });

  it("lets a reader finish the previous generation after replacement cleanup", async () => {
    const { writeAnalyticsSnapshot, readAnalyticsSnapshot } = await import(
      "../app/lib/analytics-snapshot.server"
    );
    const stored = new Map<string, string>();
    const gate: { release: () => void } = { release: () => undefined };
    const paused = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    let shardReads = 0;
    let holdReads = false;
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
      const brief17 = existingDefinitionResponse(query, options?.variables);
      if (brief17) return brief17;
        if (query.includes("query AnalyticsSnapshotShard")) {
          const key = String(options?.variables?.key);
          if (holdReads) {
            shardReads += 1;
            if (shardReads === 1) await paused;
          }
          return json({ shop: { metafield: { value: stored.get(key) ?? null } } });
        }
        if (query.includes("AnalyticsSnapshotKeys")) {
          return json({
            shop: {
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [...stored.keys()].map((key) => ({ key })),
              },
            },
          });
        }
        if (query.includes("DeleteAnalyticsSnapshotShards")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
          }>;
          for (const field of fields) stored.delete(field.key);
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("query AnalyticsSnapshot")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: stored.has("analytics_snapshot")
                ? { value: stored.get("analytics_snapshot"), compareDigest: "s" }
                : null,
            },
          });
        }
        if (query.includes("SetAnalyticsSnapshot")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
            value: string;
          }>;
          for (const field of fields) stored.set(field.key, field.value);
          return json({ metafieldsSet: { userErrors: [] } });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    const first = snapshotFromLists(
      [
        {
          marketKey: "uk",
          items: Array.from({ length: 2100 }, (_, index) => item(String(index + 1))),
        },
      ],
      "2026-12-31T00:00:00.000Z",
    );
    await writeAnalyticsSnapshot(admin, first);
    expect(
      [...stored.keys()].filter((key) => key.startsWith("analytics_snapshot_")).length,
    ).toBeGreaterThan(1);
    holdReads = true;
    const reading = readAnalyticsSnapshot(admin);
    await vi.waitFor(() => expect(shardReads).toBe(1));
    const second = snapshotFromLists(
      [{ marketKey: "uk", items: [item("9")] }],
      "2026-12-31T01:00:00.000Z",
    );
    await writeAnalyticsSnapshot(admin, second);
    gate.release();
    const during = await reading;
    expect(during && during !== "unreadable" && during.producedAt).toBe(
      "2026-12-31T00:00:00.000Z",
    );
    expect(during && during !== "unreadable" && during.counts).toEqual(first.counts);
    const after = await readAnalyticsSnapshot(admin);
    expect(after && after !== "unreadable" && after.producedAt).toBe(
      "2026-12-31T01:00:00.000Z",
    );
    expect(after && after !== "unreadable" && after.counts).toEqual(second.counts);
  });
});

describe("populated erasure", () => {
  it("erases one customer, leaves the other, stays silent, and is idempotent", async () => {
    const outbox = [
      {
        id: "live",
        handle: "live",
        customerId: "9",
        status: "pending",
      },
      {
        id: "dead",
        handle: "dead",
        customerId: "9",
        status: "dead",
      },
      {
        id: "other",
        handle: "other",
        customerId: "8",
        status: "pending",
      },
    ];
    const metafields: Record<string, Array<{ namespace: string; key: string }>> = {
      "9": [
        { namespace: "$app", key: "list_uk" },
        { namespace: "$app", key: "back_in_stock" },
      ],
      "8": [{ namespace: "$app", key: "list_uk" }],
    };
    let progress = {
      completedGroups: ["9:uk", "8:uk"],
      writingGroup: "9:uk",
      generation: 1,
    };
    let operations = [
      { customerId: "9", marketKey: "uk" },
      { customerId: "8", marketKey: "uk" },
    ];
    let results = [
      { customerId: "9", marketKey: "uk" },
      { customerId: "8", marketKey: "uk" },
    ];
    const requests = [
      {
        id: "req9",
        handle: "req9",
        fields: {
          shop: "shop.myshopify.com",
          received_at: "2026-12-01T00:00:00.000Z",
          due_at: "2026-12-31T00:00:00.000Z",
          customer_id: "",
          email: "nine@example.com",
          phone: "",
          match: "not_determinable",
          categories: '["not determinable"]',
        },
      },
      {
        id: "req8",
        handle: "req8",
        fields: {
          shop: "shop.myshopify.com",
          received_at: "2026-12-01T00:00:00.000Z",
          due_at: "2026-12-31T00:00:00.000Z",
          customer_id: "8",
          email: "eight@example.com",
          phone: "",
          match: "customer_id",
          categories: '["saved lists"]',
        },
      },
    ];
    const deletedOutbox: string[] = [];
    const created: string[] = [];
    const shopDeletes: string[] = [];
    const outboxStates: Record<string, Record<string, unknown>> = {};

    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
      const brief17 = existingDefinitionResponse(query, options?.variables);
      if (brief17) return brief17;
        if (query.includes("DeleteCustomerAppMetafields")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            ownerId: string;
            key: string;
          }>;
          const customerId = fields[0]?.ownerId.endsWith("/8") ? "8" : "9";
          metafields[customerId] = (metafields[customerId] ?? []).filter(
            (field) => !fields.some((entry) => entry.key === field.key),
          );
          return json({
            metafieldsDelete: { deletedMetafields: [], userErrors: [] },
          });
        }
        if (query.includes("CustomerAppMetafields")) {
          const id = String(options?.variables?.id ?? "");
          const customerId = id.endsWith("/8") ? "8" : "9";
          return json({
            customer: {
              id,
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: metafields[customerId] ?? [],
              },
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListKlaviyoOutbox")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: outbox.map((entry) => ({
                id: entry.id,
                handle: entry.handle,
                fields: [{ key: "customer_id", value: entry.customerId }],
              })),
            },
          });
        }
        if (query.includes("ReadKlaviyoOutboxEntry")) {
          const handle = String(
            (options?.variables?.handle as { handle?: string } | undefined)
              ?.handle ?? "",
          );
          const row = outbox.find((entry) => entry.handle === handle);
          return json({
            metaobjectByHandle: row ? { id: row.id, handle: row.handle } : null,
          });
        }
        if (query.includes("DeleteKlaviyoOutboxEntry")) {
          const id = String(options?.variables?.id);
          deletedOutbox.push(id);
          const index = outbox.findIndex((entry) => entry.id === id);
          if (index >= 0) outbox.splice(index, 1);
          return json({
            metaobjectDelete: { deletedId: id, userErrors: [] },
          });
        }
        if (query.includes("KlaviyoOutboxShop") || query.includes("ErasureShopId")) {
          return json({ shop: { id: "gid://shopify/Shop/1" } });
        }
        if (query.includes("SetKlaviyoOutboxState")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
            value: string;
          }>;
          if (!fields[0]?.key.startsWith("klaviyo_del_")) {
            outboxStates[fields[0]!.key] = JSON.parse(fields[0]!.value) as Record<
              string,
              unknown
            >;
          }
          return json({ metafieldsSet: { metafields: [], userErrors: [] } });
        }
        if (query.includes("DeleteKlaviyoOutboxState")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
          }>;
          if (!fields[0]?.key.startsWith("klaviyo_del_")) {
            delete outboxStates[fields[0]!.key];
          }
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("KlaviyoOutboxState")) {
          const key = String(options?.variables?.key ?? "");
          if (key.startsWith("klaviyo_del_")) {
            return json({ shop: { metafield: null } });
          }
          const stored = outboxStates[key];
          return json({
            shop: {
              metafield: {
                value: JSON.stringify(
                  stored ?? {
                    status: "pending",
                    attempts: 0,
                    lastError: null,
                    sentAt: null,
                    nextAttemptAt: null,
                  },
                ),
                compareDigest: "s",
              },
            },
          });
        }
        if (query.includes("DeleteShopMetafield")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
          }>;
          shopDeletes.push(...fields.map((field) => field.key));
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("ImportBatchDefinition")) {
          return json({
            metaobjectDefinitionByType: {
              id: "def",
              fieldDefinitions: IMPORT_FIELDS,
            },
          });
        }
        if (query.includes("ImportBatches")) {
          return json({
            shop: { id: "gid://shopify/Shop/1" },
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "gid://shopify/Metaobject/imp",
                  handle: "imp-1",
                  fields: [
                    { key: "created_at", value: "2026-12-01T00:00:00.000Z" },
                    { key: "caller", value: "test" },
                    { key: "shop", value: "shop.myshopify.com" },
                    { key: "validate_only", value: "false" },
                    { key: "item_count", value: "2" },
                    { key: "operations", value: JSON.stringify(operations) },
                  ],
                },
              ],
            },
          });
        }
        if (query.includes("ImportBatchByHandle")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              deleting: null,
              creating: null,
              status: { value: "complete", compareDigest: "s" },
              progress: {
                value: JSON.stringify(progress),
                compareDigest: "p",
              },
              result1: { value: JSON.stringify(results), compareDigest: "r" },
              result2: null,
              result3: null,
              result4: null,
              result5: null,
              result6: null,
              result7: null,
              result8: null,
            },
            metaobjectByHandle: {
              id: "gid://shopify/Metaobject/imp",
              handle: "imp-1",
              fields: [
                { key: "created_at", value: "2026-12-01T00:00:00.000Z" },
                { key: "caller", value: "test" },
                { key: "shop", value: "shop.myshopify.com" },
                { key: "validate_only", value: "false" },
                { key: "item_count", value: "2" },
                { key: "operations", value: JSON.stringify(operations) },
              ],
            },
          });
        }
        if (query.includes("RewriteImportOperations")) {
          const fields = (
            options?.variables?.metaobject as {
              fields: Array<{ key: string; value: string }>;
            }
          ).fields;
          const raw = fields.find((field) => field.key === "operations")?.value;
          operations = JSON.parse(raw ?? "[]") as typeof operations;
          return json({ metaobjectUpdate: { userErrors: [] } });
        }
        if (query.includes("SetImportBatchVersion")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
            value: string;
          }>;
          const progressField = fields.find((field) => field.key.endsWith("_p"));
          const resultsField = fields.find((field) => field.key.endsWith("_r"));
          if (progressField) progress = JSON.parse(progressField.value) as typeof progress;
          if (resultsField) results = JSON.parse(resultsField.value) as typeof results;
          return json({
            metafieldsSet: {
              metafields: fields.map((field) => ({
                key: field.key,
                compareDigest: "n",
              })),
              userErrors: [],
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: requests.map((request) => ({
                id: request.id,
                handle: request.handle,
                fields: Object.entries(request.fields).map(([key, value]) => ({
                  key,
                  value,
                })),
              })),
            },
          });
        }
        if (query.includes("UpdatePrivacyEntry")) {
          const id = String(options?.variables?.id);
          const fields = (
            options?.variables?.metaobject as {
              fields: Array<{ key: string; value: string }>;
            }
          ).fields;
          const request = requests.find((entry) => entry.id === id);
          if (request) {
            for (const field of fields) {
              request.fields[field.key as keyof typeof request.fields] = field.value;
            }
          }
          return json({ metaobjectUpdate: { userErrors: [] } });
        }
        if (query.includes("CreateKlaviyoOutbox") || query.includes("CreatePrivacyEntry")) {
          created.push(query);
          return json({
            metaobjectCreate: {
              metaobject: { id: "x", handle: "x" },
              userErrors: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };

    await eraseCustomer(admin, "9", "nine@example.com");
    expect(metafields["9"]).toEqual([]);
    expect(metafields["8"]).toEqual([{ namespace: "$app", key: "list_uk" }]);
    expect(outbox.map((entry) => entry.id)).toEqual(["other"]);
    expect(deletedOutbox.sort()).toEqual(["dead", "live"]);
    expect(operations.map((entry) => entry.customerId)).toEqual(["redacted", "8"]);
    expect(results.map((entry) => entry.customerId)).toEqual(["redacted", "8"]);
    expect(progress.completedGroups).toEqual(["redacted:uk", "8:uk"]);
    expect(progress.writingGroup).toBe("redacted:uk");
    expect(requests[0]?.fields.email).toBe("redacted");
    expect(requests[1]?.fields.email).toBe("eight@example.com");
    expect(created).toEqual([]);
    expect(shopDeletes).toContain("klaviyo_qseq_9");

    await eraseCustomer(admin, "9", "nine@example.com");
    expect(outbox.map((entry) => entry.id)).toEqual(["other"]);
    expect(requests[1]?.fields.customer_id).toBe("8");
    expect(created).toEqual([]);
  });

  it("fails the outbox step when queue-sequence deletion is rejected", async () => {
    const admin: AdminGraphqlClient = {
      async graphql(query) {
      const brief17 = existingDefinitionResponse(query, undefined);
      if (brief17) return brief17;
        if (query.includes("CustomerAppMetafields")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListKlaviyoOutbox")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("ErasureShopId")) {
          return json({ shop: { id: "gid://shopify/Shop/1" } });
        }
        if (query.includes("DeleteShopMetafield")) {
          return json({
            metafieldsDelete: { userErrors: [{ message: "denied" }] },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await expect(eraseCustomer(admin, "9")).rejects.toThrow("denied");
  });

  it("keeps an outbox entry discoverable when state deletion is rejected", async () => {
    const outbox = [{ id: "live", handle: "live", customerId: "9" }];
    let rejectState = true;
    const jobUpdates: string[] = [];
    let storedState: Record<string, unknown> = {
      status: "pending",
      attempts: 0,
      lastError: null,
      sentAt: null,
      nextAttemptAt: null,
    };
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
      const brief17 = existingDefinitionResponse(query, options?.variables);
      if (brief17) return brief17;
        if (query.includes("CustomerAppMetafields")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListKlaviyoOutbox")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: outbox.map((entry) => ({
                id: entry.id,
                handle: entry.handle,
                fields: [{ key: "customer_id", value: entry.customerId }],
              })),
            },
          });
        }
        if (query.includes("ReadKlaviyoOutboxEntry")) {
          const handle = String(
            (options?.variables?.handle as { handle?: string } | undefined)
              ?.handle ?? "",
          );
          const row = outbox.find((entry) => entry.handle === handle);
          return json({
            metaobjectByHandle: row ? { id: row.id, handle: row.handle } : null,
          });
        }
        if (query.includes("SetKlaviyoOutboxState")) {
          const fields = (options?.variables?.metafields ?? []) as Array<{
            key: string;
            value: string;
          }>;
          if (!fields[0]?.key.startsWith("klaviyo_del_")) {
            storedState = JSON.parse(fields[0]!.value) as Record<string, unknown>;
          }
          return json({ metafieldsSet: { metafields: [], userErrors: [] } });
        }
        if (query.includes("DeleteKlaviyoOutboxState")) {
          if (rejectState) {
            return json({
              metafieldsDelete: { userErrors: [{ message: "state denied" }] },
            });
          }
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("KlaviyoOutboxState")) {
          const key = String(options?.variables?.key ?? "");
          if (key.startsWith("klaviyo_del_")) {
            return json({ shop: { metafield: null } });
          }
          return json({
            shop: {
              metafield: {
                value: JSON.stringify(storedState),
                compareDigest: "s",
              },
            },
          });
        }
        if (query.includes("DeleteKlaviyoOutboxEntry")) {
          const id = String(options?.variables?.id);
          const index = outbox.findIndex((entry) => entry.id === id);
          if (index >= 0) outbox.splice(index, 1);
          return json({
            metaobjectDelete: { deletedId: id, userErrors: [] },
          });
        }
        if (query.includes("KlaviyoOutboxShop") || query.includes("ErasureShopId")) {
          return json({ shop: { id: "gid://shopify/Shop/1" } });
        }
        if (query.includes("DeleteShopMetafield")) {
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("ImportBatchDefinition")) {
          return json({
            metaobjectDefinitionByType: {
              id: "def",
              fieldDefinitions: IMPORT_FIELDS,
            },
          });
        }
        if (query.includes("ImportBatches")) {
          return json({
            shop: { id: "gid://shopify/Shop/1" },
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListPrivacyEntries")) {
          const type = options?.variables?.type;
          const nodes =
            type === "$app:erasure_job"
              ? [
                  {
                    id: "job",
                    handle: "job",
                    fields: [
                      { key: "shop", value: "shop.myshopify.com" },
                      { key: "received_at", value: "2026-12-01T00:00:00.000Z" },
                      { key: "customer_id", value: "9" },
                      { key: "email", value: "" },
                      { key: "status", value: "pending" },
                      { key: "last_error", value: "" },
                    ],
                  },
                ]
              : [];
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes,
            },
          });
        }
        if (query.includes("UpdatePrivacyEntry")) {
          const fields = (
            options?.variables?.metaobject as {
              fields: Array<{ key: string; value: string }>;
            }
          ).fields;
          const status = fields.find((field) => field.key === "status")?.value;
          if (status) jobUpdates.push(status);
          return json({ metaobjectUpdate: { userErrors: [] } });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };

    await processErasureJobs(admin, "shop.myshopify.com");
    expect(outbox).toHaveLength(1);
    expect(jobUpdates).toEqual(["pending"]);

    rejectState = false;
    await processErasureJobs(admin, "shop.myshopify.com");
    expect(outbox).toHaveLength(0);
    expect(jobUpdates).toEqual(["pending", "complete"]);
  });

  it("does not erase another customer's request through a shared historical email", async () => {
    const requests = [
      {
        id: "req8",
        handle: "req8",
        fields: {
          shop: "shop.myshopify.com",
          received_at: "2026-12-01T00:00:00.000Z",
          due_at: "2026-12-31T00:00:00.000Z",
          customer_id: "8",
          email: "shared@example.com",
          phone: "",
          match: "customer_id",
          categories: '["saved lists"]',
        },
      },
      {
        id: "req-open",
        handle: "req-open",
        fields: {
          shop: "shop.myshopify.com",
          received_at: "2026-12-01T00:00:00.000Z",
          due_at: "2026-12-31T00:00:00.000Z",
          customer_id: "",
          email: "shared@example.com",
          phone: "",
          match: "not_determinable",
          categories: '["not determinable"]',
        },
      },
    ];
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
      const brief17 = existingDefinitionResponse(query, options?.variables);
      if (brief17) return brief17;
        if (query.includes("CustomerAppMetafields")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListKlaviyoOutbox")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("ErasureShopId")) {
          return json({ shop: { id: "gid://shopify/Shop/1" } });
        }
        if (query.includes("DeleteShopMetafield")) {
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("ImportBatchDefinition")) {
          return json({
            metaobjectDefinitionByType: {
              id: "def",
              fieldDefinitions: IMPORT_FIELDS,
            },
          });
        }
        if (query.includes("ImportBatches")) {
          return json({
            shop: { id: "gid://shopify/Shop/1" },
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: requests.map((request) => ({
                id: request.id,
                handle: request.handle,
                fields: Object.entries(request.fields).map(([key, value]) => ({
                  key,
                  value,
                })),
              })),
            },
          });
        }
        if (query.includes("UpdatePrivacyEntry")) {
          const id = String(options?.variables?.id);
          const fields = (
            options?.variables?.metaobject as {
              fields: Array<{ key: string; value: string }>;
            }
          ).fields;
          const request = requests.find((entry) => entry.id === id);
          if (request) {
            for (const field of fields) {
              request.fields[field.key as keyof typeof request.fields] =
                field.value;
            }
          }
          return json({ metaobjectUpdate: { userErrors: [] } });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };

    await eraseCustomer(admin, "9", "shared@example.com");
    expect(requests[0]?.fields.customer_id).toBe("8");
    expect(requests[0]?.fields.email).toBe("shared@example.com");
    expect(requests[1]?.fields.email).toBe("redacted");
  });

  it("waits at most once per reserved GraphQL call", async () => {
    const waits: number[] = [];
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
    });
    let calls = 0;
    const deficit = {
      throttleStatus: {
        maximumAvailable: 1000,
        currentlyAvailable: 100,
        restoreRate: 50,
      },
    };
    const admin: AdminGraphqlClient = {
      async graphql(query) {
      const brief17 = existingDefinitionResponse(query, undefined);
      if (brief17) return brief17;
        calls += 1;
        const data = (() => {
          if (query.includes("CustomerAppMetafields")) {
            return {
              customer: {
                id: "gid://shopify/Customer/9",
                metafields: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
              },
            };
          }
          if (query.includes("KlaviyoOutboxDefinition")) {
            return { metaobjectDefinitionByType: { id: "def" } };
          }
          if (query.includes("ListKlaviyoOutbox")) {
            return {
              metaobjects: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            };
          }
          if (query.includes("ErasureShopId")) {
            return { shop: { id: "gid://shopify/Shop/1" } };
          }
          if (query.includes("DeleteShopMetafield")) {
            return { metafieldsDelete: { userErrors: [] } };
          }
          if (query.includes("ImportBatchDefinition")) {
            return {
              metaobjectDefinitionByType: {
                id: "def",
                fieldDefinitions: IMPORT_FIELDS,
              },
            };
          }
          if (query.includes("ImportBatches")) {
            return {
              shop: { id: "gid://shopify/Shop/1" },
              metaobjects: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            };
          }
          if (query.includes("PrivacyDefinition")) {
            return { metaobjectDefinitionByType: { id: "def" } };
          }
          if (query.includes("ListPrivacyEntries")) {
            return {
              metaobjects: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            };
          }
          throw new Error(`Unexpected query: ${query}`);
        })();
        return Response.json({ data, extensions: { cost: deficit } });
      },
    };
    await eraseCustomer(admin, "9");
    expect(calls).toBeGreaterThan(0);
    expect(waits).toHaveLength(calls);
  });
});

describe("stored analytics metadata", () => {
  it("keeps stored surface through ID-only reconciliation", () => {
    const window = new Window({ url: "https://shop.example/" });
    (globalThis as unknown as { window: Window }).window = window;
    window.eval(
      readFileSync(
        join(root, "extensions/saved-items/assets/saved-items-confirm.js"),
        "utf8",
      ),
    );
    const confirm = (
      window as unknown as {
        SavedItemsConfirm: {
          paintHeld: (
            held: Array<Record<string, unknown>>,
            incoming: Array<Record<string, unknown>>,
          ) => Array<Record<string, unknown>>;
        };
      }
    ).SavedItemsConfirm;
    const painted = confirm.paintHeld(
      [
        {
          p: "11",
          v: "22",
          t: "2026-12-22T12:00:00.000Z",
          pr: { amount: "19.99", currency: "GBP" },
          w: "bag",
          at: 1,
        },
      ],
      [{ p: "11", v: "22" }],
    );
    expect(painted[0]?.w).toBe("bag");
    expect(painted[0]?.pr).toEqual({ amount: "19.99", currency: "GBP" });
  });

  it("builds a removal from the displayed size-change variant and price", async () => {
    const window = new Window({ url: "https://shop.example/apps/saved-items" });
    window.document.body.innerHTML = `
      <script type="application/json" data-saved-items-state>${JSON.stringify({
        marketKey: "640264ab53e5",
        signedIn: true,
        customerId: "101",
        items: [
          {
            p: "11",
            v: "22",
            t: "2026-12-22T12:00:00.000Z",
            w: "bag",
            pr: { amount: "19.99", currency: "GBP" },
          },
        ],
        proxyPath: "/apps/saved-items",
        locale: "en",
      })}</script>
    `;
    const published: Array<{ name: string; data: Record<string, unknown> }> = [];
    (window as unknown as { Shopify: unknown }).Shopify = {
      analytics: {
        publish(name: string, data: Record<string, unknown>) {
          published.push({ name, data });
        },
      },
    };
    window.fetch = (async () =>
      new Response(JSON.stringify({ items: [], count: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof window.fetch;
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document =
      window.document;
    window.eval(
      readFileSync(
        join(root, "extensions/saved-items/assets/saved-items-analytics.js"),
        "utf8",
      ),
    );
    (
      window as unknown as {
        SavedItemsPage: { state: { items: Array<Record<string, unknown>> } };
      }
    ).SavedItemsPage = {
      state: {
        items: [
          {
            p: "11",
            v: "33",
            t: "2026-12-22T12:00:00.000Z",
            w: "bag",
            pr: { amount: "24.00", currency: "GBP" },
          },
        ],
      },
    };
    await window.fetch("/apps/saved-items/remove", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        marketKey: "640264ab53e5",
        productId: "11",
        surface: "saved-page",
      }),
    });
    const removal = published.find((entry) => entry.name === "saved_items:remove");
    expect(removal?.data.surface).toBe("bag");
    expect(removal?.data.variant_id).toBe("33");
    expect(removal?.data.price_amount).toBe("24.00");
  });
});

describe("analytics URL matching", () => {
  async function publishFrom(url: string) {
    const window = new Window({ url: "https://shop.example/products/coat" });
    window.document.body.innerHTML = `
      <script type="application/json" data-saved-items-state>${JSON.stringify({
        marketKey: "uk",
        items: [],
        proxyPath: "/apps/saved-items",
        locale: "en",
      })}</script>
    `;
    const published: string[] = [];
    (window as unknown as { Shopify: unknown }).Shopify = {
      analytics: {
        publish(name: string) {
          published.push(name);
        },
      },
    };
    window.fetch = (async () =>
      new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof window.fetch;
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document =
      window.document;
    window.eval(
      readFileSync(
        join(root, "extensions/saved-items/assets/saved-items-analytics.js"),
        "utf8",
      ),
    );
    await window.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        productId: "11",
        marketKey: "uk",
        surface: "pdp",
      }),
    });
    return published;
  }

  it("ignores a save URL on another origin", async () => {
    expect(
      await publishFrom("https://other.example/apps/saved-items/save"),
    ).toEqual([]);
  });

  it("ignores a path that omits the proxy route separator", async () => {
    expect(await publishFrom("/apps/saved-itemssave")).toEqual([]);
  });
});

describe("pixel field presence", () => {
  function loadPixel() {
    const handlers: Record<string, (event: { customData: unknown }) => void> =
      {};
    const logs: unknown[][] = [];
    return import("node:vm").then(({ runInNewContext }) => {
      runInNewContext(readFileSync(join(root, "docs/saved-items-pixel.js"), "utf8"), {
        analytics: {
          subscribe(
            name: string,
            handler: (event: { customData: unknown }) => void,
          ) {
            handlers[name] = handler;
          },
        },
        console: {
          log: (...args: unknown[]) => {
            logs.push(args);
          },
        },
      });
      return { handlers, logs };
    });
  }

  it("rejects an item payload that omits documented fields", async () => {
    const { handlers, logs } = await loadPixel();
    handlers["saved_items:save"]?.({
      customData: {
        event_id: "e1",
        schema_version: 1,
        product_id: "11",
        size_selected: false,
      },
    });
    expect(logs.some((entry) => entry[0] === "saved_items_pixel_invalid")).toBe(
      true,
    );
  });

  it("rejects a page view that omits market and language", async () => {
    const { handlers, logs } = await loadPixel();
    handlers["saved_items:page_view"]?.({
      customData: {
        event_id: "e1",
        schema_version: 1,
      },
    });
    expect(logs.some((entry) => entry[0] === "saved_items_pixel_invalid")).toBe(
      true,
    );
  });
});

describe("partial outbox deletion stays undeliverable", () => {
  function drainAdmin(options: {
    rejectState?: boolean;
    rejectMetaobject?: boolean;
  }) {
    const outbox = [{ id: "dead", handle: "dead", customerId: "9" }];
    let deleting = false;
    let state: Record<string, unknown> | null = {
      status: "dead",
      attempts: 8,
      lastError: "gave up",
      sentAt: null,
      nextAttemptAt: null,
    };
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
      const brief17 = existingDefinitionResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
        if (query.includes("KlaviyoQueueBackoff") || query.includes("ShopSavedItemsSettings")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: null,
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListKlaviyoOutbox")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: outbox.map((entry) => ({
                id: entry.id,
                handle: entry.handle,
                fields: [
                  { key: "event_id", value: entry.handle },
                  { key: "message_type", value: "event" },
                  { key: "event_type", value: "saved" },
                  { key: "payload", value: "{}" },
                  { key: "customer_id", value: entry.customerId },
                  { key: "market_key", value: "uk" },
                  { key: "occurred_at", value: "2026-12-01T00:00:00.000Z" },
                  { key: "enqueued_at", value: "2026-12-01T00:00:00.000Z" },
                  { key: "queue_seq", value: "1" },
                  { key: "language_source", value: "shopper" },
                ],
              })),
            },
          });
        }
        if (query.includes("ReadKlaviyoOutboxEntry")) {
          const handle = String(
            (graphqlOptions?.variables?.handle as { handle?: string } | undefined)
              ?.handle ?? "",
          );
          const row = outbox.find((entry) => entry.handle === handle);
          return json({
            metaobjectByHandle: row ? { id: row.id, handle: row.handle } : null,
          });
        }
        if (query.includes("SetKlaviyoOutboxState")) {
          const fields = (graphqlOptions?.variables?.metafields ?? []) as Array<{
            key: string;
            value: string;
          }>;
          if (fields[0]?.key.startsWith("klaviyo_del_")) {
            deleting = true;
          } else {
            state = JSON.parse(fields[0]!.value) as Record<string, unknown>;
          }
          return json({ metafieldsSet: { metafields: [], userErrors: [] } });
        }
        if (query.includes("DeleteKlaviyoOutboxState")) {
          const fields = (graphqlOptions?.variables?.metafields ?? []) as Array<{
            key: string;
          }>;
          if (fields[0]?.key.startsWith("klaviyo_del_")) {
            deleting = false;
            return json({ metafieldsDelete: { userErrors: [] } });
          }
          if (options.rejectState) {
            return json({
              metafieldsDelete: { userErrors: [{ message: "state denied" }] },
            });
          }
          state = null;
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("KlaviyoOutboxState")) {
          const key = String(graphqlOptions?.variables?.key ?? "");
          if (key.startsWith("klaviyo_qseq_")) {
            return json({ shop: { metafield: null } });
          }
          if (key.startsWith("klaviyo_del_")) {
            return json({
              shop: { metafield: deleting ? { value: "1" } : null },
            });
          }
          return json({
            shop: {
              metafield: state
                ? { value: JSON.stringify(state), compareDigest: "s" }
                : null,
            },
          });
        }
        if (query.includes("KlaviyoOutboxShop") || query.includes("ErasureShopId")) {
          return json({ shop: { id: "gid://shopify/Shop/1" } });
        }
        if (query.includes("DeleteKlaviyoOutboxEntry")) {
          if (options.rejectMetaobject) {
            return json({
              metaobjectDelete: {
                deletedId: null,
                userErrors: [{ message: "entry denied" }],
              },
            });
          }
          outbox.length = 0;
          return json({
            metaobjectDelete: { deletedId: "dead", userErrors: [] },
          });
        }
        if (query.includes("CustomerAppMetafields")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        if (query.includes("ImportBatchDefinition")) {
          return json({
            metaobjectDefinitionByType: {
              id: "def",
              fieldDefinitions: IMPORT_FIELDS,
            },
          });
        }
        if (query.includes("ImportBatches")) {
          return json({
            shop: { id: "gid://shopify/Shop/1" },
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("DeleteShopMetafield")) {
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("OutboxClaimMetafields")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: state
                  ? [
                      {
                        key: "klaviyo_outbox_dead",
                        value: JSON.stringify(state),
                      },
                    ]
                  : [],
              },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    return { admin, outbox, currentState: () => state };
  }

  it("does not deliver when state deletion fails and the drain runs before retry", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: unknown[] = [];
    setKlaviyoTransportForTests(async (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return { status: 202, body: "", retryAfterMs: null };
    });
    const fixture = drainAdmin({ rejectState: true });
    await expect(eraseCustomer(fixture.admin, "9")).rejects.toThrow("state denied");
    expect(fixture.currentState()?.status).toBe("deleting");
    await drainKlaviyoOutbox(fixture.admin);
    expect(sent).toEqual([]);
    expect(fixture.outbox).toHaveLength(1);
  });

  it("does not deliver when metaobject deletion fails and the drain runs before retry", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: unknown[] = [];
    setKlaviyoTransportForTests(async (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return { status: 202, body: "", retryAfterMs: null };
    });
    const fixture = drainAdmin({ rejectMetaobject: true });
    await expect(eraseCustomer(fixture.admin, "9")).rejects.toThrow("entry denied");
    expect(fixture.currentState()).toBeNull();
    await drainKlaviyoOutbox(fixture.admin);
    expect(sent).toEqual([]);
    expect(fixture.outbox).toHaveLength(1);
  });
});

describe("lagging listing remove analytics", () => {
  it("publishes reconciled bag metadata when the embedded list is empty", async () => {
    const window = new Window({ url: "https://shop.example/collections/all" });
    window.document.body.innerHTML = `
      <script type="application/json" data-saved-items-state>${JSON.stringify({
        marketKey: "640264ab53e5",
        signedIn: true,
        customerId: "101",
        items: [],
        count: 0,
        proxyPath: "/apps/saved-items",
        locale: "en",
      })}</script>
    `;
    window.sessionStorage.setItem("saved_items_shopper_640264ab53e5", "101");
    window.sessionStorage.setItem(
      "saved_items_confirmed_101_640264ab53e5",
      JSON.stringify({
        customerId: "101",
        marketKey: "640264ab53e5",
        at: Date.now(),
        items: [
          {
            p: "11",
            v: "22",
            t: "2026-12-22T12:00:00.000Z",
            w: "bag",
            pr: { amount: "12.00", currency: "GBP" },
            at: Date.now(),
          },
        ],
      }),
    );
    const published: Array<{ name: string; data: Record<string, unknown> }> = [];
    (window as unknown as { Shopify: unknown }).Shopify = {
      analytics: {
        publish(name: string, data: Record<string, unknown>) {
          published.push({ name, data });
        },
      },
    };
    window.fetch = (async () =>
      new Response(JSON.stringify({ items: [], count: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof window.fetch;
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document =
      window.document;
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(
      readFileSync(
        join(root, "extensions/saved-items/assets/saved-items-confirm.js"),
        "utf8",
      ),
    );
    window.eval(
      readFileSync(
        join(root, "extensions/saved-items/assets/saved-items-ui-core.js"),
        "utf8",
      ),
    );
    window.eval(
      readFileSync(
        join(root, "extensions/saved-items/assets/saved-items-analytics.js"),
        "utf8",
      ),
    );
    await window.fetch("/apps/saved-items/remove", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        marketKey: "640264ab53e5",
        productId: "11",
        surface: "plp",
      }),
    });
    const removal = published.find((entry) => entry.name === "saved_items:remove");
    expect(removal?.data.surface).toBe("bag");
    expect(removal?.data.variant_id).toBe("22");
    expect(removal?.data.price_amount).toBe("12.00");
    expect(removal?.data.price_currency).toBe("GBP");
    expect(removal?.data.size_selected).toBe(true);
  });
});

describe("drain re-validates immediately before send", () => {
  function overlapAdmin(options?: {
    missingState?: boolean;
    rejectMetaobject?: boolean;
    holdContact?: Promise<void>;
    onContact?: () => void;
    messageType?: "event" | "profile_summary";
    onImportList?: () => void;
    onEntryRead?: () => void;
    rejectStateDelete?: boolean;
    failEntryRead?: boolean;
    onMarkRead?: () => void;
  }) {
    const outbox = [{ id: "live", handle: "live", customerId: "9" }];
    let deleting = false;
    let stateDigest = "s0";
    let digestSeq = 0;
    let state: Record<string, unknown> | null = options?.missingState
      ? null
      : {
          status: "pending",
          attempts: 0,
          lastError: null,
          sentAt: null,
          nextAttemptAt: null,
        };
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
      const brief17 = existingDefinitionResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
        if (
          query.includes("KlaviyoQueueBackoff") ||
          query.includes("ShopSavedItemsSettings") ||
          query.includes("KlaviyoConfigurationFault")
        ) {
          return json({
            shop: { id: "gid://shopify/Shop/1", metafield: null },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListKlaviyoOutbox")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: outbox.map((entry) => ({
                id: entry.id,
                handle: entry.handle,
                fields: [
                  { key: "event_id", value: entry.handle },
                  {
                    key: "message_type",
                    value: options?.messageType ?? "event",
                  },
                  {
                    key: "event_type",
                    value:
                      options?.messageType === "profile_summary"
                        ? "profile_summary"
                        : "Saved Item",
                  },
                  { key: "payload", value: JSON.stringify({ language: "en" }) },
                  { key: "customer_id", value: entry.customerId },
                  { key: "market_key", value: "uk" },
                  { key: "occurred_at", value: "2026-12-01T00:00:00.000Z" },
                  { key: "enqueued_at", value: "2026-12-01T00:00:00.000Z" },
                  { key: "queue_seq", value: "1" },
                  { key: "language_source", value: "background" },
                ],
              })),
            },
          });
        }
        if (query.includes("ReadKlaviyoOutboxEntry")) {
          if (options?.failEntryRead) throw new Error("entry unreadable");
          options?.onEntryRead?.();
          const handle = String(
            (graphqlOptions?.variables?.handle as { handle?: string } | undefined)
              ?.handle ?? "",
          );
          const row = outbox.find((entry) => entry.handle === handle);
          return json({
            metaobjectByHandle: row ? { id: row.id, handle: row.handle } : null,
          });
        }
        if (query.includes("SetKlaviyoOutboxState")) {
          const fields = (graphqlOptions?.variables?.metafields ?? []) as Array<{
            key: string;
            value: string;
            compareDigest?: string | null;
          }>;
          if (fields[0]?.key.startsWith("klaviyo_del_")) deleting = true;
          else {
            const incoming = fields[0]?.compareDigest ?? null;
            if (state && incoming !== stateDigest) {
              return json({
                metafieldsSet: {
                  metafields: [],
                  userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
                },
              });
            }
            if (!state && incoming) {
              return json({
                metafieldsSet: {
                  metafields: [],
                  userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
                },
              });
            }
            state = JSON.parse(fields[0]!.value) as Record<string, unknown>;
            digestSeq += 1;
            stateDigest = `s${digestSeq}`;
          }
          return json({ metafieldsSet: { metafields: [], userErrors: [] } });
        }
        if (query.includes("DeleteKlaviyoOutboxState")) {
          const fields = (graphqlOptions?.variables?.metafields ?? []) as Array<{
            key: string;
          }>;
          if (fields[0]?.key.startsWith("klaviyo_del_")) deleting = false;
          else if (options?.rejectStateDelete) {
            return json({
              metafieldsDelete: { userErrors: [{ message: "state denied" }] },
            });
          } else {
            state = null;
            stateDigest = "s0";
          }
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("KlaviyoOutboxState")) {
          const key = String(graphqlOptions?.variables?.key ?? "");
          if (key.startsWith("klaviyo_qseq_")) {
            return json({ shop: { metafield: null } });
          }
          if (key.startsWith("klaviyo_del_")) {
            options?.onMarkRead?.();
            return json({
              shop: { metafield: deleting ? { value: "1" } : null },
            });
          }
          return json({
            shop: {
              metafield: state
                ? { value: JSON.stringify(state), compareDigest: stateDigest }
                : null,
            },
          });
        }
        if (query.includes("KlaviyoOutboxShop") || query.includes("ErasureShopId")) {
          return json({ shop: { id: "gid://shopify/Shop/1" } });
        }
        if (query.includes("DeleteKlaviyoOutboxEntry")) {
          if (options?.rejectMetaobject) {
            return json({
              metaobjectDelete: {
                deletedId: null,
                userErrors: [{ message: "entry denied" }],
              },
            });
          }
          outbox.length = 0;
          return json({
            metaobjectDelete: { deletedId: "live", userErrors: [] },
          });
        }
        if (query.includes("SavedItemsCustomerContact")) {
          options?.onContact?.();
          if (options?.holdContact) await options.holdContact;
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              locale: "en",
              defaultEmailAddress: { emailAddress: "nine@example.com" },
            },
          });
        }
        if (query.includes("CustomerAppMetafields")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        if (query.includes("ImportBatchDefinition")) {
          return json({
            metaobjectDefinitionByType: {
              id: "def",
              fieldDefinitions: IMPORT_FIELDS,
            },
          });
        }
        if (query.includes("ImportBatches")) {
          options?.onImportList?.();
          return json({
            shop: { id: "gid://shopify/Shop/1" },
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("CustomerSavedItemsList")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafield: null,
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("DeleteShopMetafield")) {
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("ClearKlaviyoConfigurationFault")) {
          return json({ metafieldsDelete: { userErrors: [] } });
        }
        if (query.includes("OutboxClaimMetafields")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: state
                  ? [
                      {
                        key: "klaviyo_outbox_live",
                        value: JSON.stringify(state),
                      },
                    ]
                  : [],
              },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    return { admin, outbox, currentState: () => state };
  }

  it("does not deliver after erasure completes following the drain listing", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseContact: () => void = () => undefined;
    const holdContact = new Promise<void>((resolve) => {
      releaseContact = resolve;
    });
    let contactStarted = false;
    const fixture = overlapAdmin({
      holdContact,
      onContact: () => {
        contactStarted = true;
      },
    });
    const draining = drainKlaviyoOutbox(fixture.admin);
    try {
      await vi.waitFor(() => expect(contactStarted).toBe(true));
      await eraseCustomer(fixture.admin, "9");
      expect(fixture.outbox).toHaveLength(0);
    } finally {
      releaseContact();
    }
    await draining;
    expect(sent).toEqual([]);
  });

  it("does not deliver when a deletion mark lands during contact resolution", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseContact: () => void = () => undefined;
    const holdContact = new Promise<void>((resolve) => {
      releaseContact = resolve;
    });
    let contactStarted = false;
    const fixture = overlapAdmin({
      rejectMetaobject: true,
      holdContact,
      onContact: () => {
        contactStarted = true;
      },
    });
    const draining = drainKlaviyoOutbox(fixture.admin);
    try {
      await vi.waitFor(() => expect(contactStarted).toBe(true));
      await expect(eraseCustomer(fixture.admin, "9")).rejects.toThrow("entry denied");
      expect(fixture.outbox).toHaveLength(1);
    } finally {
      releaseContact();
    }
    await draining;
    expect(sent).toEqual([]);
  });

  it("still delivers an unmarked row whose state is missing", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const fixture = overlapAdmin({ missingState: true });
    await drainKlaviyoOutbox(fixture.admin);
    expect(sent.filter((url) => url.includes("/api/events"))).toHaveLength(1);
  });

  it("does not send after erasure while the drain holds a claim", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseClaim: () => void = () => undefined;
    setDrainClaimPauseForTests(
      new Promise<void>((resolve) => {
        releaseClaim = resolve;
      }),
    );
    const fixture = overlapAdmin();
    const draining = drainKlaviyoOutbox(fixture.admin);
    try {
      await vi.waitFor(() =>
        expect(fixture.currentState()?.claimedBy).toBe("drain"),
      );
      await expect(eraseCustomer(fixture.admin, "9")).rejects.toThrow(
        "outbox delete was not confirmed",
      );
      expect(fixture.outbox).toHaveLength(1);
      expect(sent).toEqual([]);
    } finally {
      releaseClaim();
    }
    await draining;
    expect(sent.some((url) => url.includes("/api/events"))).toBe(true);
    const sentBeforeErase = sent.length;
    await eraseCustomer(fixture.admin, "9");
    expect(fixture.outbox).toHaveLength(0);
    expect(sent).toHaveLength(sentBeforeErase);
  });

  it("does not send while erasure holds a claim before delete", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseClaim: () => void = () => undefined;
    setErasureClaimPauseForTests(
      new Promise<void>((resolve) => {
        releaseClaim = resolve;
      }),
    );
    const fixture = overlapAdmin();
    const erasing = eraseCustomer(fixture.admin, "9");
    try {
      await vi.waitFor(() =>
        expect(fixture.currentState()?.claimedBy).toBe("erasure"),
      );
      await drainKlaviyoOutbox(fixture.admin);
      expect(sent).toEqual([]);
      expect(fixture.outbox).toHaveLength(1);
    } finally {
      releaseClaim();
    }
    await erasing;
    expect(fixture.outbox).toHaveLength(0);
    await drainKlaviyoOutbox(fixture.admin);
    expect(sent).toEqual([]);
  });

  it("does not start a send that cannot finish before the claim expires", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setOutboxClaimMsForTests(80);
    setKlaviyoRequestTimeoutForTests(40);
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseClaim: () => void = () => undefined;
    setDrainClaimPauseForTests(
      new Promise<void>((resolve) => {
        releaseClaim = resolve;
      }),
    );
    const fixture = overlapAdmin();
    const draining = drainKlaviyoOutbox(fixture.admin);
    try {
      await vi.waitFor(() =>
        expect(fixture.currentState()?.claimedBy).toBe("drain"),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      releaseClaim();
    }
    await draining;
    expect(sent).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 90));
    await eraseCustomer(fixture.admin, "9");
    expect(fixture.outbox).toHaveLength(0);
    expect(sent).toEqual([]);
  });

  it.each(["event", "profile_summary"] as const)(
    "uses the persisted claim timestamp after a delayed write acknowledgement for %s",
    async (messageType) => {
      process.env.KLAVIYO_API_KEY = "pk_test";
      setOutboxClaimMsForTests(120);
      setKlaviyoRequestTimeoutForTests(15);
      const sent: string[] = [];
      setKlaviyoTransportForTests(async (url) => {
        sent.push(url);
        return { status: 202, body: "", retryAfterMs: null };
      });
      let releaseAck: () => void = () => undefined;
      setClaimWriteAckDelayForTests(
        new Promise<void>((resolve) => {
          releaseAck = resolve;
        }),
      );
      const fixture = overlapAdmin({ messageType });
      const draining = drainKlaviyoOutbox(fixture.admin);
      try {
        await vi.waitFor(() =>
          expect(fixture.currentState()?.claimedBy).toBe("drain"),
        );
        const claimedAt = Date.parse(String(fixture.currentState()?.claimedAt));
        await vi.waitFor(() => expect(Date.now() - claimedAt).toBeGreaterThan(121));
        await eraseCustomer(fixture.admin, "9");
        expect(fixture.outbox).toHaveLength(0);
      } finally {
        releaseAck();
      }
      await draining;
      expect(sent).toEqual([]);
    },
  );

  it("does not delete after the erasure claim expires and the drain takes over", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    setOutboxClaimMsForTests(80);
    setKlaviyoRequestTimeoutForTests(10);
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    let releaseClaim: () => void = () => undefined;
    setErasureClaimPauseForTests(
      new Promise<void>((resolve) => {
        releaseClaim = resolve;
      }),
    );
    const fixture = overlapAdmin();
    const erasing = eraseCustomer(fixture.admin, "9");
    try {
      await vi.waitFor(() =>
        expect(fixture.currentState()?.claimedBy).toBe("erasure"),
      );
      await new Promise((resolve) => setTimeout(resolve, 90));
      await drainKlaviyoOutbox(fixture.admin);
      expect(sent.some((url) => url.includes("/api/events"))).toBe(true);
    } finally {
      releaseClaim();
    }
    await expect(erasing).rejects.toThrow("outbox delete was not confirmed");
    expect(fixture.outbox).toHaveLength(1);
  });

  it("does not complete the job when an entry is queued during import redaction", async () => {
    const queued: Array<{ id: string; handle: string; customerId: string }> = [];
    const fixture = overlapAdmin({
      onImportList: () => {
        if (!queued.some((entry) => entry.handle === "late")) {
          queued.push({ id: "late", handle: "late", customerId: "9" });
        }
      },
    });
    const original = fixture.admin.graphql.bind(fixture.admin);
    fixture.admin.graphql = async (query, options) => {
      if (query.includes("ListKlaviyoOutbox") && queued.length) {
        for (const entry of queued) {
          if (!fixture.outbox.some((row) => row.handle === entry.handle)) {
            fixture.outbox.push(entry);
          }
        }
      }
      return original(query, options);
    };
    await expect(eraseCustomer(fixture.admin, "9")).rejects.toThrow(
      "outbox delete was not confirmed",
    );
    expect(fixture.outbox.some((entry) => entry.handle === "late")).toBe(true);
  });

  it.each(["event", "profile_summary"] as const)(
    "does not recreate deleted state when releasing a skipped %s claim",
    async (messageType) => {
      process.env.KLAVIYO_API_KEY = "pk_test";
      setOutboxClaimMsForTests(80);
      const sent: string[] = [];
      setKlaviyoTransportForTests(async (url) => {
        sent.push(url);
        return { status: 202, body: "", retryAfterMs: null };
      });
      let releaseClaim: () => void = () => undefined;
      setDrainClaimPauseForTests(
        new Promise<void>((resolve) => {
          releaseClaim = resolve;
        }),
      );
      const fixture = overlapAdmin({ messageType });
      const draining = drainKlaviyoOutbox(fixture.admin);
      try {
        await vi.waitFor(() =>
          expect(fixture.currentState()?.claimedBy).toBe("drain"),
        );
        await new Promise((resolve) => setTimeout(resolve, 90));
        await eraseCustomer(fixture.admin, "9");
        expect(fixture.outbox).toHaveLength(0);
        expect(fixture.currentState()).toBeNull();
      } finally {
        releaseClaim();
      }
      await draining;
      expect(sent).toEqual([]);
      expect(fixture.currentState()).toBeNull();
    },
  );

  it.each(["event", "profile_summary"] as const)(
    "does not delete a %s entry after the ownership digest goes stale",
    async (messageType) => {
      process.env.KLAVIYO_API_KEY = "pk_test";
      setOutboxClaimMsForTests(80);
      setKlaviyoRequestTimeoutForTests(10);
      const sent: string[] = [];
      setKlaviyoTransportForTests(async (url) => {
        sent.push(url);
        return { status: 202, body: "", retryAfterMs: null };
      });
      let releaseOwnership: () => void = () => undefined;
      setErasureOwnershipPauseForTests(
        new Promise<void>((resolve) => {
          releaseOwnership = resolve;
        }),
      );
      const fixture = overlapAdmin({ messageType });
      const erasing = eraseCustomer(fixture.admin, "9");
      try {
        await vi.waitFor(() =>
          expect(fixture.currentState()?.claimedBy).toBe("erasure"),
        );
        await new Promise((resolve) => setTimeout(resolve, 90));
        await drainKlaviyoOutbox(fixture.admin);
        expect(sent.length).toBeGreaterThan(0);
      } finally {
        releaseOwnership();
      }
      await expect(erasing).rejects.toThrow("outbox delete was not confirmed");
      expect(fixture.outbox).toHaveLength(1);
    },
  );

  it.each(["event", "profile_summary"] as const)(
    "does not leave claimed state when a %s entry vanishes during claim",
    async (messageType) => {
      process.env.KLAVIYO_API_KEY = "pk_test";
      const sent: string[] = [];
      setKlaviyoTransportForTests(async (url) => {
        sent.push(url);
        return { status: 202, body: "", retryAfterMs: null };
      });
      let releaseAcquire: () => void = () => undefined;
      setDrainClaimAcquirePauseForTests(
        new Promise<void>((resolve) => {
          releaseAcquire = resolve;
        }),
      );
      let entryRead = false;
      const fixture = overlapAdmin({
        messageType,
        onEntryRead: () => {
          entryRead = true;
        },
      });
      const draining = drainKlaviyoOutbox(fixture.admin);
      try {
        await vi.waitFor(() => expect(entryRead).toBe(true));
        await eraseCustomer(fixture.admin, "9");
        expect(fixture.outbox).toHaveLength(0);
        expect(fixture.currentState()).toBeNull();
      } finally {
        releaseAcquire();
      }
      await draining;
      expect(sent).toEqual([]);
      expect(fixture.currentState()).toBeNull();
    },
  );

  it.each(["event", "profile_summary"] as const)(
    "does not leave pending state when a %s entry is marked between claim reads",
    async (messageType) => {
      process.env.KLAVIYO_API_KEY = "pk_test";
      const sent: string[] = [];
      setKlaviyoTransportForTests(async (url) => {
        sent.push(url);
        return { status: 202, body: "", retryAfterMs: null };
      });
      let releaseMark: () => void = () => undefined;
      setDrainClaimMarkPauseForTests(
        new Promise<void>((resolve) => {
          releaseMark = resolve;
        }),
      );
      let releaseDelete: () => void = () => undefined;
      setErasureDeletePauseForTests(
        new Promise<void>((resolve) => {
          releaseDelete = resolve;
        }),
      );
      let markReads = 0;
      const fixture = overlapAdmin({
        messageType,
        onMarkRead: () => {
          markReads += 1;
        },
      });
      const draining = drainKlaviyoOutbox(fixture.admin);
      try {
        await vi.waitFor(() => expect(markReads).toBeGreaterThanOrEqual(2));
        const erasing = eraseCustomer(fixture.admin, "9");
        await vi.waitFor(() => expect(fixture.currentState()).toBeNull());
        releaseMark();
        await draining;
        expect(sent).toEqual([]);
        releaseDelete();
        await erasing;
        expect(fixture.outbox).toHaveLength(0);
        expect(fixture.currentState()).toBeNull();
      } finally {
        releaseMark();
        releaseDelete();
      }
    },
  );

  it.each(["event", "profile_summary"] as const)(
    "leaves a rejected %s cleanup claim standing for a later drain",
    async (messageType) => {
      process.env.KLAVIYO_API_KEY = "pk_test";
      const sent: string[] = [];
      setKlaviyoTransportForTests(async (url) => {
        sent.push(url);
        return { status: 202, body: "", retryAfterMs: null };
      });
      let releaseClaim: () => void = () => undefined;
      setDrainClaimPauseForTests(
        new Promise<void>((resolve) => {
          releaseClaim = resolve;
        }),
      );
      const options = { messageType, rejectStateDelete: true };
      const fixture = overlapAdmin(options);
      const draining = drainKlaviyoOutbox(fixture.admin);
      try {
        await vi.waitFor(() =>
          expect(fixture.currentState()?.claimedBy).toBe("drain"),
        );
        fixture.outbox.length = 0;
      } finally {
        releaseClaim();
      }
      await draining;
      expect(sent).toEqual([]);
      expect(fixture.currentState()?.claimedBy).toBe("drain");
      options.rejectStateDelete = false;
      await drainKlaviyoOutbox(fixture.admin);
      expect(sent).toEqual([]);
      expect(fixture.currentState()).toBeNull();
    },
  );

  it.each(["event", "profile_summary"] as const)(
    "writes no %s state when release cannot confirm the entry exists",
    async (messageType) => {
      process.env.KLAVIYO_API_KEY = "pk_test";
      const sent: string[] = [];
      setKlaviyoTransportForTests(async (url) => {
        sent.push(url);
        return { status: 202, body: "", retryAfterMs: null };
      });
      let releaseClaim: () => void = () => undefined;
      setDrainClaimPauseForTests(
        new Promise<void>((resolve) => {
          releaseClaim = resolve;
        }),
      );
      const options = { messageType, failEntryRead: false };
      const fixture = overlapAdmin(options);
      const draining = drainKlaviyoOutbox(fixture.admin);
      try {
        await vi.waitFor(() =>
          expect(fixture.currentState()?.claimedBy).toBe("drain"),
        );
        options.failEntryRead = true;
      } finally {
        releaseClaim();
      }
      await draining;
      expect(sent).toEqual([]);
      expect(fixture.currentState()?.claimedBy).toBe("drain");
      expect(fixture.currentState()?.attempts).toBe(0);
      options.failEntryRead = false;
      fixture.outbox.length = 0;
      await drainKlaviyoOutbox(fixture.admin);
      expect(sent).toEqual([]);
      expect(fixture.currentState()).toBeNull();
    },
  );
});





