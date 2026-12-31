import { useEffect } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { ensureDefaultSettings, readStoredSettings } from "../lib/settings.server";
import { listMarketKeys, syncMarketKeys } from "../lib/market-keys.server";
import { computeHealthSummary } from "../lib/health.server";
import { readAnalyticsSnapshot } from "../lib/analytics-snapshot.server";
import { lookupSavedProducts } from "../lib/admin-catalog.server";
import { PAGE_HEADINGS, productsForMarket } from "../lib/admin-presentation";
import {
  presentOverview,
  readOverviewPart,
} from "../lib/admin-overview.server";
import { HealthSummaryView } from "../components/admin/HealthSummary";
import { MarketSelector } from "../components/admin/MarketSelector";
import { ProductTable } from "../components/admin/ProductTable";
import { SetupChecklist } from "../components/admin/SetupChecklist";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  try {
    await ensureDefaultSettings(admin);
  } catch (error) {
    logError("admin_home_settings_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  let healthError: string | null = null;
  let summary = null;
  try {
    summary = await computeHealthSummary(admin);
  } catch (error) {
    logError("admin_health_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    healthError = "The health summary could not be read. The failure was logged.";
  }

  const stored = await readOverviewPart("settings", () =>
    readStoredSettings(admin),
  );
  const listedMarkets = await readOverviewPart("markets", () =>
    listMarketKeys(admin),
  );
  const snapshot = await readOverviewPart("snapshot", async () => {
    const value = await readAnalyticsSnapshot(admin);
    if (value === "unreadable") throw new Error("snapshot unreadable");
    return value;
  });

  const marketsReady =
    stored !== "unreadable" && listedMarkets !== "unreadable";
  const presented = presentOverview({
    shop: session.shop,
    marketParam: url.searchParams.get("market"),
    summary,
    healthError,
    settings: stored,
    listedMarkets,
    snapshot,
    catalog: [],
  });

  const topIds =
    marketsReady &&
    snapshot !== "unreadable" &&
    snapshot &&
    presented.marketKey
      ? productsForMarket(snapshot, presented.marketKey, 20).map(
          (row) => row.productId,
        )
      : [];
  let catalog: Awaited<ReturnType<typeof lookupSavedProducts>> = [];
  if (presented.marketKey && topIds.length) {
    try {
      catalog = await lookupSavedProducts(admin, topIds, presented.marketKey);
    } catch (error) {
      logError("admin_overview_catalog_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      catalog = topIds.map((productId) => ({
        productId,
        title: null,
        available: true,
      }));
    }
  }

  return presentOverview({
    shop: session.shop,
    marketParam: url.searchParams.get("market"),
    summary,
    healthError,
    settings: stored,
    listedMarkets,
    snapshot,
    catalog,
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    const result = await syncMarketKeys(admin);
    return { ok: true as const, result };
  } catch (error) {
    logError("admin_sync_markets_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Sync markets failed",
    };
  }
};

export default function Index() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const isSyncing =
    ["loading", "submitting"].includes(fetcher.state) &&
    fetcher.formMethod === "POST";

  useEffect(() => {
    if (fetcher.data?.ok) {
      shopify.toast.show("Markets synced");
    }
  }, [fetcher.data, shopify]);

  return (
    <s-page heading={PAGE_HEADINGS.overview}>
      <s-button
        slot="primary-action"
        variant="primary"
        onClick={() => fetcher.submit({}, { method: "POST" })}
        {...(isSyncing ? { loading: true } : {})}
      >
        Sync markets
      </s-button>

      <HealthSummaryView summary={data.summary} error={data.healthError} />
      <SetupChecklist steps={data.checklist} />

      <s-section heading="Market">
        <MarketSelector
          markets={data.markets}
          selected={data.marketKey}
          unreadable={data.marketsUnreadable}
        />
      </s-section>

      {fetcher.data?.ok === false && (
        <s-banner tone="critical">{fetcher.data.error}</s-banner>
      )}

      <ProductTable
        heading="Top saved products"
        view={data.view}
        emptyMarket={data.view.kind === "ready" && data.view.rows.length === 0}
        unreadableMessage={
          data.marketsUnreadable
            ? "Saved-product counts could not be shown because markets or settings could not be read."
            : undefined
        }
      />
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
