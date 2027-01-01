import { adminJson, type AdminGraphqlClient } from "./admin";
import { readCustomerConsent } from "./back-in-stock-consent.server";
import {
  marketAlertsOn,
  readBackInStockState,
  withRecordedSubscription,
  writeBackInStockState,
  type BackInStockDocument,
  type BackInStockRead,
} from "./back-in-stock-state.server";
import { createBackInStockSubscription } from "./klaviyo-back-in-stock.server";
import { listMarketKeys } from "./market-keys.server";
import { logError } from "./log.server";
import { getList, type SavedItem } from "./saved-items.server";
import { isShopifyResourceId } from "./saved-items-ids";
import {
  resolveMarketSettings,
  type ParsedSettings,
} from "./settings-document";
import { readStoredSettings } from "./settings.server";

export type WantedVariant = {
  variantId: string;
  marketKey: string;
};

export type ReconcileResult =
  | { ok: true; created: string[] }
  | { ok: false; error: string; created: string[]; failed: string[] };

const VARIANT_STOCK_QUERY = `#graphql
  query BackInStockVariantAvailability($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        availableForSale
      }
    }
  }
`;

export function variantGid(variantId: string): string {
  if (variantId.startsWith("gid://shopify/ProductVariant/")) return variantId;
  return `gid://shopify/ProductVariant/${variantId}`;
}

export function numericVariantId(variantId: string): string {
  return variantId.replace("gid://shopify/ProductVariant/", "");
}

// Continue-selling variants stay availableForSale, so they are not wanted.
export function variantIsOutOfStock(availableForSale: boolean | null): boolean {
  return availableForSale === false;
}

export function computeWantedVariants(input: {
  consentGranted: boolean;
  markets: Array<{
    marketKey: string;
    alertsOn: boolean;
    marketEnabled: boolean;
    items: SavedItem[];
  }>;
  outOfStock: Set<string>;
}): WantedVariant[] {
  if (!input.consentGranted) return [];
  const wanted = new Map<string, string>();
  for (const market of input.markets) {
    if (!market.alertsOn || !market.marketEnabled) continue;
    for (const item of market.items) {
      if (!item.v || !isShopifyResourceId(item.v)) continue;
      const variantId = numericVariantId(String(item.v));
      if (!input.outOfStock.has(variantId)) continue;
      if (!wanted.has(variantId)) wanted.set(variantId, market.marketKey);
    }
  }
  return [...wanted.entries()].map(([variantId, marketKey]) => ({
    variantId,
    marketKey,
  }));
}

async function readOutOfStock(
  admin: AdminGraphqlClient,
  variantIds: string[],
): Promise<Set<string>> {
  const outOfStock = new Set<string>();
  for (let index = 0; index < variantIds.length; index += 50) {
    const chunk = variantIds.slice(index, index + 50);
    const data = await adminJson<{
      nodes: Array<{ id?: string; availableForSale?: boolean } | null>;
    }>(admin, VARIANT_STOCK_QUERY, {
      ids: chunk.map((id) => variantGid(id)),
    });
    for (const node of data.nodes) {
      if (!node?.id) continue;
      if (variantIsOutOfStock(node.availableForSale ?? null)) {
        outOfStock.add(numericVariantId(node.id));
      }
    }
  }
  return outOfStock;
}

function candidateVariantIds(
  markets: Array<{ items: SavedItem[] }>,
): string[] {
  const ids = new Set<string>();
  for (const market of markets) {
    for (const item of market.items) {
      if (item.v && isShopifyResourceId(item.v)) {
        ids.add(numericVariantId(String(item.v)));
      }
    }
  }
  return [...ids];
}

async function loadMarketLists(
  admin: AdminGraphqlClient,
  customerId: string,
  parsed: ParsedSettings,
  state: BackInStockRead,
): Promise<
  Array<{
    marketKey: string;
    alertsOn: boolean;
    marketEnabled: boolean;
    items: SavedItem[];
  }>
