import type { AnalyticsSnapshot } from "./analytics-snapshot.server";
import type { HealthSummary } from "./health.server";
import { logError } from "./log.server";
import type { MarketKeyRecord } from "./market-keys.server";
import type { ParsedSettings } from "./settings-document";
import {
  marketOptions,
  selectedMarketKey,
  setupChecklist,
  snapshotView,
  type CatalogLookup,
  type ChecklistStep,
  type MarketOption,
  type SnapshotView,
} from "./admin-presentation";

export type OverviewRead<T> = T | "unreadable";

export type OverviewPresentation = {
  summary: HealthSummary | null;
  healthError: string | null;
  markets: MarketOption[];
  marketKey: string | null;
  marketsUnreadable: boolean;
  view: SnapshotView;
  checklist: ChecklistStep[];
};

export async function readOverviewPart<T>(
  name: string,
  read: () => Promise<T>,
): Promise<OverviewRead<T>> {
  try {
    return await read();
  } catch (error) {
    logError("admin_overview_part_failed", {
      part: name,
      error: error instanceof Error ? error.message : String(error),
    });
    return "unreadable";
  }
}

export function presentOverview(input: {
  shop: string;
  marketParam: string | null;
  summary: HealthSummary | null;
  healthError: string | null;
  settings: OverviewRead<{ parsed: ParsedSettings }>;
  listedMarkets: OverviewRead<MarketKeyRecord[]>;
  snapshot: OverviewRead<AnalyticsSnapshot | null>;
  catalog: CatalogLookup[];
}): OverviewPresentation {
  const marketsUnreadable =
    input.settings === "unreadable" || input.listedMarkets === "unreadable";
  const markets =
    input.settings === "unreadable" || input.listedMarkets === "unreadable"
      ? []
      : marketOptions(input.listedMarkets, input.settings.parsed);
  const marketKey = marketsUnreadable
    ? null
    : selectedMarketKey(input.marketParam, markets);
  const listedCount =
    input.listedMarkets === "unreadable" ? 0 : input.listedMarkets.length;
  const checklist = setupChecklist({
    shop: input.shop,
    marketsWithKeys: marketsUnreadable ? 0 : markets.length,
    marketsListed: marketsUnreadable ? 0 : listedCount,
  }).map((step) =>
    step.id === "market-keys" && marketsUnreadable
      ? { ...step, observation: "Market keys could not be read." }
      : step,
  );
  const view = marketsUnreadable
    ? ({ kind: "unreadable" } as const)
    : snapshotView({
        snapshot: input.snapshot === "unreadable" ? "unreadable" : input.snapshot,
        marketKey,
        catalog: input.catalog,
        limit: 20,
      });
  return {
    summary: input.summary,
    healthError: input.healthError,
    markets,
    marketKey,
    marketsUnreadable,
    view,
    checklist,
  };
}
