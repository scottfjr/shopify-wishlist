export const CONTRACT_VERSION = 1;
export const CONTRACT_LABEL = "POC contract v1, to be agreed with CRM at handover";

export const METRIC_SAVED = "Saved Item";
export const METRIC_REMOVED = "Removed Saved Item";
export const METRIC_MOVED = "Moved Saved Item To Bag";

export type RemovalReason = "shopper" | "limit" | "expiry" | "import";

export type EventPrice = { amount: string; currency: string } | null;

export type SavedItemsEventPayload = {
  contract_version: 1;
  shopify_product_id: string;
  shopify_variant_id: string | null;
  product_title: string | null;
  size_selected: boolean;
  price_when_saved_amount?: string;
  price_when_saved_currency?: string;
  market_key: string;
  language: string | null;
  source: string;
  surface: string | null;
  saved_at: string;
  historical: boolean;
  removal_reason?: RemovalReason;
};

export type OutboxEventRecord = {
  metric: typeof METRIC_SAVED | typeof METRIC_REMOVED | typeof METRIC_MOVED;
  occurredAt: string;
  uniqueId: string;
  payload: SavedItemsEventPayload;
  languageSource: "shopper" | "background";
};

export function sizeSelected(variantId: string | null): boolean {
  return variantId != null && variantId !== "";
}

export function buildEventPayload(input: {
  productId: string;
  variantId: string | null;
  productTitle: string | null;
  priceWhenSaved: EventPrice;
  marketKey: string;
  language: string | null;
  source: string;
  surface: string | null;
  savedAt: string;
  historical: boolean;
  removalReason?: RemovalReason;
}): SavedItemsEventPayload {
  const payload: SavedItemsEventPayload = {
    contract_version: CONTRACT_VERSION,
    shopify_product_id: input.productId,
    shopify_variant_id: input.variantId,
    product_title: input.productTitle,
    size_selected: sizeSelected(input.variantId),
    market_key: input.marketKey,
    language: input.language,
    source: input.source,
    surface: input.surface,
    saved_at: input.savedAt,
    historical: input.historical,
  };
  if (input.priceWhenSaved) {
    payload.price_when_saved_amount = input.priceWhenSaved.amount;
    payload.price_when_saved_currency = input.priceWhenSaved.currency;
  }
  if (input.removalReason) payload.removal_reason = input.removalReason;
  return payload;
}

export function profileSummaryProperties(
  marketKey: string,
  count: number,
  lastSavedAt: string | null,
): Record<string, number | string | null> {
  return {
    [`saved_items_count_${marketKey}`]: count,
    [`saved_items_last_saved_at_${marketKey}`]: lastSavedAt,
  };
}
