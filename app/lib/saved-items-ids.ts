const SHOPIFY_ID = /^[0-9]+$/;
const MARKET_KEY = /^[A-Za-z0-9_-]+$/;

export function isShopifyResourceId(value: unknown): value is string {
  return typeof value === "string" && SHOPIFY_ID.test(value);
}

export function isMarketKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    MARKET_KEY.test(value) &&
    `list_${value}`.length >= 2 &&
    `list_${value}`.length <= 64
  );
}

export function idsOnly(
  items: Array<{ p: string; v: string | null }>,
): Array<{ p: string; v: string | null }> {
  return items.map((item) => ({ p: String(item.p), v: item.v == null ? null : String(item.v) }));
}