> {
  const markets = await listMarketKeys(admin);
  const loaded = [];
  for (const market of markets) {
    if (!market.key) continue;
    const alerts = marketAlertsOn(state, market.key);
    if (alerts == null) {
      throw new Error("back-in-stock setting is damaged");
    }
    const resolved = resolveMarketSettings(parsed, market.key);
    const items = await getList(admin, customerId, market.key);
    loaded.push({
      marketKey: market.key,
      alertsOn: alerts,
      // Same per-market Klaviyo gate as the enqueue paths, plus saved items on.
      marketEnabled:
        resolved.enabled && resolved.klaviyoEnabled && !resolved.klaviyoDamaged,
      items,
    });
  }
  return loaded;
}

export async function reconcileBackInStock(
  admin: AdminGraphqlClient,
  customerId: string,
  parsedSettings?: ParsedSettings,
): Promise<ReconcileResult> {
  try {
    const consent = await readCustomerConsent(admin, customerId);
    if (!consent.ok) {
      throw new Error(consent.error);
    }
    const state = await readBackInStockState(admin, customerId);
    if (state.status === "damaged") {
      throw new Error("back-in-stock setting is damaged");
    }
    const parsed = parsedSettings ?? (await readStoredSettings(admin)).parsed;
    const markets = await loadMarketLists(
      admin,
      customerId,
      parsed,
      state,
    );
    const candidates = candidateVariantIds(markets);
    const outOfStock =
      consent.consent === "granted" && candidates.length
        ? await readOutOfStock(admin, candidates)
        : new Set<string>();
    const wanted = computeWantedVariants({
      consentGranted: consent.consent === "granted",
      markets,
      outOfStock,
    });
    const created: string[] = [];
    const failed: string[] = [];
    let document: BackInStockDocument = state.document;
    let digest = state.status === "ok" ? state.compareDigest : null;
    const now = new Date().toISOString();

    // One create per wanted variant, including variants already recorded.
    // Re-creating a live subscription is harmless, and a consumed one is
    // restored when the saved size is wanted again.
    for (const entry of wanted) {
      const fresh = await readCustomerConsent(admin, customerId);
      if (!fresh.ok) {
        throw new Error(fresh.error);
      }
      if (fresh.consent !== "granted") {
        break;
      }
      if (!fresh.email) {
        throw new Error("customer email is missing");
      }
      try {
        const accepted = await createBackInStockSubscription({
          email: fresh.email,
          variantId: entry.variantId,
        });
        if (!accepted) {
          throw new Error("back-in-stock subscription was not accepted");
        }
        const next = withRecordedSubscription(
          document,
          entry.marketKey,
          entry.variantId,
          now,
        );
        if (next !== document) {
          await writeBackInStockState(admin, customerId, next, digest);
          const refreshed = await readBackInStockState(admin, customerId);
          if (refreshed.status !== "ok" && refreshed.status !== "absent") {
            throw new Error("back-in-stock setting is damaged");
          }
          document = refreshed.document;
          digest = refreshed.status === "ok" ? refreshed.compareDigest : null;
        }
        created.push(entry.variantId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logError("back_in_stock_variant_failed", {
          customerId,
          variantId: entry.variantId,
          error: message,
        });
        failed.push(entry.variantId);
      }
    }

    if (failed.length) {
      return {
        ok: false,
        error: "back-in-stock reconciliation was partial",
        created,
        failed,
      };
    }
    return { ok: true, created };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError("back_in_stock_reconcile_failed", {
      customerId,
      error: message,
    });
    return { ok: false, error: message, created: [], failed: [] };
  }
}

export async function reconcileBackInStockSafe(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey?: string,
  parsedSettings?: ParsedSettings,
): Promise<void> {
  const result = await reconcileBackInStock(admin, customerId, parsedSettings);
  if (!result.ok) {
    logError("back_in_stock_reconcile_failed", {
      customerId,
      market: marketKey ?? null,
      error: result.error,
    });
  }
}

export async function reconcileCustomersSafe(
  admin: AdminGraphqlClient,
  customerIds: Iterable<string>,
): Promise<void> {
  const seen = new Set<string>();
  for (const customerId of customerIds) {
    const id = customerId.replace("gid://shopify/Customer/", "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    await reconcileBackInStockSafe(admin, id);
  }
}
