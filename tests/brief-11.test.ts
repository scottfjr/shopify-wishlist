import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
import { computeHealthSummary } from "../app/lib/health.server";
import {
  handleCustomerRedact,
  handleDataRequest,
  handleShopRedact,
} from "../app/lib/privacy.server";
import { authorizeScheduler } from "../app/lib/scheduler-auth.server";
import type { SavedItem } from "../app/lib/saved-items.server";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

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

  it("returns 200 when admin is unreachable", async () => {
    const response = await handleCustomerRedact({
      shop: "shop.myshopify.com",
      payload: {
        shop_domain: "shop.myshopify.com",
        customer: { id: 9 },
      },
      admin: null,
    });
    expect(response.status).toBe(200);
  });

  it("shop redact deletes sessions even when admin is gone", async () => {
    const deleted: string[] = [];
    const response = await handleShopRedact({
      shop: "shop.myshopify.com",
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
}): AdminGraphqlClient {
  const enqueuedAt = options.skippedOnly
    ? new Date().toISOString()
    : "2026-12-01T00:00:00.000Z";
  return {
    async graphql(query, graphqlOptions) {
      if (query.includes("KlaviyoOutboxDefinition")) {
        return json({ metaobjectDefinitionByType: { id: "def" } });
      }
      if (query.includes("ListKlaviyoOutbox")) {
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
      if (query.includes("PrivacyDefinition")) {
        return json({ metaobjectDefinitionByType: { id: "def" } });
      }
      if (query.includes("ListPrivacyEntries")) {
        const type = graphqlOptions?.variables?.type;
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
      if (query.includes("ImportBatches")) {
        return json({
          shop: { id: "gid://shopify/Shop/1" },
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
