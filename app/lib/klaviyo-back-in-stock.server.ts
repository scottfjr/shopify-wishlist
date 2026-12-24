import type { AdminGraphqlClient } from "./admin";
import {
  backInStockBody,
  klaviyoRequest,
  subscribeProfileBody,
} from "./klaviyo-client.server";
import {
  klaviyoEventsConfigured,
  readKlaviyoConfig,
} from "./klaviyo-config.server";
import { readCustomerContact } from "./klaviyo-customer.server";
import { scheduleKlaviyoDrain } from "./klaviyo-drain.server";
import { logError } from "./log.server";
import {
  customerIdFromBody,
  verifyAppProxyQuery,
} from "./proxy-auth.server";
import { isMarketKey, isShopifyResourceId } from "./saved-items-ids";
import {
  consentLabelFor,
  resolvedKlaviyoListId,
  resolveMarketSettings,
} from "./settings-document";
import { readStoredSettings } from "./settings.server";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMIT = 5;
const guestSlots = new Map<string, number[]>();

export function resetBackInStockRateLimitForTests(): void {
  guestSlots.clear();
}

function queryStringFrom(request: Request): string {
  const url = new URL(request.url);
  return url.search.startsWith("?") ? url.search.slice(1) : url.search;
}

function takeGuestSlot(email: string, productId: string, nowMs: number): boolean {
  const key = `${email.toLowerCase()}|${productId}`;
  const recent = (guestSlots.get(key) ?? []).filter(
    (stamp) => nowMs - stamp < RATE_WINDOW_MS,
  );
  if (recent.length >= RATE_LIMIT) {
    guestSlots.set(key, recent);
    return false;
  }
  recent.push(nowMs);
  guestSlots.set(key, recent);
  return true;
}

function continueSelling(body: string): boolean {
  const text = body.toLowerCase();
  return (
    text.includes("continue selling") ||
    text.includes("continue_selling") ||
    text.includes("inventory policy")
  );
}

function subscriptionAccepted(status: number): boolean {
  // Klaviyo accepts a duplicate back-in-stock request with 202 and keeps the
  // first subscription. There is no separate duplicate error code.
  return status === 202 || status === 200;
}

function backInStockOffered(listId: string): boolean {
  return klaviyoEventsConfigured() && Boolean(listId);
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      return (await request.json()) as Record<string, unknown>;
    }
    if (contentType.includes("form")) {
      const form = await request.formData();
      return Object.fromEntries(form.entries());
    }
  } catch {
    return {};
  }
  return {};
}

export async function handleBackInStockRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: (shop: string) => Promise<AdminGraphqlClient>,
  nowSeconds?: number,
): Promise<Response> {
  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return Response.json({ error: "unauthorized" }, { status: verified.status });
  }

  const admin = await getAdmin(verified.shop);
  scheduleKlaviyoDrain(admin);

  if (request.method === "GET" || request.method === "HEAD") {
    const url = new URL(request.url);
    const marketKey = url.searchParams.get("marketKey") ?? "";
    const language = url.searchParams.get("language");
    if (!isMarketKey(marketKey)) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const stored = await readStoredSettings(admin);
    const resolved = resolveMarketSettings(stored.parsed, marketKey);
    const label = consentLabelFor(stored.parsed, marketKey, language);
    const listId = resolvedKlaviyoListId(stored.parsed);
    const offered =
      backInStockOffered(listId) &&
      resolved.klaviyoEnabled &&
      !resolved.klaviyoDamaged &&
      Boolean(label);
    let email: string | null = null;
    if (offered && verified.loggedInCustomerId) {
      const contact = await readCustomerContact(admin, verified.loggedInCustomerId);
      email = contact.ok ? contact.email : null;
    }
    return Response.json({
      offered,
      consentLabel: offered ? label : null,
      signedIn: Boolean(verified.loggedInCustomerId),
      email,
    });
  }

  if (request.method !== "POST") {
    return Response.json({ error: "method_not_allowed" }, { status: 405 });
  }

  const body = await readBody(request);
  customerIdFromBody(body);
  const marketKey = body.marketKey;
  const productId = String(body.productId ?? "");
  const variantId = String(body.variantId ?? "");
  const language = typeof body.language === "string" ? body.language : null;
  const consent = body.consent === true || body.consent === "true" || body.consent === "on";
  if (
    !isMarketKey(marketKey) ||
    !isShopifyResourceId(productId) ||
    !isShopifyResourceId(variantId)
  ) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  if (!consent) {
    return Response.json({ error: "consent_required" }, { status: 400 });
  }

  const stored = await readStoredSettings(admin);
  const resolved = resolveMarketSettings(stored.parsed, marketKey);
  const label = consentLabelFor(stored.parsed, marketKey, language);
  const listId = resolvedKlaviyoListId(stored.parsed);
  if (
    !backInStockOffered(listId) ||
    !resolved.klaviyoEnabled ||
    resolved.klaviyoDamaged ||
    !label
  ) {
    return Response.json({ error: "unavailable" }, { status: 409 });
  }

  let email: string | null = null;
  if (verified.loggedInCustomerId) {
    const contact = await readCustomerContact(admin, verified.loggedInCustomerId);
    if (!contact.ok) {
      logError("klaviyo_back_in_stock_customer_read_failed", {
        error: contact.error,
      });
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    email = contact.email;
  } else {
    const submitted = typeof body.email === "string" ? body.email.trim() : "";
    if (!EMAIL.test(submitted)) {
      return Response.json({ error: "invalid_email" }, { status: 400 });
    }
    if (!takeGuestSlot(submitted, productId, Date.now())) {
      return Response.json({ error: "rate_limited" }, { status: 429 });
    }
    email = submitted;
  }
  if (!email) {
    return Response.json({ error: "unavailable" }, { status: 409 });
  }

  const config = readKlaviyoConfig(listId);
  if (!config) {
    return Response.json({ error: "unavailable" }, { status: 409 });
  }

  let subscription;
  try {
    subscription = await klaviyoRequest(
      config,
      "/api/back-in-stock-subscriptions",
      backInStockBody({ email, variantId }),
    );
  } catch (error) {
    logError("klaviyo_back_in_stock_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
  if (!subscriptionAccepted(subscription.status)) {
    logError("klaviyo_back_in_stock_failed", { error: subscription.body });
    if (continueSelling(subscription.body)) {
      return Response.json({ error: "cannot_offer" }, { status: 409 });
    }
    return Response.json({ error: "unavailable" }, { status: 503 });
  }

  let listed;
  try {
    listed = await klaviyoRequest(
      config,
      "/api/profile-subscription-bulk-create-jobs",
      subscribeProfileBody({ email, listId: config.listId }),
    );
  } catch (error) {
    logError("klaviyo_back_in_stock_list_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
  if (listed.status !== 202 && listed.status !== 200) {
    logError("klaviyo_back_in_stock_list_failed", { error: listed.body });
    return Response.json({ error: "unavailable" }, { status: 503 });
  }

  return Response.json({ ok: true });
}
