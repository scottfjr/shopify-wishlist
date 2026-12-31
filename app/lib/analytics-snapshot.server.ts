import { randomUUID } from "node:crypto";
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
  generation?: string;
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

const LIST_KEYS = `#graphql
  query AnalyticsSnapshotKeys($cursor: String) {
    shop {
      metafields(first: 50, after: $cursor, namespace: "$app") {
        pageInfo { hasNextPage endCursor }
        nodes { key }
      }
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

function shardKey(index: number, generation?: string): string {
  return generation
    ? `${ANALYTICS_SNAPSHOT_KEY}_${generation}_${index}`
    : `${ANALYTICS_SNAPSHOT_KEY}_${index}`;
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

function parseHeader(value: string | null | undefined): SnapshotHeader | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as SnapshotHeader;
    if (!parsed || !parsed.marketTotals || typeof parsed.producedAt !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeMetafields(
  admin: AdminGraphqlClient,
  metafields: Array<Record<string, unknown>>,
): Promise<void> {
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
}

async function deleteShardKeys(
  admin: AdminGraphqlClient,
  ownerId: string,
  keys: string[],
): Promise<void> {
  if (!keys.length) return;
  const deleted = await adminJson<{
    metafieldsDelete: { userErrors: Array<{ message: string }> };
  }>(admin, DELETE, {
    metafields: keys.map((key) => ({
      ownerId,
      namespace: "$app",
      key,
    })),
  });
  if (deleted.metafieldsDelete.userErrors.length) {
    throw new Error(
      deleted.metafieldsDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
}

function generationPrefix(generation: string | undefined): string | null {
  return generation ? `${ANALYTICS_SNAPSHOT_KEY}_${generation}_` : null;
}

function isLegacyShardKey(key: string): boolean {
  return /^analytics_snapshot_\d+$/.test(key);
}

function keepShardKey(
  key: string,
  currentGeneration: string,
  previous: SnapshotHeader | null,
): boolean {
  if (key === ANALYTICS_SNAPSHOT_KEY) return true;
  const currentPrefix = generationPrefix(currentGeneration);
  if (currentPrefix && key.startsWith(currentPrefix)) return true;
  const previousPrefix = generationPrefix(previous?.generation);
  if (previousPrefix && key.startsWith(previousPrefix)) return true;
  if (previous && !previous.generation && isLegacyShardKey(key)) return true;
  return false;
}

async function listSnapshotKeys(admin: AdminGraphqlClient): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const data: {
      shop: {
        metafields: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ key: string }>;
        };
      };
    } = await adminJson(admin, LIST_KEYS, { cursor });
    for (const node of data.shop.metafields.nodes) keys.push(node.key);
    if (!data.shop.metafields.pageInfo.hasNextPage) break;
    cursor = data.shop.metafields.pageInfo.endCursor;
  }
  return keys;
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
  const previous = parseHeader(current.shop.metafield?.value);
  const shards = shardSnapshotCounts(snapshot.counts);
  const generation = randomUUID().replace(/-/g, "").slice(0, 16);
  // Write every shard under this generation first. Readers keep the previous
  // header until the new generation is complete.
  await writeMetafields(
    admin,
    shards.map((shard, index) => ({
      ownerId: current.shop.id,
      namespace: "$app",
      key: shardKey(index + 1, generation),
      type: "json",
      value: JSON.stringify(shard),
    })),
  );
  const header: SnapshotHeader = {
    producedAt: snapshot.producedAt,
    marketTotals: snapshot.marketTotals,
    shardCount: shards.length,
    generation,
  };
  await writeMetafields(admin, [
    {
      ownerId: current.shop.id,
      namespace: "$app",
      key: ANALYTICS_SNAPSHOT_KEY,
      type: "json",
      value: JSON.stringify(header),
      compareDigest: current.shop.metafield?.compareDigest ?? null,
    },
  ]);
  // Keep the generation a reader may still be finishing. Remove only
  // shards older than that previous published generation.
  const stale = (await listSnapshotKeys(admin)).filter(
    (key) =>
      key.startsWith(`${ANALYTICS_SNAPSHOT_KEY}_`) &&
      !keepShardKey(key, generation, previous),
  );
  await deleteShardKeys(admin, current.shop.id, stale);
}

export async function readAnalyticsSnapshot(
  admin: AdminGraphqlClient,
): Promise<AnalyticsSnapshot | null | "unreadable"> {
  try {
    const data = await adminJson<{
      shop: { metafield: { value: string } | null };
    }>(admin, READ_HEADER);
    if (!data.shop.metafield?.value) return null;
    const parsed = parseHeader(data.shop.metafield.value);
    if (!parsed) return "unreadable";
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
      }>(admin, READ_SHARD, { key: shardKey(index, parsed.generation) });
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
