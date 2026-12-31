import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { readStoredSettings } from "../lib/settings.server";
import { listMarketKeys } from "../lib/market-keys.server";
import { readAnalyticsSnapshot } from "../lib/analytics-snapshot.server";
import { lookupSavedProducts } from "../lib/admin-catalog.server";
import {
  marketOptions,
  productsForMarket,
  savedProductsCsv,
  selectedMarketKey,
  snapshotView,
} from "../lib/admin-presentation";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const snapshot = await readAnalyticsSnapshot(admin);
  if (!snapshot || snapshot === "unreadable") {
    return new Response("snapshot unavailable", { status: 404 });
  }
  const stored = await readStoredSettings(admin);
  const markets = marketOptions(await listMarketKeys(admin), stored.parsed);
  const marketKey = selectedMarketKey(url.searchParams.get("market"), markets);
  if (!marketKey) {
    return new Response("snapshot unavailable", { status: 404 });
  }
  const ids = productsForMarket(snapshot, marketKey).map((row) => row.productId);
  const catalog = ids.length
    ? await lookupSavedProducts(admin, ids, marketKey)
    : [];
  const view = snapshotView({ snapshot, marketKey, catalog });
  if (view.kind !== "ready") {
    return new Response("snapshot unavailable", { status: 404 });
  }
  return new Response(
    savedProductsCsv({
      marketKey,
      producedAt: view.producedAt,
      rows: view.rows,
    }),
    {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition":
          "attachment; filename=saved-items-counts.csv",
      },
    },
  );
};
