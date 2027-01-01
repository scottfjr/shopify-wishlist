import { adminJson, type AdminGraphqlClient } from "./admin";
import { writeBackInStockBlockList } from "./back-in-stock-block-list.server";
import { readCustomerConsent } from "./back-in-stock-consent.server";
import {
  marketAlertsOn,
  readBackInStockState,
  recordedSubscriptions,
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
  | { ok: true; created: string[]; unwantedRecorded: string[] }
  | { ok: false; error: string };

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

export function unwantedRecordedVariants(
  recorded: Array<{ variantId: string }>,
  wanted: WantedVariant[],
): string[] {
  const wantedIds = new Set(wanted.map((entry) => entry.variantId));
  const unwanted: string[] = [];
  for (const entry of recorded) {
    if (!wantedIds.has(entry.variantId) && !unwanted.includes(entry.variantId)) {
      unwanted.push(entry.variantId);
    }
  }
  return unwanted;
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
      marketEnabled: resolved.enabled,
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
    const recorded = recordedSubscriptions(state);
    const recordedIds = new Set(recorded.map((entry) => entry.variantId));
    const unwanted = unwantedRecordedVariants(recorded, wanted);

    // Seam only: compute the variants a later block-list write would cover.
    // The write itself stays unbuilt until §7g succeeds.
    if (consent.email) {
      await writeBackInStockBlockList({
        email: consent.email,
        unwantedVariantIds: unwanted,
      });
    }

    const created: string[] = [];
    let document: BackInStockDocument = state.document;
    let digest = state.status === "ok" ? state.compareDigest : null;
    const now = new Date().toISOString();

    for (const entry of wanted) {
      if (recordedIds.has(entry.variantId)) continue;
      if (!consent.email) {
        throw new Error("customer email is missing");
      }
      const accepted = await createBackInStockSubscription({
        email: consent.email,
        variantId: entry.variantId,
      });
      if (!accepted) {
        throw new Error("back-in-stock subscription was not accepted");
      }
      document = withRecordedSubscription(
        document,
        entry.marketKey,
        entry.variantId,
        now,
      );
      await writeBackInStockState(admin, customerId, document, digest);
      const refreshed = await readBackInStockState(admin, customerId);
      if (refreshed.status !== "ok" && refreshed.status !== "absent") {
        throw new Error("back-in-stock setting is damaged");
      }
      document = refreshed.document;
      digest = refreshed.status === "ok" ? refreshed.compareDigest : null;
      recordedIds.add(entry.variantId);
      created.push(entry.variantId);
    }

    return { ok: true, created, unwantedRecorded: unwanted };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError("back_in_stock_reconcile_failed", {
      customerId,
      error: message,
    });
    return { ok: false, error: message };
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
