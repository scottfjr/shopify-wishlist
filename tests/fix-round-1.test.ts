import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { setThrottleSleepForTests } from "../app/lib/admin-cost.server";
import {
  consumeExpiryPreview,
  dryRunExpiry,
  itemHasExpired,
  resetExpiryLocksForTests,
  resetExpiryPreviewsForTests,
  runExpiry,
  setExpirySleepForTests,
} from "../app/lib/expiry.server";
import type { SavedItem } from "../app/lib/saved-items.server";
import {
  SettingsConflictError,
  ensureDefaultSettings,
  saveSettings,
} from "../app/lib/settings.server";
import {
  defaultMarkerForm,
  validateSettingsForm,
} from "../app/lib/settings-validate";
import { existingDefinitionResponse } from "./definition-mocks";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-12-23T00:00:00.000Z");

afterEach(() => {
  resetExpiryLocksForTests();
  resetExpiryPreviewsForTests();
  setThrottleSleepForTests(null);
  setExpirySleepForTests(null);
});

function item(product: string, savedAt: string): SavedItem {
  return {
    p: product,
    v: null,
    t: savedAt,
    i: null,
    s: "storefront",
    w: "pdp",
    pr: null,
  };
}

function launchWrite(overrides: Record<string, unknown> = {}) {
  return validateSettingsForm({
    savedItemsLimit: "250",
    unavailableItems: "show",
    retentionDays: "365",
    expiryEnabled: "on",
    markets: {},
    ...defaultMarkerForm(),
    ...overrides,
  });
}

function detailsOf(entry: Record<string, unknown>) {
  const fields = (entry.fields ?? []) as Array<{ key: string; value: string }>;
  const details = fields.find((field) => field.key === "details")?.value;
  return details ? (JSON.parse(details) as Record<string, unknown>) : {};
}

