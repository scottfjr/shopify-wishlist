import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { setThrottleSleepForTests } from "../app/lib/admin-cost.server";
import {
  resetExpiryLocksForTests,
  resetExpiryPreviewsForTests,
  runExpiry,
} from "../app/lib/expiry.server";
import type { SavedItem } from "../app/lib/saved-items.server";

const NOW = Date.parse("2026-12-23T00:00:00.000Z");
const LOW = {
  throttleStatus: {
    maximumAvailable: 4000,
    currentlyAvailable: 100,
    restoreRate: 200,
  },
};
const HEALTHY = {
  throttleStatus: {
    maximumAvailable: 4000,
    currentlyAvailable: 3900,
    restoreRate: 200,
  },
};
// 100 available, 25% of 4000 is 1000, restore 200/s → 4500 ms.
const RESERVE_WAIT_MS = 4500;

afterEach(() => {
  resetExpiryLocksForTests();
  resetExpiryPreviewsForTests();
  setThrottleSleepForTests(null);
});

function item(product: string, savedAt: string): SavedItem {
  return {
    p: product,
    v: "1",
    t: savedAt,
    i: null,
    s: "product",
    w: "https://example.test",
    pr: null,
  };
}

function jsonl(
  lists: Array<{ customer: string; key: string; items: SavedItem[] }>,
): string {
  const lines: string[] = [];
  for (const list of lists) {
    lines.push(JSON.stringify({ id: list.customer }));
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

type Cost = typeof HEALTHY;

function mockRun(options: {
  listDefinition?: "present" | "missing";
  logDefinition?: "present" | "missing";
  lowOn?:
    | "list-lookup"
    | "list-create"
    | "log-lookup"
    | "log-create";
  incomplete?: boolean;
}) {
  const events: string[] = [];
  let listPresent = options.listDefinition !== "missing";
  let logPresent = options.logDefinition !== "missing";
  const lists = [
    {
      customer: "gid://shopify/Customer/1",
      key: "list_uk",
      items: [item("1", "2026-01-01T00:00:00.000Z")],
    },
  ];

  const admin: AdminGraphqlClient = {
    async graphql(query) {
      const costFor = (kind: typeof options.lowOn): Cost =>
        options.lowOn === kind ? LOW : HEALTHY;

      if (query.includes("EnsurePrivacyDefinition")) {
        return Response.json({
          data: {
            metaobjectDefinitionCreate: {
              metaobjectDefinition: {
                id: "gid://shopify/MetaobjectDefinition/privacy",
              },
              userErrors: [],
            },
          },
          extensions: { cost: HEALTHY },
        });
      }
      if (query.includes("PrivacyDefinition")) {
        return Response.json({
          data: {
            metaobjectDefinitionByType: {
              id: "gid://shopify/MetaobjectDefinition/privacy",
            },
          },
          extensions: { cost: HEALTHY },
        });
      }
      if (query.includes("ShopSavedItemsSettings")) {
        events.push("settings");
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({
                  retentionDays: 30,
                  expiryEnabled: true,
                }),
                compareDigest: "settings",
              },
            },
          },
          extensions: { cost: HEALTHY },
        });
      }
      if (query.includes("StartSavedItemsExpiryRead")) {
        events.push("bulk-start");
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
          extensions: { cost: HEALTHY },
        });
      }
      if (query.includes("SavedItemsExpiryBulk")) {
        events.push("bulk-status");
        return Response.json({
          data: {
            bulkOperation: {
              id: "gid://shopify/BulkOperation/1",
              status: options.incomplete ? "FAILED" : "COMPLETED",
              errorCode: options.incomplete ? "INTERNAL_SERVER_ERROR" : null,
              url: options.incomplete ? null : "https://example.test/bulk.jsonl",
            },
          },
          extensions: { cost: HEALTHY },
        });
      }
      if (query.includes("CreateCustomerSavedItemsDefinition")) {
        events.push("list-create");
        listPresent = true;
        return Response.json({
          data: {
            metafieldDefinitionCreate: {
              createdDefinition: { id: "gid://shopify/MetafieldDefinition/1" },
              userErrors: [],
            },
          },
          extensions: { cost: costFor("list-create") },
        });
      }
      if (query.includes("CustomerSavedItemsDefinition")) {
        events.push("list-lookup");
        return Response.json({
          data: {
            metafieldDefinitions: {
              nodes: listPresent
                ? [{ id: "gid://shopify/MetafieldDefinition/1" }]
                : [],
            },
          },
          extensions: { cost: costFor("list-lookup") },
        });
      }
      if (query.includes("SetCustomerSavedItemsList")) {
        events.push("list-write");
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
          extensions: { cost: HEALTHY },
        });
      }
      if (query.includes("SettingsChangeLogDefinition")) {
        events.push("log-lookup");
        return Response.json({
          data: {
            metaobjectDefinitionByType: logPresent
              ? { id: "gid://shopify/MetaobjectDefinition/1" }
              : null,
          },
          extensions: { cost: costFor("log-lookup") },
        });
      }
      if (query.includes("EnsureSettingsChangeDefinition")) {
        events.push("log-create");
        logPresent = true;
        return Response.json({
          data: {
            metaobjectDefinitionCreate: {
              metaobjectDefinition: {
                id: "gid://shopify/MetaobjectDefinition/1",
              },
              userErrors: [],
            },
          },
          extensions: { cost: costFor("log-create") },
        });
      }
      if (query.includes("CreateSettingsChange")) {
        events.push("log-write");
        return Response.json({
          data: {
            metaobjectCreate: { metaobject: { id: "log" }, userErrors: [] },
          },
          extensions: { cost: HEALTHY },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };

  return {
    admin,
    events,
    download: async () => jsonl(lists),
  };
}

function expectWaitBefore(events: string[], before: string, after: string) {
  const start = events.indexOf(before);
  const next = events.indexOf(after);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(next).toBeGreaterThan(start);
  expect(events.slice(start + 1, next)).toContain(`wait:${RESERVE_WAIT_MS}`);
}

describe("fix round 6 expiry definition reserve", () => {
  it("waits after a low-reserve list definition lookup before the customer write", async () => {
    const waits: number[] = [];
    const fixture = mockRun({
      listDefinition: "present",
      logDefinition: "present",
      lowOn: "list-lookup",
    });
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
      fixture.events.push(`wait:${ms}`);
    });
    await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expectWaitBefore(fixture.events, "list-lookup", "list-write");
    expect(waits).toContain(RESERVE_WAIT_MS);
  });

  it("waits after a low-reserve list definition create before the customer write", async () => {
    const fixture = mockRun({
      listDefinition: "missing",
      logDefinition: "present",
      lowOn: "list-create",
    });
    setThrottleSleepForTests(async (ms) => {
      fixture.events.push(`wait:${ms}`);
    });
    await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "scheduler",
      nowMs: NOW,
      download: fixture.download,
    });
    expect(fixture.events).toContain("list-create");
    expectWaitBefore(fixture.events, "list-create", "list-write");
  });

  it("waits after a low-reserve change-log lookup before the completed report write", async () => {
    const fixture = mockRun({
      listDefinition: "present",
      logDefinition: "present",
      lowOn: "log-lookup",
    });
    setThrottleSleepForTests(async (ms) => {
      fixture.events.push(`wait:${ms}`);
    });
    await runExpiry({
      shop: "shop.myshopify.com",
      admin: fixture.admin,
      actor: "42",
      nowMs: NOW,
      download: fixture.download,
    });
    expectWaitBefore(fixture.events, "log-lookup", "log-write");
  });

  it("waits after a low-reserve change-log create before the incomplete report write", async () => {
    const fixture = mockRun({
      logDefinition: "missing",
      lowOn: "log-create",
      incomplete: true,
    });
    setThrottleSleepForTests(async (ms) => {
      fixture.events.push(`wait:${ms}`);
    });
    await expect(
      runExpiry({
        shop: "shop.myshopify.com",
        admin: fixture.admin,
        actor: "scheduler",
        nowMs: NOW,
        download: fixture.download,
      }),
    ).resolves.toEqual({ incomplete: true });
    expect(fixture.events).toContain("log-create");
    expectWaitBefore(fixture.events, "log-create", "log-write");
  });
});
