/**
 * Brief #2 AC-11 load test. Measures Admin API points cost only.
 * There is no pass threshold (OQ-5). Run with `npm run test:load`.
 *
 * Required environment (never commit values):
 *   SHOPIFY_SHOP_DOMAIN
 *   SAVED_ITEMS_CUSTOMER_ID
 *   SAVED_ITEMS_MARKET_KEY
 *
 * The customer/market list must be empty, or hold only this test's own
 * product IDs, and the saved-items limit must be at least 2. The test
 * aborts before writing otherwise, and removes only its own product IDs.
 *
 * The Admin API token is the offline session access token in
 * prisma/dev.sqlite, Session id `offline_<SHOPIFY_SHOP_DOMAIN>`, written
 * by `shopify app dev`. That token expires after one hour. Re-open the
 * app before a run if the session is stale. SHOPIFY_ADMIN_TOKEN is used
 * only when that session row is absent. Do not paste a token. Vitest
 * does not load `.env`, so set the shop, customer and market variables
 * in the terminal.
 */
import { describe, expect, it } from "vitest";
import prisma from "../app/db.server";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  addItem,
  getList,
  removeItem,
  type SavedItem,
} from "../app/lib/saved-items.server";
import { readSettings } from "../app/lib/settings.server";

const TEST_PRODUCTS = [
  "load-test-save",
  "load-test-conflict",
  "load-test-retry",
] as const;

