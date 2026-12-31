import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { snapshotFromLists } from "../app/lib/analytics-snapshot.server";
import {
  ADMIN_NAV,
  COUNTS_TAKEN_LABEL,
  NO_LONGER_AVAILABLE,
  NO_SNAPSHOT_MESSAGE,
  PAGE_HEADINGS,
  PRODUCT_TABLE_HEADINGS,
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
import { parseSettingsDocument } from "../app/lib/settings-document";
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
        listIdPresent: true,
      }),
    ).toBe("configured");
    expect(
      klaviyoConfiguredState({
        apiKeyPresent: true,
        enabled: true,
        listIdPresent: false,
      }),
    ).toBe("not configured");
    const klaviyo = readFileSync(join(root, "app/routes/app.klaviyo.tsx"), "utf8");
    expect(klaviyo).not.toMatch(/KLAVIYO_API_KEY/);
    expect(klaviyo).not.toMatch(/test-connection|test connection/i);
    expect(klaviyo).toContain("apiKeyPresent ? \"present\" : \"missing\"");
  });
});
