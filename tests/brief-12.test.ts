import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  readAnalyticsSnapshot,
  snapshotFromLists,
  writeAnalyticsSnapshot,
} from "../app/lib/analytics-snapshot.server";
import { lookupSavedProducts } from "../app/lib/admin-catalog.server";
import { loadOperationsPage } from "../app/lib/admin-operations.server";
import { presentOverview } from "../app/lib/admin-overview.server";
import {
  ADMIN_NAV,
  COUNTS_TAKEN_LABEL,
  NO_LONGER_AVAILABLE,
  NO_SNAPSHOT_MESSAGE,
  PAGE_HEADINGS,
  PRODUCT_TABLE_HEADINGS,
  SAVED_PRODUCTS_CSV_PATH,
  adminCopyContainsBannedName,
  klaviyoConfiguredState,
  labelImpliesMissingData,
  marketOptions,
  productsForMarket,
  savedProductsCsv,
  selectedMarketKey,
  setupChecklist,
  snapshotView,
} from "../app/lib/admin-presentation";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  parseSettingsDocument,
  resolveMarketSettings,
} from "../app/lib/settings-document";
import type { SavedItem } from "../app/lib/saved-items.server";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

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

function json(data: unknown) {
  return new Response(JSON.stringify({ data }));
}

function registeredAdminPath(fileName: string): string {
  const stem = fileName.replace(/\.tsx$/, "");
  if (stem === "app") return "/app";
  const parts = stem.split(".");
  if (parts.at(-1) === "_index") parts.pop();
  return `/${parts.join("/")}`;
}

function snapshotAdmin(options: {
  stored: Map<string, string>;
  failShardWrite?: boolean;
  failHeaderWrite?: boolean;
}): AdminGraphqlClient {
  return {
    async graphql(query, requestOptions) {
      if (query.includes("query AnalyticsSnapshotShard")) {
        const key = String(requestOptions?.variables?.key);
        return json({
          shop: { metafield: { value: options.stored.get(key) ?? null } },
        });
      }
      if (query.includes("AnalyticsSnapshotKeys")) {
        return json({
          shop: {
            metafields: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [...options.stored.keys()].map((key) => ({ key })),
            },
          },
        });
      }
      if (query.includes("DeleteAnalyticsSnapshotShards")) {
        const fields = (requestOptions?.variables?.metafields ?? []) as Array<{
          key: string;
        }>;
        for (const field of fields) options.stored.delete(field.key);
        return json({ metafieldsDelete: { userErrors: [] } });
      }
      if (query.includes("query AnalyticsSnapshot")) {
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: options.stored.has("analytics_snapshot")
              ? {
                  value: options.stored.get("analytics_snapshot"),
                  compareDigest: "s",
                }
              : null,
          },
        });
      }
      if (query.includes("SetAnalyticsSnapshot")) {
        const fields = (requestOptions?.variables?.metafields ?? []) as Array<{
          key: string;
          value: string;
        }>;
        const writingHeader = fields.some(
          (field) => field.key === "analytics_snapshot",
        );
        if (writingHeader && options.failHeaderWrite) {
          throw new Error("header write failed");
        }
        if (!writingHeader && options.failShardWrite) {
          throw new Error("shard write failed");
        }
        for (const field of fields) options.stored.set(field.key, field.value);
        return json({ metafieldsSet: { userErrors: [] } });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
}

function adminSources(): string[] {
  const routes = readdirSync(join(root, "app/routes"))
    .filter((name) => name.startsWith("app.") || name === "app.tsx")
    .map((name) => join(root, "app/routes", name));
  const components = readdirSync(join(root, "app/components/admin")).map(
    (name) => join(root, "app/components/admin", name),
  );
  return [...routes, ...components, join(root, "app/lib/admin-presentation.ts")];
}