type CostSample = {
  operation: string;
  requestedQueryCost: number;
  actualQueryCost: number;
  restoreRate: number | null;
};

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required for the saved-items load test`);
  }
  return value;
}

function item(product: string, savedAt: string): SavedItem {
  return {
    p: product,
    v: "load-test-variant",
    t: savedAt,
    i: null,
    s: "storefront",
    w: "pdp",
    pr: null,
  };
}

function sumCost(rows: CostSample[]): number {
  return rows.reduce((total, row) => total + row.actualQueryCost, 0);
}

async function adminTokenForShop(shop: string): Promise<string> {
  const offlineId = `offline_${shop}`;
  const session =
    (await prisma.session.findUnique({ where: { id: offlineId } })) ??
    (await prisma.session.findFirst({
      where: { shop, isOnline: false },
      orderBy: { id: "asc" },
    }));

  if (session?.accessToken) {
    if (session.expires && session.expires.getTime() <= Date.now()) {
      throw new Error(
        `Offline session for ${shop} expired at ${session.expires.toISOString()}. Re-open the app with shopify app dev so the session is renewed, then re-run. Do not paste a token.`,
      );
    }
    return session.accessToken;
  }

  if (process.env.SHOPIFY_ADMIN_TOKEN) {
    return process.env.SHOPIFY_ADMIN_TOKEN;
  }

  throw new Error(
    `No offline Admin API session for ${shop} in prisma/dev.sqlite (expected Session id ${offlineId}). Run shopify app dev first. SHOPIFY_ADMIN_TOKEN is only a fallback when that session is absent. Do not paste a token.`,
  );
}

function staleObjectRejected(payload: {
  data?: {
    metafieldsSet?: {
      userErrors?: Array<{ code?: string | null }>;
    };
  };
}): boolean {
  return Boolean(
    payload.data?.metafieldsSet?.userErrors?.some(
      (error) => error.code === "STALE_OBJECT",
    ),
  );
}

describe("AC-11 saved items load test", () => {
  it("AC-11 records points cost per save, removal, and a forced retry", async () => {
    const shop = requiredEnv("SHOPIFY_SHOP_DOMAIN");
    const customerId = requiredEnv("SAVED_ITEMS_CUSTOMER_ID");
    const marketKey = requiredEnv("SAVED_ITEMS_MARKET_KEY");
    const samples: CostSample[] = [];
    let admin: AdminGraphqlClient | undefined;
    let wrote = false;
    let competingWriteInProgress = false;
    let trackingRetry = false;
    let staleRejected = false;
    let rereadAfterStale = false;
    let retryWriteSucceeded = false;

    try {
      const token = await adminTokenForShop(shop);

      admin = {
        async graphql(query, options) {
          const response = await fetch(
            `https://${shop}/admin/api/2026-07/graphql.json`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Shopify-Access-Token": token,
              },
              body: JSON.stringify({
                query,
                variables: options?.variables,
              }),
            },
          );
          const payload = (await response.clone().json()) as {
            data?: {
              metafieldsSet?: {
                userErrors?: Array<{ code?: string | null }>;
              };
            };
            extensions?: {
              cost?: {
                requestedQueryCost?: number;
                actualQueryCost?: number;
                throttleStatus?: { restoreRate?: number };
              };
            };
          };
          // Observe only the measured save. The competing add uses this
          // same client, and must not be able to set these flags itself.
          if (trackingRetry && !competingWriteInProgress) {
            if (query.includes("SetCustomerSavedItemsList")) {
              if (staleObjectRejected(payload)) {
                staleRejected = true;
              } else if (
                staleRejected &&
                payload.data?.metafieldsSet &&
                (payload.data.metafieldsSet.userErrors?.length ?? 0) === 0
              ) {
                retryWriteSucceeded = true;
              }
            }
            if (staleRejected && query.includes("CustomerSavedItemsList")) {
              rereadAfterStale = true;
            }
          }
          const cost = payload.extensions?.cost;
          if (cost) {
            samples.push({
              operation: query.includes("SetCustomerSavedItemsList")
                ? "write"
                : query.includes("CustomerSavedItemsList")
                  ? "read"
                  : "other",
              requestedQueryCost: cost.requestedQueryCost ?? 0,
              actualQueryCost: cost.actualQueryCost ?? 0,
              restoreRate: cost.throttleStatus?.restoreRate ?? null,
            });
          }
          return response;
        },
      };

      const existing = await getList(admin, customerId, marketKey);
      const foreign = existing.filter(
        (entry) =>
          !TEST_PRODUCTS.includes(entry.p as (typeof TEST_PRODUCTS)[number]),
      );
      if (foreign.length > 0) {
        throw new Error(
          "AC-11 needs a dedicated test customer whose market list is empty or holds only this test's product IDs. Aborting before any write.",
        );
      }
      const settings = await readSettings(admin);
      if (settings.savedItemsLimit < 2) {
        throw new Error(
          "AC-11 needs a saved-items limit of at least 2 so both concurrent test products can remain.",
        );
      }

      wrote = true;
      const saveStart = samples.length;
      await addItem(
        admin,
        customerId,
        marketKey,
        item("load-test-save", new Date().toISOString()),
      );
      const saveSamples = samples.slice(saveStart);

      const removeStart = samples.length;
      await removeItem(admin, customerId, marketKey, "load-test-save");
      const removeSamples = samples.slice(removeStart);

      let competingWriteStarted = false;
      const retryAdmin: AdminGraphqlClient = {
        async graphql(query, options) {
          if (
            !competingWriteStarted &&
            query.includes("SetCustomerSavedItemsList")
          ) {
            competingWriteStarted = true;
            competingWriteInProgress = true;
            try {
              await addItem(
                admin!,
                customerId,
                marketKey,
                item("load-test-conflict", new Date().toISOString()),
              );
            } finally {
              competingWriteInProgress = false;
            }
          }
          return admin!.graphql(query, options);
        },
      };

      staleRejected = false;
      rereadAfterStale = false;
      retryWriteSucceeded = false;
      trackingRetry = true;
      const retryStart = samples.length;
      await addItem(
        retryAdmin,
        customerId,
        marketKey,
        item("load-test-retry", new Date().toISOString()),
      );
      trackingRetry = false;
      const retrySamples = samples.slice(retryStart);

      const afterRetry = await getList(admin, customerId, marketKey);
      const afterProducts = afterRetry.map((entry) => entry.p).sort();
      const bothProductsPresent =
        afterProducts.length === 2 &&
        afterProducts[0] === "load-test-conflict" &&
        afterProducts[1] === "load-test-retry";
      const conflictForced =
        competingWriteStarted &&
        staleRejected &&
        rereadAfterStale &&
        retryWriteSucceeded &&
        bothProductsPresent;

      const restoreRate =
        samples.find((sample) => sample.restoreRate !== null)?.restoreRate ??
        null;
      const saveCost = sumCost(saveSamples);
      const report = {
        save: { calls: saveSamples, actualQueryCost: saveCost },
        removal: {
          calls: removeSamples,
          actualQueryCost: sumCost(removeSamples),
        },
        forcedRetrySave: {
          calls: retrySamples,
          actualQueryCost: sumCost(retrySamples),
          conflictForced,
        },
        restoreRate,
        impliedSustainedSavesPerSecond:
          restoreRate && saveCost > 0 ? restoreRate / saveCost : null,
      };

      console.log(JSON.stringify(report, null, 2));
      expect(competingWriteStarted).toBe(true);
      expect(staleRejected).toBe(true);
      expect(rereadAfterStale).toBe(true);
      expect(retryWriteSucceeded).toBe(true);
      expect(afterProducts).toEqual([
        "load-test-conflict",
        "load-test-retry",
      ]);
      expect(conflictForced).toBe(true);
      expect(saveCost).toBeGreaterThan(0);
      expect(sumCost(removeSamples)).toBeGreaterThan(0);
      expect(sumCost(retrySamples)).toBeGreaterThan(saveCost);
    } finally {
      if (admin && wrote) {
        for (const product of TEST_PRODUCTS) {
          try {
            await removeItem(admin, customerId, marketKey, product);
          } catch (error) {
            console.error(
              `AC-11 cleanup failed for ${product}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
      }
      await prisma.$disconnect();
    }
  }, 60_000);
});
