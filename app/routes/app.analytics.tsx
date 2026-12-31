import type {
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import {
  readAnalyticsSnapshot,
  topProductsByMarket,
} from "../lib/analytics-snapshot.server";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    const snapshot = await readAnalyticsSnapshot(admin);
    if (snapshot === "unreadable") {
      return { snapshot: null, top: {}, error: "The snapshot could not be read." };
    }
    return {
      snapshot,
      top: snapshot ? topProductsByMarket(snapshot, 20) : {},
      error: null,
    };
  } catch (error) {
    logError("admin_analytics_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      snapshot: null,
      top: {},
      error: "The analytics snapshot could not be read. The failure was logged.",
    };
  }
};

export default function AnalyticsPage() {
  const { snapshot, top, error } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Analytics">
      <s-paragraph>
        Counts come from the last successful expiry run. The snapshot stores
        every product. This page shows the top 20 products per market. The CSV
        export carries every product. No personal data is included.
      </s-paragraph>
      {error && <s-banner tone="critical">{error}</s-banner>}
      {!snapshot && !error && (
        <s-paragraph>No snapshot yet. Run expiry to produce one.</s-paragraph>
      )}
      {snapshot && (
        <>
          <s-paragraph>
            Produced at {snapshot.producedAt}.{" "}
            <a href="/app/analytics/csv">Download CSV</a>
          </s-paragraph>
          {Object.entries(snapshot.marketTotals).map(([market, total]) => (
            <s-section key={market} heading={`Market ${market}`}>
              <s-paragraph>Saved items: {total}</s-paragraph>
              {(top[market] ?? []).map((row) => (
                <s-paragraph key={`${row.marketKey}:${row.productId}`}>
                  Product {row.productId}: {row.count}
                </s-paragraph>
              ))}
            </s-section>
          ))}
        </>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
