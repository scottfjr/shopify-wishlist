import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useState } from "react";
import { useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { downloadAuthenticatedCsv } from "../lib/download-csv";
import { readStoredSettings } from "../lib/settings.server";
import { listMarketKeys } from "../lib/market-keys.server";
import { readAnalyticsSnapshot } from "../lib/analytics-snapshot.server";
import { lookupSavedProducts } from "../lib/admin-catalog.server";
import {
  PAGE_HEADINGS,
  SAVED_PRODUCTS_CSV_PATH,
  marketOptions,
  productsForMarket,
  selectedMarketKey,
  snapshotView,
} from "../lib/admin-presentation";
import { MarketSelector } from "../components/admin/MarketSelector";
import { ProductTable } from "../components/admin/ProductTable";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  try {
    const stored = await readStoredSettings(admin);
    const markets = marketOptions(await listMarketKeys(admin), stored.parsed);
    const marketKey = selectedMarketKey(url.searchParams.get("market"), markets);
    const snapshot = await readAnalyticsSnapshot(admin);
    const ids =
      snapshot && snapshot !== "unreadable" && marketKey
        ? productsForMarket(snapshot, marketKey).map((row) => row.productId)
        : [];
    const catalog =
      marketKey && ids.length
        ? await lookupSavedProducts(admin, ids, marketKey)
        : [];
    return {
      markets,
      marketKey,
      view: snapshotView({ snapshot, marketKey, catalog }),
      error: null,
    };
  } catch (error) {
    logError("admin_saved_products_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      markets: [],
      marketKey: null,
      view: { kind: "unreadable" as const },
      error: "The saved products counts could not be read. The failure was logged.",
    };
  }
};

export default function SavedProductsPage() {
  const { markets, marketKey, view, error } = useLoaderData<typeof loader>();
  const shopify = useAppBridge();
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const csvHref = marketKey
    ? `${SAVED_PRODUCTS_CSV_PATH}?market=${encodeURIComponent(marketKey)}`
    : SAVED_PRODUCTS_CSV_PATH;

  async function downloadCsv() {
    setDownloadError(null);
    try {
      const token = await shopify.idToken();
      await downloadAuthenticatedCsv({ href: csvHref, token });
    } catch (downloadFailure) {
      setDownloadError(
        downloadFailure instanceof Error
          ? downloadFailure.message
          : "The CSV download failed.",
      );
    }
  }

  const visibleError = downloadError ?? error;

  return (
    <s-page heading={PAGE_HEADINGS.savedProducts}>
      {view.kind === "ready" && (
        <s-button
          slot="primary-action"
          variant="primary"
          onClick={() => {
            void downloadCsv();
          }}
        >
          Download CSV
        </s-button>
      )}
      {visibleError && <s-banner tone="critical">{visibleError}</s-banner>}
      <s-section heading="Market">
        <MarketSelector markets={markets} selected={marketKey} />
      </s-section>
      <ProductTable
        heading="Saved products"
        view={view}
        emptyMarket={view.kind === "ready" && view.rows.length === 0}
      />
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
