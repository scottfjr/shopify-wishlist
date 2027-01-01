import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";
import { MAX_WRITE_ATTEMPTS } from "./saved-items.server";

const KEY = "unmatched_market_count";
const UNQUEUED_KEY = "unqueued_klaviyo_count";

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
