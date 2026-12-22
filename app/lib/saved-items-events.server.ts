// Brief #10 will emit Klaviyo events from these three call sites.
// This piece records the seam only: no Klaviyo client and no network call.

export type SavedItemEvent = {
  productId: string;
  variantId: string | null;
  marketKey: string;
  surface: "pdp" | "saved-page" | "bag";
  priceWhenSaved: { amount: string; currency: string } | null;
};

export function recordSavedItemSaved(event: SavedItemEvent): void {
  void event;
}

export function recordSavedItemRemoved(event: SavedItemEvent): void {
  void event;
}

export function recordSavedItemRemovedOldest(event: SavedItemEvent): void {
  void event;
}
