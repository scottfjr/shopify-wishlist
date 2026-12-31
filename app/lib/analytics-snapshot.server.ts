import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";
import type { SavedItem } from "./saved-items.server";

export const ANALYTICS_SNAPSHOT_KEY = "analytics_snapshot";

export type ProductMarketCount = {
  productId: string;
  marketKey: string;
  count: number;
};

export type AnalyticsSnapshot = {
  producedAt: string;
  counts: ProductMarketCount[];
  marketTotals: Record<string, number>;
};

const READ = `#graphql
  query AnalyticsSnapshot {
    shop {
      id
      metafield(namespace: "$app", key: "analytics_snapshot") {
        value
        compareDigest
      }
    }
  }
`;

const WRITE = `#graphql
  mutation SetAnalyticsSnapshot($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { message }
    }
  }
`;

export function snapshotFromLists(
  lists: Array<{ marketKey: string; items: SavedItem[] }>,
  producedAt = new Date().toISOString(),
): AnalyticsSnapshot {
  const counts = new Map<string, ProductMarketCount>();
  const marketTotals: Record<string, number> = {};
  for (const list of lists) {
    marketTotals[list.marketKey] =
      (marketTotals[list.marketKey] ?? 0) + list.items.length;
    for (const item of list.items) {
      const key = `${item.p}:${list.marketKey}`;
      const current = counts.get(key);
      if (current) current.count += 1;
      else {
        counts.set(key, {
          productId: String(item.p),
          marketKey: list.marketKey,
          count: 1,
        });
      }
    }
  }
  return {
    producedAt,
    counts: [...counts.values()].sort((left, right) => {
      if (left.marketKey !== right.marketKey) {
        return left.marketKey.localeCompare(right.marketKey);
      }
      if (right.count !== left.count) return right.count - left.count;
      return left.productId.localeCompare(right.productId);
    }),
    marketTotals,
  };
}

export async function writeAnalyticsSnapshot(
  admin: AdminGraphqlClient,
  snapshot: AnalyticsSnapshot,
): Promise<void> {
  const current = await adminJson<{
    shop: { id: string; metafield: { compareDigest: string } | null };
  }>(admin, READ);
  const written = await adminJson<{
    metafieldsSet: { userErrors: Array<{ message: string }> };
  }>(admin, WRITE, {
    metafields: [
      {
        ownerId: current.shop.id,
        namespace: "$app",
        key: ANALYTICS_SNAPSHOT_KEY,
        type: "json",
        value: JSON.stringify(snapshot),
        compareDigest: current.shop.metafield?.compareDigest ?? null,
      },
    ],
  });
  if (written.metafieldsSet.userErrors.length) {
    throw new Error(
      written.metafieldsSet.userErrors.map((error) => error.message).join("; "),
    );
  }
}

export async function readAnalyticsSnapshot(
  admin: AdminGraphqlClient,
): Promise<AnalyticsSnapshot | null | "unreadable"> {
  try {
    const data = await adminJson<{
      shop: { metafield: { value: string } | null };
    }>(admin, READ);
    if (!data.shop.metafield?.value) return null;
    const parsed = JSON.parse(data.shop.metafield.value) as AnalyticsSnapshot;
    if (!parsed || !Array.isArray(parsed.counts) || !parsed.marketTotals) {
      return "unreadable";
    }
    return parsed;
  } catch (error) {
    logError("analytics_snapshot_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return "unreadable";
  }
}

export function snapshotCsv(snapshot: AnalyticsSnapshot): string {
  const lines = ["product,market,count"];
  for (const row of snapshot.counts) {
    lines.push(`${row.productId},${row.marketKey},${row.count}`);
  }
  return `${lines.join("\n")}\n`;
}

export function topProductsByMarket(
  snapshot: AnalyticsSnapshot,
  limit = 20,
): Record<string, ProductMarketCount[]> {
  const grouped: Record<string, ProductMarketCount[]> = {};
  for (const row of snapshot.counts) {
    grouped[row.marketKey] ??= [];
    grouped[row.marketKey]!.push(row);
  }
  for (const market of Object.keys(grouped)) {
    grouped[market] = grouped[market]!
      .slice()
      .sort((left, right) => right.count - left.count)
      .slice(0, limit);
  }
  return grouped;
}
