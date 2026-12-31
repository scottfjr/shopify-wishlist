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
import {
  PAGE_HEADINGS,
  marketOptions,
  productsForMarket,
  selectedMarketKey,
  setupChecklist,
  snapshotView,
} from "../lib/admin-presentation";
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

  const stored = await readStoredSettings(admin);
  const listedMarkets = await listMarketKeys(admin);
  const markets = marketOptions(listedMarkets, stored.parsed);
  const marketKey = selectedMarketKey(url.searchParams.get("market"), markets);
  const snapshot = await readAnalyticsSnapshot(admin);
  const topIds =
    snapshot && snapshot !== "unreadable" && marketKey
      ? productsForMarket(snapshot, marketKey, 20).map((row) => row.productId)
      : [];
  const catalog =
    marketKey && topIds.length
      ? await lookupSavedProducts(admin, topIds, marketKey)
      : [];

  return {
    summary,
    healthError,
    markets,
    marketKey,
    view: snapshotView({
      snapshot,
      marketKey,
      catalog,
      limit: 20,
    }),
    checklist: setupChecklist({
      shop: session.shop,
      marketsWithKeys: markets.length,
      marketsListed: listedMarkets.length,
    }),
  };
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
        <MarketSelector markets={data.markets} selected={data.marketKey} />
      </s-section>

      {fetcher.data?.ok === false && (
        <s-banner tone="critical">{fetcher.data.error}</s-banner>
      )}

      <ProductTable
        heading="Top saved products"
        view={data.view}
        emptyMarket={data.view.kind === "ready" && data.view.rows.length === 0}
      />
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
