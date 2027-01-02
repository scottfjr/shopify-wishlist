import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";
import { MAX_WRITE_ATTEMPTS } from "./saved-items.server";

const KEY = "unmatched_market_count";
const UNQUEUED_KEY = "unqueued_klaviyo_count";
const UNRESOLVED_KEY = "unresolved_create_times";
const DAY_MS = 24 * 60 * 60 * 1000;

const READ = `#graphql
  query UnmatchedMarketCount {
    shop {
      id
      metafield(namespace: "$app", key: "unmatched_market_count") {
        value
        compareDigest
      }
    }
  }
`;

const WRITE = `#graphql
  mutation SetUnmatchedMarketCount($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { message code }
    }
  }
`;

const READ_UNQUEUED = `#graphql
  query UnqueuedKlaviyoCount {
    shop {
      id
      metafield(namespace: "$app", key: "unqueued_klaviyo_count") {
        value
        compareDigest
      }
    }
  }
`;

const WRITE_UNQUEUED = `#graphql
  mutation SetUnqueuedKlaviyoCount($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { message code }
    }
  }
`;

function parseCount(value: string | null | undefined): number | null | "missing" {
  if (value == null || value === "") return "missing";
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

export async function readUnmatchedMarketCount(
  admin: AdminGraphqlClient,
): Promise<number | null> {
  try {
    const data = await adminJson<{
      shop: { metafield: { value: string } | null };
    }>(admin, READ);
    const parsed = parseCount(data.shop.metafield?.value);
    if (parsed === "missing") return 0;
    if (parsed == null) {
      logError("unmatched_market_count_damaged", {
        value: data.shop.metafield?.value ?? null,
      });
    }
    return parsed;
  } catch (error) {
    logError("unmatched_market_count_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function recordUnmatchedMarket(
  admin: AdminGraphqlClient,
): Promise<void> {
  try {
    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
      const data = await adminJson<{
        shop: {
          id: string;
          metafield: { value: string; compareDigest: string } | null;
        };
      }>(admin, READ);
      const parsed = parseCount(data.shop.metafield?.value);
      if (parsed == null) {
        logError("unmatched_market_count_damaged", {
          value: data.shop.metafield?.value ?? null,
        });
        return;
      }
      const current = parsed === "missing" ? 0 : parsed;
      const written = await adminJson<{
        metafieldsSet: {
          userErrors: Array<{ code?: string | null; message: string }>;
        };
      }>(admin, WRITE, {
        metafields: [
          {
            ownerId: data.shop.id,
            namespace: "$app",
            key: KEY,
            type: "number_integer",
            value: String(current + 1),
            compareDigest: data.shop.metafield?.compareDigest ?? null,
          },
        ],
      });
      if (!written.metafieldsSet.userErrors.length) return;
      if (
        written.metafieldsSet.userErrors.some(
          (error) => error.code === "STALE_OBJECT",
        )
      ) {
        continue;
      }
      logError("unmatched_market_count_write_failed", {
        error: written.metafieldsSet.userErrors
          .map((error) => error.message)
          .join("; "),
      });
      return;
    }
    logError("unmatched_market_count_write_failed", {
      error: "compare-and-set attempts exhausted",
    });
  } catch (error) {
    logError("unmatched_market_count_write_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function readUnqueuedKlaviyoCount(
  admin: AdminGraphqlClient,
): Promise<number | null> {
  try {
    const data = await adminJson<{
      shop: { metafield: { value: string } | null };
    }>(admin, READ_UNQUEUED);
    const parsed = parseCount(data.shop.metafield?.value);
    if (parsed === "missing") return 0;
    if (parsed == null) {
      logError("unqueued_klaviyo_count_damaged", {
        value: data.shop.metafield?.value ?? null,
      });
    }
    return parsed;
  } catch (error) {
    logError("unqueued_klaviyo_count_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function recordUnqueuedKlaviyoEvent(
  admin: AdminGraphqlClient,
): Promise<void> {
  try {
    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
      const data = await adminJson<{
        shop: {
          id: string;
          metafield: { value: string; compareDigest: string } | null;
        };
      }>(admin, READ_UNQUEUED);
      const parsed = parseCount(data.shop.metafield?.value);
      if (parsed == null) {
        logError("unqueued_klaviyo_count_damaged", {
          value: data.shop.metafield?.value ?? null,
        });
        return;
      }
      const current = parsed === "missing" ? 0 : parsed;
      const written = await adminJson<{
        metafieldsSet: {
          userErrors: Array<{ code?: string | null; message: string }>;
        };
      }>(admin, WRITE_UNQUEUED, {
        metafields: [
          {
            ownerId: data.shop.id,
            namespace: "$app",
            key: UNQUEUED_KEY,
            type: "number_integer",
            value: String(current + 1),
            compareDigest: data.shop.metafield?.compareDigest ?? null,
          },
        ],
      });
      if (!written.metafieldsSet.userErrors.length) return;
      if (
        written.metafieldsSet.userErrors.some(
          (error) => error.code === "STALE_OBJECT",
        )
      ) {
        continue;
      }
      logError("unqueued_klaviyo_count_write_failed", {
        error: written.metafieldsSet.userErrors
          .map((error) => error.message)
          .join("; "),
      });
      return;
    }
    logError("unqueued_klaviyo_count_write_failed", {
      error: "compare-and-set attempts exhausted",
    });
  } catch (error) {
    logError("unqueued_klaviyo_count_write_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const READ_UNRESOLVED = `#graphql
  query UnresolvedCreateTimes {
    shop {
      id
      metafield(namespace: "$app", key: "unresolved_create_times") {
        value
        compareDigest
      }
    }
  }
`;

const WRITE_UNRESOLVED = `#graphql
  mutation SetUnresolvedCreateTimes($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { message code }
    }
  }
`;

function parseTimes(value: string | null | undefined): string[] | null | "missing" {
  if (value == null || value === "") return "missing";
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return null;
    const times: string[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "string" || !Number.isFinite(Date.parse(entry))) {
        return null;
      }
      times.push(entry);
    }
    return times;
  } catch {
    return null;
  }
}

function recentTimes(times: string[], nowMs: number): string[] {
  return times.filter((entry) => nowMs - Date.parse(entry) <= DAY_MS);
}

export async function readUnresolvedCreates(
  admin: AdminGraphqlClient,
  nowMs = Date.now(),
): Promise<{ count: number; lastOccurredAt: string | null } | null> {
  try {
    const data = await adminJson<{
      shop: { metafield: { value: string } | null };
    }>(admin, READ_UNRESOLVED);
    const parsed = parseTimes(data.shop.metafield?.value);
    if (parsed === "missing") return { count: 0, lastOccurredAt: null };
    if (parsed == null) {
      logError("unresolved_create_times_damaged", {
        value: data.shop.metafield?.value ?? null,
      });
      return null;
    }
    const recent = recentTimes(parsed, nowMs);
    const lastOccurredAt = recent.length
      ? recent.reduce((latest, entry) =>
          Date.parse(entry) > Date.parse(latest) ? entry : latest,
        )
      : null;
    return { count: recent.length, lastOccurredAt };
  } catch (error) {
    logError("unresolved_create_times_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function recordUnresolvedCreate(
  admin: AdminGraphqlClient,
  nowMs = Date.now(),
): Promise<void> {
  try {
    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
      const data = await adminJson<{
        shop: {
          id: string;
          metafield: { value: string; compareDigest: string } | null;
        };
      }>(admin, READ_UNRESOLVED);
      const parsed = parseTimes(data.shop.metafield?.value);
      if (parsed == null) {
        logError("unresolved_create_times_damaged", {
          value: data.shop.metafield?.value ?? null,
        });
        return;
      }
      const current = parsed === "missing" ? [] : parsed;
      const next = [...recentTimes(current, nowMs), new Date(nowMs).toISOString()];
      const written = await adminJson<{
        metafieldsSet: {
          userErrors: Array<{ code?: string | null; message: string }>;
        };
      }>(admin, WRITE_UNRESOLVED, {
        metafields: [
          {
            ownerId: data.shop.id,
            namespace: "$app",
            key: UNRESOLVED_KEY,
            type: "json",
            value: JSON.stringify(next),
            compareDigest: data.shop.metafield?.compareDigest ?? null,
          },
        ],
      });
      if (!written.metafieldsSet.userErrors.length) return;
      if (
        written.metafieldsSet.userErrors.some(
          (error) => error.code === "STALE_OBJECT",
        )
      ) {
        continue;
      }
      logError("unresolved_create_times_write_failed", {
        error: written.metafieldsSet.userErrors
          .map((error) => error.message)
          .join("; "),
      });
      return;
    }
    logError("unresolved_create_times_write_failed", {
      error: "compare-and-set attempts exhausted",
    });
  } catch (error) {
    logError("unresolved_create_times_write_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function recordUnresolvedCreateFireAndForget(
  admin: AdminGraphqlClient,
): void {
  void recordUnresolvedCreate(admin).catch((error) => {
    logError("unresolved_create_times_write_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
}
