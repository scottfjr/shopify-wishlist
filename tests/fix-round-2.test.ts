import { chromium } from "@playwright/test";
import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { setThrottleSleepForTests } from "../app/lib/admin-cost.server";
import {
  dryRunExpiry,
  resetExpiryLocksForTests,
  resetExpiryPreviewsForTests,
  runExpiry,
  setExpirySleepForTests,
} from "../app/lib/expiry.server";
import type { SavedItem } from "../app/lib/saved-items.server";
import { isValidSelector } from "../app/lib/settings-document";
import { saveSettings } from "../app/lib/settings.server";
import {
  defaultMarkerForm,
  validateSettingsForm,
} from "../app/lib/settings-validate";
import { existingDefinitionResponse } from "./definition-mocks";

const NOW = Date.parse("2026-12-23T00:00:00.000Z");
const settingsReadsReset = { current: 0 };

afterEach(() => {
  resetExpiryLocksForTests();
  resetExpiryPreviewsForTests();
  setThrottleSleepForTests(null);
  setExpirySleepForTests(null);
  settingsReadsReset.current = 0;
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

function detailsOf(entry: Record<string, unknown>) {
  const fields = (entry.fields ?? []) as Array<{ key: string; value: string }>;
  const details = fields.find((field) => field.key === "details")?.value;
  return details ? (JSON.parse(details) as Record<string, unknown>) : {};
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

describe("round 2 expiry confirmation and reads", () => {
  it("plans from the previewed snapshot and refuses a replaced or stale preview", async () => {
    let digest = "digest-a";
    let retentionDays = 365;
    const writes: unknown[] = [];
    const order: string[] = [];
    const admin = expiryAdmin({
      getSettings: () => ({
        digest,
        value: { retentionDays, expiryEnabled: true },
      }),
      lists: [
        {
          customer: "gid://shopify/Customer/1",
          key: "list_uk",
          items: [item("1", "2026-12-13T00:00:00.000Z")],
        },
      ],
      writes,
      order,
    });
    const previewA = await dryRunExpiry(admin, {
      shop: "shop.myshopify.com",
      actor: "42",
      nowMs: NOW,
      download: async () => jsonl(adminLists()),
    });
    expect(previewA.itemsAffected).toBe(0);

    const previewB = await dryRunExpiry(admin, {
      shop: "shop.myshopify.com",
      actor: "42",
      nowMs: NOW,
      download: async () => jsonl(adminLists()),
    });
    expect(previewB.previewId).not.toBe(previewA.previewId);

    digest = "digest-b";
    retentionDays = 1;
    order.length = 0;
    const changed = await runExpiry({
      shop: "shop.myshopify.com",
      admin,
      actor: "42",
      nowMs: NOW,
      previewId: previewA.previewId!,
      requirePreview: true,
      download: async () => jsonl(adminLists()),
    });
    expect(changed).toEqual({ previewMismatch: true });
    expect(writes).toHaveLength(0);
    expect(order).toEqual(["settings"]);

    const missing = await runExpiry({
      shop: "shop.myshopify.com",
      admin,
      actor: "42",
      nowMs: NOW,
      previewId: "",
      requirePreview: true,
      download: async () => jsonl(adminLists()),
    });
    expect(missing).toEqual({ previewMismatch: true });
    expect(writes).toHaveLength(0);
  });

  it("backs off on the confirmation settings read before bulk work", async () => {
    const order: string[] = [];
    setThrottleSleepForTests(async () => {
      order.push("wait");
    });
    const admin = expiryAdmin({
      getSettings: () => ({
        digest: "settings",
        value: { retentionDays: 30, expiryEnabled: true },
      }),
      lists: [],
      throttleFirst: true,
      order,
    });
    const preview = await dryRunExpiry(admin, {
      shop: "shop.myshopify.com",
      actor: "42",
      nowMs: NOW,
      download: async () => "",
    });
    order.length = 0;
    settingsReadsReset.current = 0;
    await runExpiry({
      shop: "shop.myshopify.com",
      admin,
      actor: "42",
      nowMs: NOW,
      previewId: preview.previewId!,
      requirePreview: true,
      download: async () => "",
    });
    expect(order[0]).toBe("settings");
    expect(order.indexOf("wait")).toBeGreaterThan(0);
    expect(order.indexOf("wait")).toBeLessThan(order.indexOf("bulk"));
  });

  it("records FAILED and CANCELED bulk reads as incomplete with no counts", async () => {
    setExpirySleepForTests(async () => undefined);
    for (const status of ["FAILED", "CANCELED"] as const) {
      const logs: unknown[] = [];
      const admin = expiryAdmin({
        getSettings: () => ({
          digest: "settings",
          value: { retentionDays: 30, expiryEnabled: true },
        }),
        lists: [],
        bulkStatus: status,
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
      expect(details).toEqual([
        expect.objectContaining({ status: "expiry_incomplete" }),
      ]);
      expect(JSON.stringify(details)).not.toMatch(
        /customersScanned|itemsRemoved/,
      );
    }
  });

  it("lets a neighbour succeed alone and gives the conflicted list its own third attempt", async () => {
    const attempts = new Map<string, number>();
    const writes: string[] = [];
    let batchFailed = false;
    const admin = expiryAdmin({
      getSettings: () => ({
        digest: "settings",
        value: { retentionDays: 30, expiryEnabled: true },
      }),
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
      attempts,
      onWrite: (fields) => {
        if (fields.length > 1 && !batchFailed) {
          batchFailed = true;
          return [{ code: "STALE_OBJECT", message: "stale", elementIndex: 0 }];
        }
        const key = `${fields[0]?.ownerId}:${fields[0]?.key}`;
        const count = attempts.get(key) ?? 0;
        if (key.startsWith("gid://shopify/Customer/1") && count < 2) {
          return [{ code: "STALE_OBJECT", message: "stale", elementIndex: 0 }];
        }
        writes.push(key);
        return [];
      },
    });
    const report = await runExpiry({
      shop: "shop.myshopify.com",
      admin,
      actor: "42",
      nowMs: NOW,
      download: async () =>
        jsonl([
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
        ]),
    });
    expect(report).toMatchObject({ itemsRemoved: 2, listsSkipped: 0 });
    expect(attempts.get("gid://shopify/Customer/1:list_uk")).toBe(3);
    expect(attempts.get("gid://shopify/Customer/2:list_uk")).toBe(1);
    expect(writes).toEqual([
      "gid://shopify/Customer/1:list_uk",
      "gid://shopify/Customer/2:list_uk",
    ]);
  });
});

describe("round 2 settings presence and selectors", () => {
  it("logs removal of a stored null market override", async () => {
    const logs: Array<Record<string, unknown>> = [];
    const writes: unknown[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
        const existing = existingDefinitionResponse(query);
        if (existing) return existing;
        if (query.includes("SetShopSavedItemsSettings")) {
          writes.push(options?.variables);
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
                  value: JSON.stringify({
                    savedItemsLimit: 250,
                    unavailableItems: "show",
                    retentionDays: 365,
                    expiryEnabled: true,
                    markets: { uk: { expiryEnabled: null } },
                  }),
                  compareDigest: "digest-1",
                },
              },
            },
          });
        }
        if (query.includes("CreateSettingsChange")) {
          logs.push(
            (options?.variables?.metaobject ?? {}) as Record<string, unknown>,
          );
          return Response.json({
            data: {
              metaobjectCreate: { metaobject: { id: "1" }, userErrors: [] },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await saveSettings({
      admin,
      actor: "42",
      version: "digest-1",
      write: launchWrite({ savedItemsLimit: "210" }),
    });
    const expiry = logs
      .map(detailsOf)
      .find((entry) => entry.setting === "expiryEnabled" && entry.market === "uk");
    expect(expiry).toMatchObject({
      oldValue: null,
      newValue: null,
      oldPresent: true,
      newPresent: false,
    });
    expect(writes).toHaveLength(1);
  });

  it("logs a present non-object market entry before replacing it", async () => {
    const logs: Array<Record<string, unknown>> = [];
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
        const existing = existingDefinitionResponse(query);
        if (existing) return existing;
        if (query.includes("SetShopSavedItemsSettings")) {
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
                  value: JSON.stringify({
                    savedItemsLimit: 250,
                    unavailableItems: "show",
                    retentionDays: 365,
                    expiryEnabled: true,
                    markets: { uk: null },
                  }),
                  compareDigest: "digest-1",
                },
              },
            },
          });
        }
        if (query.includes("CreateSettingsChange")) {
          logs.push(
            (options?.variables?.metaobject ?? {}) as Record<string, unknown>,
          );
          return Response.json({
            data: {
              metaobjectCreate: { metaobject: { id: "1" }, userErrors: [] },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await saveSettings({
      admin,
      actor: "42",
      version: "digest-1",
      write: launchWrite({ savedItemsLimit: "210" }),
    });
    const market = logs
      .map(detailsOf)
      .find((entry) => entry.setting === "markets" && entry.market === "uk");
    expect(market).toMatchObject({
      oldValue: null,
      newValue: null,
      oldPresent: true,
      newPresent: false,
    });
  });

  it("matches the browser verdict on rejected and accepted selectors", async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.setContent("<div></div>");
    const cases = [
      "div*",
      "li:nth-child(nope)",
      ":has(>)",
      ".",
      "[data-id=]",
      "123",
      ".product-card-wrapper, [data-saved-items-product]",
      "[id^='CardLink-'], [id^='StandardCardNoMediaLink-']",
      "slider-component .product-grid",
    ];
    try {
      for (const selector of cases) {
        const browserOk = await page.evaluate((value) => {
          try {
            document.querySelector(value);
            return true;
          } catch {
            return false;
          }
        }, selector);
        expect(isValidSelector(selector), selector).toBe(browserOk);
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
});

function adminLists() {
  return [
    {
      customer: "gid://shopify/Customer/1",
      key: "list_uk",
      items: [item("1", "2026-12-13T00:00:00.000Z")],
    },
  ];
}

function jsonl(
  lists: Array<{ customer: string; key: string; items: SavedItem[] }>,
) {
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

function expiryAdmin(options: {
  getSettings: () => { digest: string; value: Record<string, unknown> };
  lists: Array<{ customer: string; key: string; items: SavedItem[] }>;
  bulkStatus?: string;
  throttleFirst?: boolean;
  logs?: unknown[];
  order?: string[];
  writes?: unknown[];
  attempts?: Map<string, number>;
  onWrite?: (
    fields: Array<Record<string, unknown>>,
  ) => Array<{ code: string; message: string; elementIndex: number }>;
}): AdminGraphqlClient {
  const live = new Map(
    options.lists.map((list) => [
      `${list.customer}:${list.key}`,
      { items: list.items, digest: `digest-${list.key}` },
    ]),
  );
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
        settingsReadsReset.current += 1;
        options.order?.push("settings");
        const settings = options.getSettings();
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify(settings.value),
                compareDigest: settings.digest,
              },
            },
          },
          extensions: {
            cost:
              options.throttleFirst && settingsReadsReset.current === 1
                ? low
                : healthy,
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
        const errors = options.onWrite?.(metafields) ?? [];
        const staleIndexes = new Set(
          errors
            .filter((error) => error.code === "STALE_OBJECT")
            .map((error) => error.elementIndex),
        );
        metafields.forEach((field, index) => {
          if (errors.length && !staleIndexes.has(index) && metafields.length > 1) {
            return;
          }
          const mapKey = `${field.ownerId}:${field.key}`;
          options.attempts?.set(
            mapKey,
            (options.attempts.get(mapKey) ?? 0) + 1,
          );
        });
        if (errors.length) {
          return Response.json({
            data: { metafieldsSet: { userErrors: errors } },
            extensions: { cost: healthy },
          });
        }
        options.writes?.push(metafields);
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
