import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { setThrottleSleepForTests } from "../app/lib/admin-cost.server";
import {
  itemHasExpired,
  resetExpiryLocksForTests,
  resetExpiryPreviewsForTests,
  runExpiry,
  setExpirySleepForTests,
} from "../app/lib/expiry.server";
import type { SavedItem } from "../app/lib/saved-items.server";
import { existingDefinitionResponse } from "./definition-mocks";

afterEach(() => {
  resetExpiryLocksForTests();
  resetExpiryPreviewsForTests();
  setThrottleSleepForTests(null);
  setExpirySleepForTests(null);
});

const NOW = Date.parse("2026-12-23T00:00:00.000Z");

function item(product: string, savedAt: string, imported?: string | null): SavedItem {
  return {
    p: product,
    v: null,
    t: savedAt,
    i: imported ?? null,
    s: imported ? "import" : "storefront",
    w: "pdp",
    pr: null,
  };
}

function jsonl(lists: Array<{ customer: string; key: string; items: SavedItem[] }>) {
  const lines: string[] = [];
  const customers = new Set<string>();
  for (const list of lists) {
    if (!customers.has(list.customer)) {
      lines.push(JSON.stringify({ id: list.customer }));
      customers.add(list.customer);
    }
    lines.push(
      JSON.stringify({
        key: list.key,
        value: JSON.stringify(list.items),
        compareDigest: `digest-${list.key}`,
        __parentId: list.customer,
      }),
    );
  }
  return lines.join("\n");
}

function mockExpiryAdmin(options: {
  settings: Record<string, unknown>;
  lists: Array<{ customer: string; key: string; items: SavedItem[] }>;
  staleOnce?: boolean;
  throttle?: boolean;
}) {
  const writes: Array<Record<string, unknown>> = [];
  const logs: unknown[] = [];
  let staleUsed = false;
  const live = new Map(
    options.lists.map((list) => [
      `${list.customer}:${list.key}`,
      { items: list.items, digest: `digest-${list.key}` },
    ]),
  );

  const admin: AdminGraphqlClient = {
    async graphql(query, graphqlOptions) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      const cost = options.throttle
        ? {
            throttleStatus: {
              maximumAvailable: 4000,
              currentlyAvailable: 100,
              restoreRate: 200,
            },
          }
        : {
            throttleStatus: {
              maximumAvailable: 4000,
              currentlyAvailable: 3900,
              restoreRate: 200,
            },
          };
      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify(options.settings),
                compareDigest: "settings",
              },
            },
          },
          extensions: { cost },
        });
      }
      if (query.includes("StartSavedItemsExpiryRead")) {
        return Response.json({
          data: {
            bulkOperationRunQuery: {
              bulkOperation: { id: "gid://shopify/BulkOperation/1", status: "CREATED" },
              userErrors: [],
            },
          },
          extensions: { cost },
        });
      }
      if (query.includes("SavedItemsExpiryBulk")) {
        return Response.json({
          data: {
            bulkOperation: {
              id: "gid://shopify/BulkOperation/1",
              status: "COMPLETED",
              errorCode: null,
              url: "https://example.test/bulk.jsonl",
            },
          },
          extensions: { cost },
        });
      }
      if (query.includes("SetCustomerSavedItemsList")) {
        const metafields = (graphqlOptions?.variables?.metafields ?? []) as Array<
          Record<string, unknown>
        >;
        if (options.staleOnce && !staleUsed) {
          staleUsed = true;
          const first = metafields[0]!;
          const mapKey = `${first.ownerId}:${first.key}`;
          const current = live.get(mapKey);
          if (current) {
            current.items = [
              ...current.items,
              item("999", "2026-12-22T00:00:00.000Z"),
            ];
            current.digest = "digest-changed";
          }
          return Response.json({
            data: {
              metafieldsSet: {
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
            extensions: { cost },
          });
        }
        for (const field of metafields) {
          writes.push(field);
          live.set(`${field.ownerId}:${field.key}`, {
            items: JSON.parse(String(field.value)) as SavedItem[],
            digest: "digest-next",
          });
        }
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
          extensions: { cost },
        });
      }
      if (query.includes("CustomerSavedItemsList")) {
        const id = String(graphqlOptions?.variables?.id);
        const key = String(graphqlOptions?.variables?.key);
        const current = live.get(`${id}:${key}`);
        return Response.json({
          data: {
            customer: {
              id,
              metafield: current
                ? {
                    value: JSON.stringify(current.items),
                    compareDigest: current.digest,
                  }
                : null,
            },
          },
          extensions: { cost },
        });
      }
      if (query.includes("CreateSettingsChange")) {
        logs.push(graphqlOptions?.variables?.metaobject);
        return Response.json({
          data: { metaobjectCreate: { metaobject: { id: "log" }, userErrors: [] } },
          extensions: { cost },
        });
      }
      if (query.includes("PrivacyDefinition")) {
        return Response.json({
          data: {
            metaobjectDefinitionByType: {
              id: "gid://shopify/MetaobjectDefinition/privacy",
            },
          },
          extensions: { cost },
        });
      }
      if (query.includes("CreatePrivacyEntry")) {
        return Response.json({
          data: {
            metaobjectCreate: {
              metaobject: { id: "outcome", handle: "outcome" },
              userErrors: [],
            },
          },
          extensions: { cost },
        });
      }
      if (query.includes("AnalyticsSnapshotKeys")) {
        return Response.json({
          data: {
            shop: {
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
          extensions: { cost },
        });
      }
      if (query.includes("AnalyticsSnapshot") || query.includes("SetAnalyticsSnapshot")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: { value: null, compareDigest: null },
            },
            metafieldsSet: { userErrors: [] },
          },
          extensions: { cost },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };

  return {
    admin,
    writes,
    logs,
    live,
    download: async () =>
      jsonl(
        options.lists.map((list) => {
          const current = live.get(`${list.customer}:${list.key}`);
          return { ...list, items: current?.items ?? list.items };
        }),
      ),
  };
}

