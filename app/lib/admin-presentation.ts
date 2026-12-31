import type { AnalyticsSnapshot, ProductMarketCount } from "./analytics-snapshot.server";
import type { MarketKeyRecord } from "./market-keys.server";
import {
  resolveMarketSettings,
  type ParsedSettings,
} from "./settings-document";

export const ADMIN_NAV = [
  { href: "/app", label: "Overview" },
  { href: "/app/saved-products", label: "Saved products" },
  { href: "/app/settings", label: "Settings" },
  { href: "/app/klaviyo", label: "Klaviyo" },
  { href: "/app/operations", label: "Operations" },
] as const;

export const PAGE_HEADINGS = {
  overview: "Overview",
  savedProducts: "Saved products",
  settings: "Settings",
  klaviyo: "Klaviyo",
  operations: "Operations",
  guide: "Theme integration guide",
} as const;

export const PRODUCT_TABLE_HEADINGS = [
  "Product",
  "Product ID",
  "Save count",
  "Availability",
] as const;

export const SAVED_PRODUCTS_CSV_PATH = "/app/saved-products/csv";
export const COUNTS_TAKEN_LABEL = "Counts taken at";
export const NO_LONGER_AVAILABLE = "no longer available";
export const NO_SNAPSHOT_MESSAGE =
  "No counts snapshot has been taken yet. No counts are shown.";

const FORBIDDEN_LABEL = new RegExp(
  `\\b(guest|trend|trends|cart|revenue|conversion|${["wish", "list"].join("")})\\b`,
  "i",
);

export type MarketOption = {
  key: string;
  name: string;
  enabled: boolean;
  label: string;
};

export type CatalogLookup = {
  productId: string;
  title: string | null;
  available: boolean;
};

export type SavedProductRow = {
  productId: string;
  marketKey: string;
  count: number;
  title: string;
  availability: string;
};

export type SnapshotView =
  | { kind: "none" }
  | { kind: "unreadable" }
  | {
      kind: "ready";
      producedAt: string;
      rows: SavedProductRow[];
    };

export type ChecklistStep = {
  id: string;
  title: string;
  href: string;
  linkLabel: string;
  observation: string | null;
};

export function marketIsEnabled(
  parsed: ParsedSettings,
  marketKey: string,
): boolean {
  if (parsed.damage.markets[marketKey]?.enabled) return false;
  const override = parsed.markets[marketKey];
  if (override?.enabled === false) return false;
  return true;
}

export function marketOptions(
  markets: MarketKeyRecord[],
  parsed: ParsedSettings,
): MarketOption[] {
  return markets
    .filter((market) => market.key)
    .map((market) => {
      const enabled = marketIsEnabled(parsed, market.key!);
      return {
        key: market.key!,
        name: market.marketName,
        enabled,
        label: enabled
          ? `${market.marketName} (${market.key})`
          : `${market.marketName} (${market.key}, off)`,
      };
    });
}

export function selectedMarketKey(
  requested: string | null,
  options: MarketOption[],
): string | null {
  if (requested && options.some((option) => option.key === requested)) {
    return requested;
  }
  return options.find((option) => option.enabled)?.key ?? options[0]?.key ?? null;
}

export function productsForMarket(
  snapshot: AnalyticsSnapshot,
  marketKey: string,
  limit?: number,
): ProductMarketCount[] {
  const rows = snapshot.counts
    .filter((row) => row.marketKey === marketKey)
    .slice()
    .sort((left, right) => {
      if (right.count !== left.count) return right.count - left.count;
      return left.productId.localeCompare(right.productId);
    });
  return limit == null ? rows : rows.slice(0, limit);
}

export function presentProductRows(
  rows: ProductMarketCount[],
  catalog: CatalogLookup[],
): SavedProductRow[] {
  const byId = new Map(catalog.map((entry) => [entry.productId, entry]));
  return rows.map((row) => {
    const lookup = byId.get(row.productId);
    const available = lookup?.available === true;
    return {
      productId: row.productId,
      marketKey: row.marketKey,
      count: row.count,
      title: lookup?.title || `Product ${row.productId}`,
      availability: available ? "" : NO_LONGER_AVAILABLE,
    };
  });
}

export function snapshotView(input: {
  snapshot: AnalyticsSnapshot | null | "unreadable";
  marketKey: string | null;
  catalog: CatalogLookup[];
  limit?: number;
}): SnapshotView {
  if (input.snapshot === "unreadable") return { kind: "unreadable" };
  if (!input.snapshot) return { kind: "none" };
  if (!input.marketKey) {
    return {
      kind: "ready",
      producedAt: input.snapshot.producedAt,
      rows: [],
    };
  }
  return {
    kind: "ready",
    producedAt: input.snapshot.producedAt,
    rows: presentProductRows(
      productsForMarket(input.snapshot, input.marketKey, input.limit),
      input.catalog,
    ),
  };
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function savedProductsCsv(input: {
  marketKey: string;
  producedAt: string;
  rows: SavedProductRow[];
}): string {
  const lines = [
    "market,counts_taken_at,product_id,product,count,availability",
  ];
  for (const row of input.rows) {
    lines.push(
      [
        csvCell(input.marketKey),
        csvCell(input.producedAt),
        csvCell(row.productId),
        csvCell(row.title),
        String(row.count),
        csvCell(row.availability),
      ].join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

export function klaviyoIntegrationEnabled(parsed: ParsedSettings): boolean {
  return resolveMarketSettings(parsed, "").klaviyoEnabled;
}

export function klaviyoConfiguredState(input: {
  apiKeyPresent: boolean;
  enabled: boolean;
  listIdPresent: boolean;
}): "configured" | "not configured" {
  return input.apiKeyPresent && input.enabled && input.listIdPresent
    ? "configured"
    : "not configured";
}

export function setupChecklist(input: {
  shop: string;
  marketsWithKeys: number;
  marketsListed: number;
}): ChecklistStep[] {
  const themeEditor = `https://${input.shop}/admin/themes/current/editor`;
  const keysConfirmed =
    input.marketsListed > 0 && input.marketsWithKeys === input.marketsListed;
  return [
    {
      id: "market-keys",
      title: "Give each market a saved-items key",
      href: "/app",
      linkLabel: "Sync markets on Overview",
      observation: keysConfirmed
        ? `${input.marketsWithKeys} of ${input.marketsListed} markets have a saved-items key.`
        : input.marketsListed > 0
          ? `${input.marketsWithKeys} of ${input.marketsListed} markets have a saved-items key.`
          : null,
    },
    {
      id: "embed",
      title: "Switch on the Saved items embed",
      href: themeEditor,
      linkLabel: "Open the theme editor",
      observation: null,
    },
    {
      id: "save-item",
      title: "Add the Save item block to the product template",
      href: themeEditor,
      linkLabel: "Open the theme editor",
      observation: null,
    },
    {
      id: "saved-page",
      title: "Add the Saved items page block to a storefront page",
      href: "/app/guide",
      linkLabel: "Open the theme integration guide",
      observation: null,
    },
    {
      id: "cart",
      title: "Add the Saved items cart block to the cart template",
      href: themeEditor,
      linkLabel: "Open the theme editor",
      observation: null,
    },
    {
      id: "markers",
      title: "Match tile markers to the theme, or set them in Settings",
      href: "/app/guide",
      linkLabel: "Open the theme integration guide",
      observation: null,
    },
  ];
}

export function labelImpliesMissingData(label: string): boolean {
  return FORBIDDEN_LABEL.test(label);
}

export function adminCopyContainsBannedName(source: string): boolean {
  return new RegExp(["wish", "list"].join(""), "i").test(source);
}