describe("brief 12 admin presentation", () => {
  it("presents five nav areas with Overview as the landing page", () => {
    expect(ADMIN_NAV.map((item) => item.label)).toEqual([
      "Overview",
      "Saved products",
      "Settings",
      "Klaviyo",
      "Operations",
    ]);
    expect(ADMIN_NAV[0]?.href).toBe("/app");
    const nav = readFileSync(join(root, "app/routes/app.tsx"), "utf8");
    expect(nav).toContain("ADMIN_NAV");
    expect(nav).not.toContain("Home");
  });

  it("keeps every previous admin function reachable", () => {
    const operations = readFileSync(
      join(root, "app/routes/app.operations.tsx"),
      "utf8",
    );
    const settings = readFileSync(
      join(root, "app/routes/app.settings.tsx"),
      "utf8",
    );
    const overview = readFileSync(join(root, "app/routes/app._index.tsx"), "utf8");
    expect(overview).toContain("HealthSummaryView");
    expect(overview).toContain("Sync markets");
    expect(settings).toContain("saveSettings");
    expect(settings).toContain("Run expiry now");
    expect(settings).toContain("Confirm run");
    expect(settings).toContain("key={data.version}");
    expect(operations).toContain("Data requests");
    expect(operations).toContain("Pending deletions");
    expect(operations).toContain("Expiry runs");
    expect(operations).toContain("Import batches");
    expect(operations).toContain("Change log");
    expect(readFileSync(join(root, "app/routes/app.health.tsx"), "utf8")).toContain(
      'redirect("/app")',
    );
    expect(
      readFileSync(join(root, "app/routes/app.analytics.tsx"), "utf8"),
    ).toContain("/app/saved-products");
    expect(
      readFileSync(join(root, "app/routes/app.privacy.tsx"), "utf8"),
    ).toContain("/app/operations");
  });

  it("does not use the word Wishlist in the admin", () => {
    for (const file of adminSources()) {
      expect(adminCopyContainsBannedName(readFileSync(file, "utf8"))).toBe(false);
    }
    expect(adminCopyContainsBannedName(JSON.stringify(PAGE_HEADINGS))).toBe(false);
  });

  it("keeps unverifiable checklist steps without a completion state", () => {
    const steps = setupChecklist({
      shop: "example.myshopify.com",
      marketsWithKeys: 1,
      marketsListed: 2,
    });
    const themeSteps = steps.filter((step) => step.id !== "market-keys");
    expect(themeSteps.every((step) => step.observation == null)).toBe(true);
    expect(themeSteps.every((step) => /theme editor|integration guide/i.test(step.linkLabel))).toBe(
      true,
    );
    const confirmed = setupChecklist({
      shop: "example.myshopify.com",
      marketsWithKeys: 2,
      marketsListed: 2,
    }).find((step) => step.id === "market-keys");
    expect(confirmed?.observation).toBe(
      "2 of 2 markets have a saved-items key.",
    );
    expect(confirmed?.observation).not.toMatch(/active/i);
    expect(JSON.stringify(steps)).not.toMatch(/active/i);
  });

  it("applies honest labels to product tables and page headings", () => {
    for (const heading of [
      ...Object.values(PAGE_HEADINGS),
      ...PRODUCT_TABLE_HEADINGS,
      COUNTS_TAKEN_LABEL,
    ]) {
      expect(labelImpliesMissingData(heading)).toBe(false);
    }
    expect(labelImpliesMissingData("Guest counts")).toBe(true);
    expect(labelImpliesMissingData("Conversion rate")).toBe(true);
  });

  it("renders only the selected market and labels a switched-off market", () => {
    const parsed = parseSettingsDocument(
      JSON.stringify({
        markets: { uk: { enabled: false } },
      }),
    );
    const options = marketOptions(
      [
        { marketId: "1", marketName: "United Kingdom", key: "uk" },
        { marketId: "2", marketName: "Canada", key: "ca" },
        { marketId: "3", marketName: "No key", key: null },
      ],
      parsed,
    );
    expect(options.map((option) => option.key)).toEqual(["uk", "ca"]);
    expect(options[0]?.label).toContain("off");
    expect(options[1]?.label).not.toContain("off");
    expect(selectedMarketKey("uk", options)).toBe("uk");

    const snapshot = snapshotFromLists(
      [
        { marketKey: "uk", items: [item("11"), item("11"), item("12")] },
        { marketKey: "ca", items: [item("99")] },
      ],
      "2026-12-31T12:00:00.000Z",
    );
    expect(productsForMarket(snapshot, "uk").map((row) => row.productId)).toEqual([
      "11",
      "12",
    ]);
    expect(productsForMarket(snapshot, "ca").map((row) => row.productId)).toEqual([
      "99",
    ]);
    const view = snapshotView({
      snapshot,
      marketKey: "uk",
      catalog: [
        { productId: "11", title: "Coat", available: true },
        { productId: "12", title: "Hat", available: false },
      ],
    });
    expect(view.kind).toBe("ready");
    if (view.kind === "ready") {
      expect(view.rows.every((row) => row.marketKey === "uk")).toBe(true);
      expect(view.rows.find((row) => row.productId === "12")?.availability).toBe(
        NO_LONGER_AVAILABLE,
      );
    }
  });

  it("puts the market, snapshot time and availability label in the CSV", () => {
    const csv = savedProductsCsv({
      marketKey: "uk",
      producedAt: "2026-12-31T12:00:00.000Z",
      rows: [
        {
          productId: "12",
          marketKey: "uk",
          count: 1,
          title: "Hat",
          availability: NO_LONGER_AVAILABLE,
        },
      ],
    });
    expect(csv).toContain("market,counts_taken_at,product_id,product,count,availability");
    expect(csv).toContain("uk");
    expect(csv).toContain("2026-12-31T12:00:00.000Z");
    expect(csv).toContain(NO_LONGER_AVAILABLE);
    expect(csv).not.toContain("ca");
  });

  it("shows no counts when no snapshot exists, and keeps the last good snapshot", () => {
    expect(snapshotView({ snapshot: null, marketKey: "uk", catalog: [] })).toEqual({
      kind: "none",
    });
    expect(NO_SNAPSHOT_MESSAGE).not.toMatch(/\b0\b/);
    const lastGood = snapshotFromLists(
      [{ marketKey: "uk", items: [item("11")] }],
      "2026-12-30T00:00:00.000Z",
    );
    const view = snapshotView({
      snapshot: lastGood,
      marketKey: "uk",
      catalog: [{ productId: "11", title: "Coat", available: true }],
    });
    expect(view).toMatchObject({
      kind: "ready",
      producedAt: "2026-12-30T00:00:00.000Z",
    });
  });

  it("warns at a damaged setting and derives Klaviyo state from held data", () => {
    const settings = readFileSync(
      join(root, "app/routes/app.settings.tsx"),
      "utf8",
    );
    expect(settings).toContain("SettingWarning");
    expect(settings).toContain("data.damage.savedItemsLimit");
    expect(settings).toContain("data.damage.unavailableItems");
    expect(settings).toContain("market.damage.enabled");
    expect(
      klaviyoConfiguredState({
        apiKeyPresent: true,
        enabled: true,
      }),
    ).toBe("configured");
    expect(
      klaviyoConfiguredState({
        apiKeyPresent: true,
        enabled: false,
      }),
    ).toBe("not configured");
    const klaviyo = readFileSync(join(root, "app/routes/app.klaviyo.tsx"), "utf8");
    expect(klaviyo).not.toMatch(/KLAVIYO_API_KEY/);
    expect(klaviyo).not.toMatch(/test-connection|test connection/i);
    expect(klaviyo).toContain("apiKeyPresent ? \"present\" : \"missing\"");
    expect(klaviyo).toContain("resolveMarketSettings");
    expect(settings).toContain("heartFootprintWidth");
    expect(settings).toContain("data.damage.footprint");
    expect(settings).toContain('setting="Heart footprint"');
    expect(settings).not.toContain("setting={name}");
    expect(settings).not.toContain("data.damage.markers || data.damage.footprint");
  });

  it("points the CSV button and legacy redirect at the registered CSV route", () => {
    const csvRoute = registeredAdminPath("app.saved-products.csv.tsx");
    expect(csvRoute).toBe("/app/saved-products/csv");
    expect(SAVED_PRODUCTS_CSV_PATH).toBe(csvRoute);
    const savedProducts = readFileSync(
      join(root, "app/routes/app.saved-products.tsx"),
      "utf8",
    );
    const redirect = readFileSync(
      join(root, "app/routes/app.analytics.csv.tsx"),
      "utf8",
    );
    expect(savedProducts).toContain("SAVED_PRODUCTS_CSV_PATH");
    expect(savedProducts).not.toContain("/app/saved-products.csv");
    expect(redirect).toContain(csvRoute);
    expect(redirect).not.toContain("/app/saved-products.csv");
    expect(
      readdirSync(join(root, "app/routes")).includes("app.saved-products.csv.tsx"),
    ).toBe(true);
  });

  it("isolates a failed operations read to its own section", async () => {
    const page = await loadOperationsPage({} as AdminGraphqlClient, {
      requests: async () => {
        throw new Error("requests unreadable");
      },
      jobs: async () => [],
      outcomes: async () => [
        {
          id: "1",
          occurredAt: "2026-12-31T00:00:00.000Z",
          status: "complete",
          actor: "staff",
          error: null,
        },
      ],
      batches: async () => [],
      entries: async () => [],
    });
    expect(page.requests).toEqual({ status: "unreadable" });
    expect(page.pendingJobs).toEqual({ status: "ok", records: [] });
    expect(page.outcomes.status).toBe("ok");
    if (page.outcomes.status === "ok") {
      expect(page.outcomes.records).toHaveLength(1);
    }
    const operations = readFileSync(
      join(root, "app/routes/app.operations.tsx"),
      "utf8",
    );
    expect(operations).toContain("Data requests could not be read.");
    expect(operations).toContain("No data requests.");
    expect(operations).toContain("Pending deletions could not be read.");
    expect(operations).toContain("No pending erasure jobs.");
  });

  it("keeps Overview health visible when settings or markets cannot be read", () => {
    const snapshot = snapshotFromLists(
      [{ marketKey: "uk", items: [item("11")] }],
      "2026-12-30T00:00:00.000Z",
    );
    const presented = presentOverview({
      shop: "example.myshopify.com",
      marketParam: null,
      summary: {
        outbox: {
          pending: 0,
          sent: 0,
          dead: 0,
          skipped: 0,
          oldestPendingAgeMs: null,
        },
        unmatchedMarket: 0,
        unqueuedKlaviyoEvents: 0,
        damagedSettings: 1,
        failedExpiryRuns: 0,
        failedImportBatches: 0,
        pendingErasureJobs: [],
        unresolvedCreates: {
          count: 0,
          lastOccurredAt: null,
          minimum: true,
        },
        faults: ["settings damaged"],
        healthy: false,
      },
      healthError: null,
      settings: "unreadable",
      listedMarkets: [
        { marketId: "1", marketName: "United Kingdom", key: "uk" },
      ],
      snapshot,
      catalog: [],
    });
    expect(presented.summary?.faults).toEqual(["settings damaged"]);
    expect(presented.marketsUnreadable).toBe(true);
    expect(presented.view).toEqual({ kind: "unreadable" });
    expect(
      presented.checklist.find((step) => step.id === "market-keys")?.observation,
    ).toBe("Market keys could not be read.");
    const overview = readFileSync(join(root, "app/routes/app._index.tsx"), "utf8");
    expect(overview).toContain("readOverviewPart");
    expect(overview).toContain("HealthSummaryView");
  });

  it("uses the settings resolver for a damaged Klaviyo boolean", () => {
    const parsed = parseSettingsDocument(
      JSON.stringify({ klaviyoEnabled: "yes" }),
    );
    expect(parsed.klaviyoEnabled).toBeNull();
    expect(parsed.klaviyoEnabled !== false).toBe(true);
    expect(resolveMarketSettings(parsed, "").klaviyoEnabled).toBe(false);
    expect(
      klaviyoConfiguredState({
        apiKeyPresent: true,
        enabled: resolveMarketSettings(parsed, "").klaviyoEnabled,
      }),
    ).toBe("not configured");
  });

  it("treats publication discovery failure as unknown and confirmed empty as D-052", async () => {
    const logs: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line) => {
      logs.push(String(line));
    });

    const catalogAdmin = (mode: "empty" | "fail" | "published"): AdminGraphqlClient => ({
      async graphql(query) {
        if (query.includes("SavedProductCatalog")) {
          return json({
            nodes: [
              {
                id: "gid://shopify/Product/11",
                title: "Coat",
                status: "ACTIVE",
              },
            ],
          });
        }
        if (query.includes("ImportMarketsWithCatalogs")) {
          if (mode === "fail") throw new Error("publication discovery failed");
          return json({
            markets: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "gid://shopify/Market/1",
                  metafield: { value: "uk" },
                  catalogs: {
                    nodes:
                      mode === "empty"
                        ? []
                        : [
                            {
                              status: "ACTIVE",
                              publication: { id: "gid://shopify/Publication/9" },
                            },
                          ],
                  },
                },
              ],
            },
          });
        }
        if (query.includes("ImportProductPublished")) {
          return json({ product: { publishedOnPublication: false } });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    });

    try {
      const confirmedEmpty = await lookupSavedProducts(
        catalogAdmin("empty"),
        ["11"],
        "uk",
      );
      expect(confirmedEmpty).toEqual([
        { productId: "11", title: "Coat", available: true },
      ]);

      const unpublished = await lookupSavedProducts(
        catalogAdmin("published"),
        ["11"],
        "uk",
      );
      expect(unpublished[0]?.available).toBe(false);

      const failed = await lookupSavedProducts(catalogAdmin("fail"), ["11"], "uk");
      expect(failed).toEqual([
        { productId: "11", title: "Coat", available: true },
      ]);
      expect(
        logs.some((line) => line.includes("admin_market_publication_lookup_failed")),
      ).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps confirmed catalogue results when a later batch fails", async () => {
    const ids = Array.from({ length: 51 }, (_, index) => String(index + 1));
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
        if (query.includes("SavedProductCatalog")) {
          const requested = (options?.variables?.ids ?? []) as string[];
          if (requested.some((id) => id.endsWith("/51"))) {
            throw new Error("batch 2 failed");
          }
          return json({
            nodes: requested.map((id) => {
              const productId = id.slice(id.lastIndexOf("/") + 1);
              if (productId === "2") return null;
              return {
                id,
                title: productId === "1" ? "Archived coat" : `Product ${productId}`,
                status: productId === "1" ? "ARCHIVED" : "ACTIVE",
              };
            }),
          });
        }
        if (query.includes("ImportMarketsWithCatalogs")) {
          return json({
            markets: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "gid://shopify/Market/1",
                  metafield: { value: "uk" },
                  catalogs: { nodes: [] },
                },
              ],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    const rows = await lookupSavedProducts(admin, ids, "uk");
    expect(rows.find((row) => row.productId === "1")).toEqual({
      productId: "1",
      title: "Archived coat",
      available: false,
    });
    expect(rows.find((row) => row.productId === "2")).toEqual({
      productId: "2",
      title: null,
      available: false,
    });
    expect(rows.find((row) => row.productId === "3")).toEqual({
      productId: "3",
      title: "Product 3",
      available: true,
    });
    expect(rows.find((row) => row.productId === "51")).toEqual({
      productId: "51",
      title: null,
      available: true,
    });
  });

  it("keeps the last good snapshot after a failed shard or header write", async () => {
    const stored = new Map<string, string>();
    const original = snapshotFromLists(
      [{ marketKey: "uk", items: [item("11"), item("11"), item("12")] }],
      "2026-12-30T00:00:00.000Z",
    );
    await writeAnalyticsSnapshot(snapshotAdmin({ stored }), original);
    const replacement = snapshotFromLists(
      [{ marketKey: "uk", items: [item("99")] }],
      "2026-12-31T12:00:00.000Z",
    );

    await expect(
      writeAnalyticsSnapshot(
        snapshotAdmin({ stored, failShardWrite: true }),
        replacement,
      ),
    ).rejects.toThrow(/shard write failed/);
    const afterShard = await readAnalyticsSnapshot(snapshotAdmin({ stored }));
    expect(afterShard && afterShard !== "unreadable" && afterShard.producedAt).toBe(
      "2026-12-30T00:00:00.000Z",
    );
    expect(afterShard && afterShard !== "unreadable" && afterShard.counts).toEqual(
      original.counts,
    );

    await expect(
      writeAnalyticsSnapshot(
        snapshotAdmin({ stored, failHeaderWrite: true }),
        replacement,
      ),
    ).rejects.toThrow(/header write failed/);
    const afterHeader = await readAnalyticsSnapshot(snapshotAdmin({ stored }));
    expect(afterHeader && afterHeader !== "unreadable" && afterHeader.producedAt).toBe(
      "2026-12-30T00:00:00.000Z",
    );
    expect(afterHeader && afterHeader !== "unreadable" && afterHeader.counts).toEqual(
      original.counts,
    );
  });
});
