/**
 * Brief #2 AC-11 load test. Measures Admin API points cost only.
 * There is no pass threshold (OQ-5). Run with `npm run test:load`.
 *
 * Required environment (never commit values):
 *   SHOPIFY_SHOP_DOMAIN
 *   SAVED_ITEMS_CUSTOMER_ID
 *   SAVED_ITEMS_MARKET_KEY
 *
 * The Admin API token is read from the local Prisma offline session
 * written by `shopify app dev`. SHOPIFY_ADMIN_TOKEN is accepted only as
 * a fallback when that session store is absent.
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
  if (process.env.SHOPIFY_ADMIN_TOKEN) {
    return process.env.SHOPIFY_ADMIN_TOKEN;
  }

  const session = await prisma.session.findFirst({
    where: { shop, isOnline: false },
    orderBy: { id: "asc" },
  });
  if (!session?.accessToken) {
    throw new Error(
      `No offline Admin API session for ${shop} in the local Prisma session store. Run shopify app dev first; do not paste a token.`,
    );
  }
  return session.accessToken;
}

describe("AC-11 saved items load test", () => {
  it("AC-11 records points cost per save, removal, and a forced retry", async () => {
    const shop = requiredEnv("SHOPIFY_SHOP_DOMAIN");
    const customerId = requiredEnv("SAVED_ITEMS_CUSTOMER_ID");
    const marketKey = requiredEnv("SAVED_ITEMS_MARKET_KEY");
    const samples: CostSample[] = [];
    try {
    const token = await adminTokenForShop(shop);

    const admin: AdminGraphqlClient = {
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
          extensions?: {
            cost?: {
              requestedQueryCost?: number;
              actualQueryCost?: number;
              throttleStatus?: { restoreRate?: number };
            };
          };
        };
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

    await getList(admin, customerId, marketKey);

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

    let forcedConflict = false;
    const retryAdmin: AdminGraphqlClient = {
      async graphql(query, options) {
        if (!forcedConflict && query.includes("SetCustomerSavedItemsList")) {
          forcedConflict = true;
          await addItem(
            admin,
            customerId,
            marketKey,
            item("load-test-conflict", new Date().toISOString()),
          );
        }
        return admin.graphql(query, options);
      },
    };

    const retryStart = samples.length;
    await addItem(
      retryAdmin,
      customerId,
      marketKey,
      item("load-test-retry", new Date().toISOString()),
    );
    const retrySamples = samples.slice(retryStart);

    await removeItem(admin, customerId, marketKey, "load-test-conflict");
    await removeItem(admin, customerId, marketKey, "load-test-retry");

    const restoreRate =
      samples.find((sample) => sample.restoreRate !== null)?.restoreRate ?? null;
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
        conflictForced: forcedConflict,
      },
      restoreRate,
      impliedSustainedSavesPerSecond:
        restoreRate && saveCost > 0 ? restoreRate / saveCost : null,
    };

    console.log(JSON.stringify(report, null, 2));
    expect(forcedConflict).toBe(true);
    expect(saveCost).toBeGreaterThan(0);
    expect(sumCost(removeSamples)).toBeGreaterThan(0);
    expect(sumCost(retrySamples)).toBeGreaterThan(saveCost);
    } finally {
      await prisma.$disconnect();
    }
  }, 60_000);
});