describe("settings conflict and repair logging", () => {
  it("refuses a second stale submission against the original digest", async () => {
    const { admin, writes } = settingsAdmin({
      digest: "digest-2",
      value: { savedItemsLimit: 200, unavailableItems: "hide" },
    });
    await expect(
      saveSettings({
        admin,
        actor: "42",
        version: "digest-1",
        write: launchWrite({ savedItemsLimit: "180" }),
      }),
    ).rejects.toThrow(SettingsConflictError);
    await expect(
      saveSettings({
        admin,
        actor: "42",
        version: "digest-1",
        write: launchWrite({ savedItemsLimit: "180" }),
      }),
    ).rejects.toThrow(SettingsConflictError);
    expect(writes).toHaveLength(0);
    const source = readFileSync(join(root, "app/routes/app.settings.tsx"), "utf8");
    expect(source).toContain("key={data.version}");
  });

  it("logs a damaged stored value that a save replaces", async () => {
    const { admin, logs, writes } = settingsAdmin({
      value: {
        savedItemsLimit: 250,
        unavailableItems: "show",
        retentionDays: 365,
        expiryEnabled: "false",
      },
    });
    await saveSettings({
      admin,
      actor: "42",
      version: "digest-1",
      write: launchWrite({ expiryEnabled: "on" }),
    });
    const expiry = logs
      .map(detailsOf)
      .find((entry) => entry.setting === "expiryEnabled");
    expect(expiry).toMatchObject({
      oldValue: "false",
      newValue: true,
      status: "recorded",
    });
    expect(writes).toHaveLength(1);
  });

  it("keeps a concurrent first-load winner instead of writing defaults", async () => {
    let reads = 0;
    const writes: unknown[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query) {
        const existing = existingDefinitionResponse(query);
        if (existing) return existing;
        if (query.includes("SetShopSavedItemsSettings")) {
          writes.push(query);
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
          });
        }
        if (query.includes("ShopSavedItemsSettings")) {
          reads += 1;
          if (reads === 1) {
            return Response.json({
              data: {
                shop: { id: "gid://shopify/Shop/1", metafield: null },
              },
            });
          }
          return Response.json({
            data: {
              shop: {
                id: "gid://shopify/Shop/1",
                metafield: {
                  value: JSON.stringify({
                    savedItemsLimit: 180,
                    unavailableItems: "hide",
                  }),
                  compareDigest: "winner",
                },
              },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    const result = await ensureDefaultSettings(admin);
    expect(result.created).toBe(false);
    expect(result.settings.savedItemsLimit).toBe(180);
    expect(result.settings.unavailableItems).toBe("hide");
    expect(writes).toHaveLength(1);
  });
});

describe("expiry boundary, incomplete reads, preview and retries", () => {
  it("keeps an item that is exactly one retention period old", () => {
    const exact = item("1", "2026-11-23T00:00:00.000Z");
    const older = item("1", "2026-11-22T23:59:59.999Z");
    expect(itemHasExpired(exact, 30, NOW)).toBe(false);
    expect(itemHasExpired(older, 30, NOW)).toBe(true);
  });

  it("records an unfinished bulk read as incomplete with no counts", async () => {
    setExpirySleepForTests(async () => undefined);
    const logs: unknown[] = [];
    const admin = expiryAdmin({
      settings: { retentionDays: 30, expiryEnabled: true },
      lists: [],
      bulkStatus: "RUNNING",
      logs,
    });
    const result = await runExpiry({
      shop: "shop.myshopify.com",
      admin,
      actor: "42",
      nowMs: NOW,
      download: async () => "",
    });
    expect(result).toEqual({ incomplete: true });
    const details = logs.map((entry) =>
      detailsOf(entry as Record<string, unknown>),
    );
    expect(details.some((entry) => entry.status === "expiry_incomplete")).toBe(
      true,
    );
    expect(JSON.stringify(details)).not.toMatch(/customersScanned|itemsRemoved/);
  });

  it("binds a run to a preview for the same shop, staff and settings version", async () => {
    const admin = expiryAdmin({
      settings: { retentionDays: 30, expiryEnabled: true },
      lists: [],
    });
    expect(
      consumeExpiryPreview("missing", "shop.myshopify.com", "42", "settings"),
    ).toBe(false);
    const first = await dryRunExpiry(admin, {
      shop: "shop.myshopify.com",
      actor: "42",
      nowMs: NOW,
      download: async () => "",
    });
    expect(
      consumeExpiryPreview(
        first.previewId!,
        "shop.myshopify.com",
        "42",
        "changed",
      ),
    ).toBe(false);
    const second = await dryRunExpiry(admin, {
      shop: "shop.myshopify.com",
      actor: "42",
      nowMs: NOW,
      download: async () => "",
    });
    expect(
      consumeExpiryPreview(second.previewId!, "shop.myshopify.com", "99", "settings"),
    ).toBe(false);
    const third = await dryRunExpiry(admin, {
      shop: "shop.myshopify.com",
      actor: "42",
      nowMs: NOW,
      download: async () => "",
    });
    expect(
      consumeExpiryPreview(third.previewId!, "shop.myshopify.com", "42", "settings"),
    ).toBe(true);
  });

  it("backs off on the first settings read before starting bulk work", async () => {
    const order: string[] = [];
    setThrottleSleepForTests(async () => {
      order.push("wait");
    });
    const admin = expiryAdmin({
      settings: { retentionDays: 30, expiryEnabled: true },
      lists: [],
      throttleFirst: true,
      order,
    });
    await runExpiry({
      shop: "shop.myshopify.com",
      admin,
      actor: "42",
      nowMs: NOW,
      download: async () => "",
    });
    expect(order[0]).toBe("settings");
    expect(order.indexOf("wait")).toBeGreaterThan(0);
    expect(order.indexOf("wait")).toBeLessThan(order.indexOf("bulk"));
  });

  it("counts retry attempts per list rather than per batch", async () => {
    const attempts = new Map<string, number>();
    const admin = expiryAdmin({
      settings: { retentionDays: 30, expiryEnabled: true },
      lists: [
        {
          customer: "gid://shopify/Customer/1",
          key: "list_uk",
          items: [item("1", "2020-01-01T00:00:00.000Z")],
        },
        {
          customer: "gid://shopify/Customer/2",
          key: "list_uk",
          items: [item("2", "2020-01-01T00:00:00.000Z")],
        },
      ],
      staleList: "gid://shopify/Customer/2:list_uk",
      attempts,
    });
    const report = await runExpiry({
      shop: "shop.myshopify.com",
      admin,
      actor: "42",
      nowMs: NOW,
      download: async () =>
        [
          JSON.stringify({ id: "gid://shopify/Customer/1" }),
          JSON.stringify({
            key: "list_uk",
            value: JSON.stringify([item("1", "2020-01-01T00:00:00.000Z")]),
            compareDigest: "digest-list_uk",
            __parentId: "gid://shopify/Customer/1",
          }),
          JSON.stringify({ id: "gid://shopify/Customer/2" }),
          JSON.stringify({
            key: "list_uk",
            value: JSON.stringify([item("2", "2020-01-01T00:00:00.000Z")]),
            compareDigest: "digest-list_uk",
            __parentId: "gid://shopify/Customer/2",
          }),
        ].join("\n"),
    });
    expect(report).toMatchObject({ itemsRemoved: 1, listsSkipped: 1 });
    expect(attempts.get("gid://shopify/Customer/1:list_uk")).toBe(2);
    // The batch error named no index, so the lists are isolated. Customer 2
    // then uses its own three attempts; the unattributed batch write is extra.
    expect(attempts.get("gid://shopify/Customer/2:list_uk")).toBe(4);
  });
});

function settingsAdmin(options: {
  digest?: string;
  value: Record<string, unknown>;
}) {
  const logs: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const admin: AdminGraphqlClient = {
    async graphql(query, graphqlOptions) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      if (query.includes("SetShopSavedItemsSettings")) {
        writes.push(
          ...((graphqlOptions?.variables?.metafields ?? []) as Array<
            Record<string, unknown>
          >),
        );
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
        });
      }
      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify(options.value),
                compareDigest: options.digest ?? "digest-1",
              },
            },
          },
        });
      }
      if (query.includes("CreateSettingsChange")) {
        logs.push(
          (graphqlOptions?.variables?.metaobject ?? {}) as Record<
            string,
            unknown
          >,
        );
        return Response.json({
          data: { metaobjectCreate: { metaobject: { id: "1" }, userErrors: [] } },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
  return { admin, logs, writes };
}

function expiryAdmin(options: {
  settings: Record<string, unknown>;
  lists: Array<{ customer: string; key: string; items: SavedItem[] }>;
  bulkStatus?: string;
  throttleFirst?: boolean;
  staleList?: string;
  logs?: unknown[];
  order?: string[];
  attempts?: Map<string, number>;
}): AdminGraphqlClient {
  const live = new Map(
    options.lists.map((list) => [
      `${list.customer}:${list.key}`,
      { items: list.items, digest: `digest-${list.key}` },
    ]),
  );
  let settingsReads = 0;
  return {
    async graphql(query, graphqlOptions) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      const healthy = {
        throttleStatus: {
          maximumAvailable: 4000,
          currentlyAvailable: 3900,
          restoreRate: 200,
        },
      };
      const low = {
        throttleStatus: {
          maximumAvailable: 4000,
          currentlyAvailable: 100,
          restoreRate: 200,
        },
      };
      if (query.includes("ShopSavedItemsSettings")) {
        settingsReads += 1;
        options.order?.push("settings");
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
          extensions: {
            cost: options.throttleFirst && settingsReads === 1 ? low : healthy,
          },
        });
      }
      if (query.includes("StartSavedItemsExpiryRead")) {
        options.order?.push("bulk");
        return Response.json({
          data: {
            bulkOperationRunQuery: {
              bulkOperation: {
                id: "gid://shopify/BulkOperation/1",
                status: "CREATED",
              },
              userErrors: [],
            },
          },
          extensions: { cost: healthy },
        });
      }
      if (query.includes("SavedItemsExpiryBulk")) {
        return Response.json({
          data: {
            bulkOperation: {
              id: "gid://shopify/BulkOperation/1",
              status: options.bulkStatus ?? "COMPLETED",
              errorCode: null,
              url:
                options.bulkStatus && options.bulkStatus !== "COMPLETED"
                  ? null
                  : "https://example.test/bulk.jsonl",
            },
          },
          extensions: { cost: healthy },
        });
      }
      if (query.includes("SetCustomerSavedItemsList")) {
        const metafields = (graphqlOptions?.variables?.metafields ?? []) as Array<
          Record<string, unknown>
        >;
        for (const field of metafields) {
          const mapKey = `${field.ownerId}:${field.key}`;
          options.attempts?.set(
            mapKey,
            (options.attempts.get(mapKey) ?? 0) + 1,
          );
        }
        if (
          options.staleList &&
          metafields.some(
            (field) => `${field.ownerId}:${field.key}` === options.staleList,
          )
        ) {
          return Response.json({
            data: {
              metafieldsSet: {
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
            extensions: { cost: healthy },
          });
        }
        for (const field of metafields) {
          live.set(`${field.ownerId}:${field.key}`, {
            items: JSON.parse(String(field.value)) as SavedItem[],
            digest: "digest-next",
          });
        }
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
          extensions: { cost: healthy },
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
          extensions: { cost: healthy },
        });
      }
      if (query.includes("CreateSettingsChange")) {
        options.logs?.push(graphqlOptions?.variables?.metaobject);
        return Response.json({
          data: {
            metaobjectCreate: { metaobject: { id: "log" }, userErrors: [] },
          },
          extensions: { cost: healthy },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
}
