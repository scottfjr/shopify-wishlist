import { createHmac, timingSafeEqual } from "node:crypto";

const SHOP_DOMAIN = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;

function digest(value: string): Buffer {
  return createHmac("sha256", "saved-items-scheduler").update(value).digest();
}

export function schedulerCredentialMatches(
  provided: string,
  expected: string,
): boolean {
  return timingSafeEqual(digest(provided), digest(expected));
}

export function schedulerBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1]! : null;
}

export function schedulerShopFromBody(body: unknown): string | null {
  const shop =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { shop?: unknown }).shop
      : undefined;
  if (typeof shop !== "string" || !shop.trim()) return null;
  return shop;
}

export function isShopDomain(shop: string): boolean {
  return SHOP_DOMAIN.test(shop);
}

export async function authorizeScheduler(
  request: Request,
  secret: string | undefined = process.env.SAVED_ITEMS_SCHEDULER_SECRET,
): Promise<
  | { ok: true; shop: string }
  | { ok: false; response: Response }
> {
  if (request.method !== "POST") {
    return {
      ok: false,
      response: Response.json({ error: "method_not_allowed" }, { status: 405 }),
    };
  }
  if (!secret) {
    return {
      ok: false,
      response: Response.json({ error: "unauthorized" }, { status: 401 }),
    };
  }
  const token = schedulerBearerToken(request);
  if (!token || !schedulerCredentialMatches(token, secret)) {
    return {
      ok: false,
      response: Response.json({ error: "unauthorized" }, { status: 401 }),
    };
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return {
      ok: false,
      response: Response.json({ error: "missing_shop" }, { status: 400 }),
    };
  }
  const shop = schedulerShopFromBody(body);
  if (!shop) {
    return {
      ok: false,
      response: Response.json({ error: "missing_shop" }, { status: 400 }),
    };
  }
  if (!isShopDomain(shop)) {
    return {
      ok: false,
      response: Response.json({ error: "unknown_shop" }, { status: 404 }),
    };
  }
  return { ok: true, shop };
}