describe("expiry dates", () => {
  it("AC-13 measures imported items from the import date", () => {
    const imported = item(
      "1",
      "2024-01-01T00:00:00.000Z",
      "2026-12-01T00:00:00.000Z",
    );
    expect(itemHasExpired(imported, 365, NOW)).toBe(false);
    expect(
      itemHasExpired(
        item("1", "2024-01-01T00:00:00.000Z", "2025-01-01T00:00:00.000Z"),
        365,
        NOW,
      ),
    ).toBe(true);
  });
});

describe("expiry run", () => {
  it("AC-12 removes an old item and keeps a newer one, honouring a market override", async () => {
    const fixture = mockExpiryAdmin({
      settings: {
        retentionDays: 365,
        expiryEnabled: true,
        markets: { eu: { retentionDays: 30 } },
      },
      lists: [
        {
          customer: "gid://shopify/Customer/1",
          key: "list_eu",
          items: [
            item("1", "2026-10-01T00:00:00.000Z"),
            item("2", "2026-12-20T00:00:00.000Z"),
          ],
        },
        {
          customer: "gid://shopify/Customer/1",
          key: "list_us",
          items: [item("1", "2026-10-01T00:00:00.000Z")],
        },
      ],
    });
    const report = await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(report).toMatchObject({ itemsRemoved: 1, listsSkipped: 0 });
    expect(fixture.writes).toHaveLength(1);
    expect(JSON.parse(String(fixture.writes[0]?.value))).toEqual([
      item("2", "2026-12-20T00:00:00.000Z"),
    ]);
  });

  it("AC-30 skips a list when retention is damaged and deletes nothing", async () => {
    const fixture = mockExpiryAdmin({
      settings: { retentionDays: "nope", expiryEnabled: true },
      lists: [
        {
          customer: "gid://shopify/Customer/1",
          key: "list_aaaaaaaaaaaa",
          items: [item("1", "2020-01-01T00:00:00.000Z")],
        },
      ],
    });
    const report = await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(report).toMatchObject({ itemsRemoved: 0, listsSkipped: 1 });
    expect(fixture.writes).toHaveLength(0);
  });

  it("AC-14 removes nothing when expiry is off for the market", async () => {
    const fixture = mockExpiryAdmin({
      settings: {
        retentionDays: 1,
        expiryEnabled: true,
        markets: { uk: { expiryEnabled: false } },
      },
      lists: [
        {
          customer: "gid://shopify/Customer/1",
          key: "list_uk",
          items: [item("1", "2020-01-01T00:00:00.000Z")],
        },
      ],
    });
    const report = await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(report).toMatchObject({ itemsRemoved: 0 });
    expect(fixture.writes).toHaveLength(0);
  });

  it("AC-8 still expires a market that is switched off", async () => {
    const fixture = mockExpiryAdmin({
      settings: {
        retentionDays: 30,
        expiryEnabled: true,
        markets: { uk: { enabled: false } },
      },
      lists: [
        {
          customer: "gid://shopify/Customer/1",
          key: "list_uk",
          items: [item("1", "2020-01-01T00:00:00.000Z")],
        },
      ],
    });
    const report = await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(report).toMatchObject({ itemsRemoved: 1 });
  });

  it("AC-15 keeps an item whose saved date was reset", async () => {
    expect(itemHasExpired(item("1", "2026-12-22T00:00:00.000Z"), 365, NOW)).toBe(
      false,
    );
  });

  it("AC-16 retries a list that changed and keeps a concurrent save", async () => {
    const fixture = mockExpiryAdmin({
      settings: { retentionDays: 30, expiryEnabled: true },
      lists: [
        {
          customer: "gid://shopify/Customer/1",
          key: "list_uk",
          items: [item("1", "2020-01-01T00:00:00.000Z")],
        },
      ],
      staleOnce: true,
    });
    const report = await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(report).toMatchObject({ itemsRemoved: 1, listsSkipped: 0 });
    const written = JSON.parse(String(fixture.writes[0]?.value)) as SavedItem[];
    expect(written.map((entry) => entry.p)).toEqual(["999"]);
  });

  it("AC-17 writes a counts-only report and a second run removes nothing", async () => {
    const fixture = mockExpiryAdmin({
      settings: { retentionDays: 30, expiryEnabled: true },
      lists: [
        {
          customer: "gid://shopify/Customer/1",
          key: "list_uk",
          items: [item("1", "2026-12-20T00:00:00.000Z")],
        },
      ],
    });
    const first = await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(first).toEqual({
      customersScanned: 1,
      itemsRemoved: 0,
      listsSkipped: 0,
    });
    expect(JSON.stringify(first)).not.toMatch(/gid:\/\/shopify\/Customer|"p":/);
    const second = await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(second).toMatchObject({ itemsRemoved: 0 });
    expect(fixture.logs.length).toBe(2);
  });

  it("AC-19 refuses a second run while one is in progress", async () => {
    const fixture = mockExpiryAdmin({
      settings: { retentionDays: 30, expiryEnabled: true },
      lists: [],
    });
    const first = runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return "";
      },
    });
    const second = await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(second).toEqual({ alreadyRunning: true });
    await first;
  });

  it("AC-21 backs off when throttleStatus is under the 25% reserve", async () => {
    const waits: number[] = [];
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
    });
    const fixture = mockExpiryAdmin({
      settings: { retentionDays: 30, expiryEnabled: true },
      lists: [],
      throttle: true,
    });
    await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(waits.length).toBeGreaterThan(0);
    expect(Math.max(...waits)).toBeGreaterThanOrEqual(250);
  });

  it("AC-13 surfaces ACCESS_DENIED from expiry instead of retrying as throttling", async () => {
    let calls = 0;
    const waits: number[] = [];
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
    });
    const admin: AdminGraphqlClient = {
      async graphql() {
        calls += 1;
        return Response.json({
          errors: [
            {
              message: "Access denied for shop field.",
              extensions: { code: "ACCESS_DENIED" },
            },
          ],
          extensions: {
            cost: {
              throttleStatus: {
                maximumAvailable: 4000,
                currentlyAvailable: 3900,
                restoreRate: 200,
              },
            },
          },
        });
      },
    };

    await expect(
      runExpiry({
        shop: "shop.myshopify.com",
        admin,
        actor: "42",
        nowMs: NOW,
        download: async () => "",
      }),
    ).rejects.toThrow("Access denied for shop field.");
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(waits).toEqual([]);
  });
});
