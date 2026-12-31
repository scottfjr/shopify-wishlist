import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";
import type { SavedItem } from "./saved-items.server";

export const ANALYTICS_SNAPSHOT_KEY = "analytics_snapshot";
export const ANALYTICS_SNAPSHOT_JSON_LIMIT = 128 * 1024;
const SHARD_TARGET_BYTES = 90_000;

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

type SnapshotHeader = {
  producedAt: string;
  marketTotals: Record<string, number>;
  shardCount: number;
  counts?: ProductMarketCount[];
};

const READ_HEADER = `#graphql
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

const READ_SHARD = `#graphql
  query AnalyticsSnapshotShard($key: String!) {
    shop {
      metafield(namespace: "$app", key: $key) {
        value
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

const DELETE = `#graphql
  mutation DeleteAnalyticsSnapshotShards($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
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

function shardKey(index: number): string {
  return `${ANALYTICS_SNAPSHOT_KEY}_${index}`;
}

function byteSize(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function shardSnapshotCounts(
  counts: ProductMarketCount[],
): ProductMarketCount[][] {
  const shards: ProductMarketCount[][] = [];
  let current: ProductMarketCount[] = [];
  for (const row of counts) {
    const next = [...current, row];
    if (current.length > 0 && byteSize(JSON.stringify(next)) > SHARD_TARGET_BYTES) {
      shards.push(current);
      current = [row];
    } else {
      current = next;
    }
  }
  if (current.length > 0 || shards.length === 0) shards.push(current);
  for (const shard of shards) {
    if (byteSize(JSON.stringify(shard)) > ANALYTICS_SNAPSHOT_JSON_LIMIT) {
      throw new Error("analytics snapshot shard exceeds the JSON metafield limit");
    }
  }
  return shards;
}

export async function writeAnalyticsSnapshot(
  admin: AdminGraphqlClient,
  snapshot: AnalyticsSnapshot,
): Promise<void> {
  const current = await adminJson<{
    shop: {
      id: string;
      metafield: { value: string; compareDigest: string } | null;
    };
  }>(admin, READ_HEADER);
  let previousShards = 0;
  if (current.shop.metafield?.value) {
    try {
      const parsed = JSON.parse(current.shop.metafield.value) as SnapshotHeader;
      if (typeof parsed.shardCount === "number" && parsed.shardCount > 0) {
        previousShards = parsed.shardCount;
      }
    } catch {
      previousShards = 0;
    }
  }
  const shards = shardSnapshotCounts(snapshot.counts);
  const header: SnapshotHeader = {
    producedAt: snapshot.producedAt,
    marketTotals: snapshot.marketTotals,
    shardCount: shards.length,
  };
  const metafields = [
    {
      ownerId: current.shop.id,
      namespace: "$app",
      key: ANALYTICS_SNAPSHOT_KEY,
      type: "json",
      value: JSON.stringify(header),
      compareDigest: current.shop.metafield?.compareDigest ?? null,
    },
    ...shards.map((shard, index) => ({
      ownerId: current.shop.id,
      namespace: "$app",
      key: shardKey(index + 1),
      type: "json",
      value: JSON.stringify(shard),
    })),
  ];
  for (let offset = 0; offset < metafields.length; offset += 25) {
    const written = await adminJson<{
      metafieldsSet: { userErrors: Array<{ message: string }> };
    }>(admin, WRITE, { metafields: metafields.slice(offset, offset + 25) });
    if (written.metafieldsSet.userErrors.length) {
      throw new Error(
        written.metafieldsSet.userErrors.map((error) => error.message).join("; "),
      );
    }
  }
  if (previousShards > shards.length) {
    const stale = [];
    for (let index = shards.length + 1; index <= previousShards; index += 1) {
      stale.push({
        ownerId: current.shop.id,
        namespace: "$app",
        key: shardKey(index),
      });
    }
    const deleted = await adminJson<{
      metafieldsDelete: { userErrors: Array<{ message: string }> };
    }>(admin, DELETE, { metafields: stale });
    if (deleted.metafieldsDelete.userErrors.length) {
      throw new Error(
        deleted.metafieldsDelete.userErrors.map((error) => error.message).join("; "),
      );
    }
  }
}

export async function readAnalyticsSnapshot(
  admin: AdminGraphqlClient,
): Promise<AnalyticsSnapshot | null | "unreadable"> {
  try {
    const data = await adminJson<{
      shop: { metafield: { value: string } | null };
    }>(admin, READ_HEADER);
    if (!data.shop.metafield?.value) return null;
    const parsed = JSON.parse(data.shop.metafield.value) as SnapshotHeader;
    if (!parsed || !parsed.marketTotals || typeof parsed.producedAt !== "string") {
      return "unreadable";
    }
    if (Array.isArray(parsed.counts) && parsed.shardCount == null) {
      return {
        producedAt: parsed.producedAt,
        counts: parsed.counts,
        marketTotals: parsed.marketTotals,
      };
    }
    if (typeof parsed.shardCount !== "number" || parsed.shardCount < 1) {
      return "unreadable";
    }
    const counts: ProductMarketCount[] = [];
    for (let index = 1; index <= parsed.shardCount; index += 1) {
      const shard = await adminJson<{
        shop: { metafield: { value: string } | null };
      }>(admin, READ_SHARD, { key: shardKey(index) });
      if (!shard.shop.metafield?.value) return "unreadable";
      const rows = JSON.parse(shard.shop.metafield.value) as unknown;
      if (!Array.isArray(rows)) return "unreadable";
      for (const row of rows) {
        if (
          !row ||
          typeof row !== "object" ||
          typeof (row as ProductMarketCount).productId !== "string" ||
          typeof (row as ProductMarketCount).marketKey !== "string" ||
          typeof (row as ProductMarketCount).count !== "number"
        ) {
          return "unreadable";
        }
        counts.push(row as ProductMarketCount);
      }
    }
    return {
      producedAt: parsed.producedAt,
      counts,
      marketTotals: parsed.marketTotals,
    };
  } catch (error) {
    logError("analytics_snapshot_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return "unreadable";
  }
}

export function snapshotCsv(snapshot: AnalyticsSnapshot): string {
  const lines = ["produced_at,product,market,count"];
  for (const row of snapshot.counts) {
    lines.push(
      `${snapshot.producedAt},${row.productId},${row.marketKey},${row.count}`,
    );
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
