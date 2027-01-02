import type { AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";
import {
  customerIdFromBody,
  verifyAppProxyQuery,
} from "./proxy-auth.server";
import {
  addItem,
  changeVariant,
  mergeGuestList,
  removeItem,
  removeMatchingItems,
  type SavedItem,
  type SavedItemMatch,
  type SavedItemPrice,
} from "./saved-items.server";
import {
  partitionGuestItems,
  readMergePayload,
} from "./saved-items-merge.server";
import {
  itemFromSave,
  recordSavedItemMovedToBag,
  recordSavedItemRemoved,
  recordSavedItemRemovedOldest,
  recordSavedItemsRemoved,
  recordSavedItemSaved,
} from "./saved-items-events.server";
import { enqueueSavedItem } from "./klaviyo-enqueue.server";
import { scheduleKlaviyoDrain } from "./klaviyo-drain.server";
import { reconcileBackInStockSafe } from "./back-in-stock-reconcile.server";
import { getList } from "./saved-items.server";
import { idsOnly, isMarketKey, isShopifyResourceId } from "./saved-items-ids";
import {
  carouselNamesFromSettings,
  isAllowedSurface,
} from "./saved-items-surfaces";
import { readSettingsDocument, readStoredSettings } from "./settings.server";
import { resolveMarketSettings } from "./settings-document";
import { recordUnmatchedMarket } from "./health-counters.server";
import { scheduleErasureDrain } from "./erasure.server";

export type ProxyAdminLoader = (
  shop: string,
) => Promise<AdminGraphqlClient>;

type WriteBody = {
  marketKey?: unknown;
  productId?: unknown;
  variantId?: unknown;
  surface?: unknown;
  customerId?: unknown;
  priceWhenSaved?: unknown;
  pr?: unknown;
  locale?: unknown;
  occurredAt?: unknown;
  entries?: unknown;
};

function localeFrom(body: WriteBody): string | null {
  return typeof body.locale === "string" && body.locale.trim()
    ? body.locale.trim()
    : null;
}

async function readBody(request: Request): Promise<WriteBody> {
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      return (await request.json()) as WriteBody;
    }
    if (contentType.includes("form")) {
      const form = await request.formData();
      return {
        marketKey: form.get("marketKey"),
        productId: form.get("productId"),
        variantId: form.get("variantId"),
        surface: form.get("surface"),
        customerId: form.get("customerId"),
        priceWhenSaved: form.get("priceWhenSaved"),
        pr: form.get("pr"),
        locale: form.get("locale"),
      };
    }
  } catch {
    return {};
  }
  return {};
}

function queryStringFrom(request: Request): string {
  const url = new URL(request.url);
  return url.search.startsWith("?") ? url.search.slice(1) : url.search;
}

function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

async function readWriteSettings(admin: AdminGraphqlClient) {
  return readStoredSettings(admin);
}

function snapshotFrom(
  stored: Awaited<ReturnType<typeof readStoredSettings>>,
): Record<string, unknown> {
  return stored.parsed.absent
    ? {
        savedItemsLimit: 250,
        systemMax: 500,
        unavailableItems: "show",
      }
    : stored.parsed.raw;
}

async function marketWriteGuard(
  admin: AdminGraphqlClient,
  marketKey: string,
  stored?: Awaited<ReturnType<typeof readStoredSettings>>,
): Promise<Response | null> {
  const current = stored ?? (await readWriteSettings(admin));
  const resolved = resolveMarketSettings(current.parsed, marketKey);
  if (!resolved.enabled) {
    return jsonError(409, "market_off");
  }
  return null;
}

async function limitWriteGuard(
  admin: AdminGraphqlClient,
  stored?: Awaited<ReturnType<typeof readStoredSettings>>,
): Promise<{ snapshot: Record<string, unknown> } | Response> {
  const current = stored ?? (await readWriteSettings(admin));
  const resolved = resolveMarketSettings(current.parsed, "unused");
  if (resolved.limitDamaged) {
    return jsonError(409, "settings_damaged");
  }
  return { snapshot: snapshotFrom(current) };
}

function parseWriteInput(body: WriteBody):
  | { ok: true; marketKey: string; productId: string; variantId: string | null }
  | { ok: false } {
  const variantRaw = body.variantId;
  if (
    variantRaw != null &&
    variantRaw !== "" &&
    typeof variantRaw !== "string" &&
    typeof variantRaw !== "number"
  ) {
    return { ok: false };
  }
  const variantId =
    variantRaw == null || variantRaw === "" ? null : String(variantRaw);
  if (
    !isMarketKey(body.marketKey) ||
    !isShopifyResourceId(String(body.productId ?? "")) ||
    (variantId !== null && !isShopifyResourceId(variantId))
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    marketKey: body.marketKey,
    productId: String(body.productId),
    variantId,
  };
}

const PRICE_AMOUNT = /^\d+(\.\d+)?$/;
const CURRENCY = /^[A-Z]{3}$/;

export function parsePriceWhenSaved(value: unknown): SavedItemPrice | null {
  if (value == null || value === "") return null;
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as { amount?: unknown; currency?: unknown };
  const amount =
    typeof record.amount === "number" ? String(record.amount) : record.amount;
  const currency = record.currency;
  if (
    typeof amount !== "string" ||
    !PRICE_AMOUNT.test(amount) ||
    typeof currency !== "string" ||
    !CURRENCY.test(currency)
  ) {
    return null;
  }
  return { amount, currency };
}

function storefrontItem(
  productId: string,
  variantId: string | null,
  priceWhenSaved: SavedItemPrice | null,
  surface: SavedItem["w"] = "pdp",
): SavedItem {
  return {
    p: productId,
    v: variantId,
    t: new Date().toISOString(),
    i: null,
    s: "storefront",
    w: surface,
    pr: priceWhenSaved,
  };
}

async function extraSurfaces(
  admin: AdminGraphqlClient,
  snapshot?: Record<string, unknown>,
): Promise<string[]> {
  const raw = snapshot ?? (await readSettingsDocument(admin));
  return carouselNamesFromSettings(raw);
}

function surfaceFrom(
  body: WriteBody,
  extra: readonly string[] = [],
): string | null {
  if (body.surface == null || body.surface === "") return "pdp";
  return isAllowedSurface(body.surface, extra) ? body.surface : null;
}

export async function handleSaveRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }

  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }

  const body = await readBody(request);
  customerIdFromBody(body);
  const input = parseWriteInput(body);
  if (!input.ok) {
    if (!isMarketKey(body.marketKey)) {
      try {
        const admin = await getAdmin(verified.shop);
        await recordUnmatchedMarket(admin);
      } catch (error) {
        logError("unmatched_market_count_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return jsonError(400, "invalid_request");
  }

  try {
    const admin = await getAdmin(verified.shop);
    scheduleErasureDrain(admin, verified.shop);
    const stored = await readWriteSettings(admin);
    const marketOff = await marketWriteGuard(admin, input.marketKey, stored);
    if (marketOff) return marketOff;
    const limit = await limitWriteGuard(admin, stored);
    if (limit instanceof Response) return limit;
    const snapshot = limit.snapshot;
    const priceWhenSaved = parsePriceWhenSaved(
      body.priceWhenSaved ?? body.pr,
    );
    const surface = surfaceFrom(body, await extraSurfaces(admin, snapshot));
    if (!surface) {
      return jsonError(400, "invalid_request");
    }
    const result = await addItem(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
      storefrontItem(input.productId, input.variantId, priceWhenSaved, surface),
      snapshot,
    );
    const saved =
      result.list.find((entry) => String(entry.p) === input.productId) ??
      itemFromSave({
        productId: input.productId,
        variantId: input.variantId,
        priceWhenSaved,
        surface,
        savedAt: new Date().toISOString(),
      });
    const event = {
      productId: input.productId,
      variantId: input.variantId,
      marketKey: input.marketKey,
      surface,
      priceWhenSaved,
    };
    await recordSavedItemSaved(
      admin,
      verified.loggedInCustomerId,
      event,
      saved,
      localeFrom(body),
    );
    if (result.removed) {
      await recordSavedItemRemovedOldest(
        admin,
        verified.loggedInCustomerId,
        {
          productId: result.removed.p,
          variantId: result.removed.v,
          marketKey: input.marketKey,
          surface,
          priceWhenSaved: result.removed.pr,
        },
        result.removed,
        localeFrom(body),
      );
    }
    scheduleKlaviyoDrain(admin);
    await reconcileBackInStockSafe(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
      stored.parsed,
    );
    return Response.json({
      items: stateItems(result.list),
      count: result.list.length,
      removed: result.removed
        ? { p: result.removed.p, v: result.removed.v }
        : null,
    });
  } catch (error) {
    logError("saved_items_save_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

export async function handleRemoveRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }

  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }

  const body = await readBody(request);
  customerIdFromBody(body);
  const input = parseWriteInput(body);
  if (!input.ok) {
    if (!isMarketKey(body.marketKey)) {
      try {
        const admin = await getAdmin(verified.shop);
        await recordUnmatchedMarket(admin);
      } catch (error) {
        logError("unmatched_market_count_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return jsonError(400, "invalid_request");
  }

  try {
    const admin = await getAdmin(verified.shop);
    scheduleErasureDrain(admin, verified.shop);
    const marketOff = await marketWriteGuard(admin, input.marketKey);
    if (marketOff) return marketOff;
    const surface = surfaceFrom(body, await extraSurfaces(admin));
    if (!surface) {
      return jsonError(400, "invalid_request");
    }
    const result = await removeItem(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
      input.productId,
    );
    if (result.removed) {
      await recordSavedItemRemoved(
        admin,
        verified.loggedInCustomerId,
        {
          productId: input.productId,
          variantId: result.removed.v ?? input.variantId,
          marketKey: input.marketKey,
          surface,
          priceWhenSaved: result.removed.pr ?? null,
        },
        result.removed,
        localeFrom(body),
      );
    }
    scheduleKlaviyoDrain(admin);
    await reconcileBackInStockSafe(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
    );
    return Response.json({
      items: idsOnly(result.list),
      count: result.list.length,
      removed: null,
    });
  } catch (error) {
    logError("saved_items_remove_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

function parseOccurredAt(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

function parseRemoveEntries(value: unknown): SavedItemMatch[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 500) return null;
  const entries: SavedItemMatch[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as { productId?: unknown; variantId?: unknown; savedAt?: unknown; p?: unknown; v?: unknown; t?: unknown };
    const productId = record.productId ?? record.p;
    const variantRaw = record.variantId ?? record.v;
    const savedAt = record.savedAt ?? record.t;
    const variantId =
      variantRaw == null || variantRaw === "" ? null : String(variantRaw);
    if (
      !isShopifyResourceId(String(productId ?? "")) ||
      (variantId !== null && !isShopifyResourceId(variantId)) ||
      typeof savedAt !== "string" ||
      Number.isNaN(Date.parse(savedAt))
    ) {
      return null;
    }
    entries.push({
      p: String(productId),
      v: variantId,
      t: savedAt,
    });
  }
  return entries;
}

export async function handleRemoveManyRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }

  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }

  const body = await readBody(request);
  customerIdFromBody(body);
  const marketKey = typeof body.marketKey === "string" ? body.marketKey : "";
  const entries = parseRemoveEntries(body.entries);
  const occurredAt = parseOccurredAt(body.occurredAt) ?? new Date().toISOString();
  if (!isMarketKey(marketKey) || !entries) {
    if (!isMarketKey(body.marketKey)) {
      try {
        const admin = await getAdmin(verified.shop);
        await recordUnmatchedMarket(admin);
      } catch (error) {
        logError("unmatched_market_count_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return jsonError(400, "invalid_request");
  }

  try {
    const admin = await getAdmin(verified.shop);
    scheduleErasureDrain(admin, verified.shop);
    const marketOff = await marketWriteGuard(admin, marketKey);
    if (marketOff) return marketOff;
    const surface = surfaceFrom(body, await extraSurfaces(admin));
    if (!surface) {
      return jsonError(400, "invalid_request");
    }
    const result = await removeMatchingItems(
      admin,
      verified.loggedInCustomerId,
      marketKey,
      entries,
    );
    if (result.removed.length) {
      await recordSavedItemsRemoved(
        admin,
        verified.loggedInCustomerId,
        marketKey,
        result.removed,
        occurredAt,
        localeFrom(body),
      );
    }
    scheduleKlaviyoDrain(admin);
    await reconcileBackInStockSafe(
      admin,
      verified.loggedInCustomerId,
      marketKey,
    );
    return Response.json({
      items: idsOnly(result.list),
      count: result.list.length,
      removed: result.removed.map((item) => ({
        p: item.p,
        v: item.v,
        t: item.t,
        pr: item.pr,
        w: item.w ?? null,
      })),
    });
  } catch (error) {
    logError("saved_items_remove_many_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

export async function handleSizeRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }

  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }

  const body = await readBody(request);
  customerIdFromBody(body);
  const input = parseWriteInput(body);
  if (!input.ok) {
    if (!isMarketKey(body.marketKey)) {
      try {
        const admin = await getAdmin(verified.shop);
        await recordUnmatchedMarket(admin);
      } catch (error) {
        logError("unmatched_market_count_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return jsonError(400, "invalid_request");
  }

  try {
    const admin = await getAdmin(verified.shop);
    scheduleErasureDrain(admin, verified.shop);
    const marketOff = await marketWriteGuard(admin, input.marketKey);
    if (marketOff) return marketOff;
    const list = await changeVariant(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
      input.productId,
      input.variantId,
      parsePriceWhenSaved(body.priceWhenSaved ?? body.pr),
    );
    const changed = list.find((entry) => String(entry.p) === input.productId);
    if (changed) {
      await enqueueSavedItem(
        {
          admin,
          customerId: verified.loggedInCustomerId,
          marketKey: input.marketKey,
          locale: localeFrom(body),
          languageSource: "shopper",
        },
        changed,
      );
    }
    scheduleKlaviyoDrain(admin);
    await reconcileBackInStockSafe(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
    );
    return Response.json({
      items: stateItems(list),
      count: list.length,
      removed: null,
    });
  } catch (error) {
    logError("saved_items_size_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

async function readMergeBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      return await request.json();
    }
  } catch {
    return null;
  }
  return null;
}

function stateItems(list: SavedItem[]): Array<{
  p: string;
  v: string | null;
  t: string;
  pr: SavedItemPrice | null;
  w: string | null;
}> {
  return list.map((item) => ({
    p: String(item.p),
    v: item.v == null ? null : String(item.v),
    t: item.t,
    pr: item.pr,
    w: item.w ?? null,
  }));
}

export async function handleMergeRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }

  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }

  const body = await readMergeBody(request);
  customerIdFromBody(body);
  const marketKey =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { marketKey?: unknown }).marketKey
      : undefined;
  const payload = readMergePayload(body);
  if (!payload.ok || !isMarketKey(marketKey)) {
    if (!isMarketKey(marketKey)) {
      try {
        const admin = await getAdmin(verified.shop);
        await recordUnmatchedMarket(admin);
      } catch (error) {
        logError("unmatched_market_count_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return jsonError(400, "invalid_request");
  }

  try {
    const admin = await getAdmin(verified.shop);
    scheduleErasureDrain(admin, verified.shop);
    const stored = await readStoredSettings(admin);
    const resolved = resolveMarketSettings(stored.parsed, marketKey);
    if (!resolved.enabled) {
      return Response.json({ marketOff: true });
    }
    if (resolved.limitDamaged) {
      return jsonError(409, "settings_damaged");
    }
    const snapshot = stored.parsed.absent
      ? await readSettingsDocument(admin)
      : stored.parsed.raw;
    const partitioned = partitionGuestItems(
      payload.items,
      await extraSurfaces(admin, snapshot),
    );
    const result = await mergeGuestList(
      admin,
      verified.loggedInCustomerId,
      marketKey,
      partitioned.valid,
      partitioned.invalid,
      snapshot,
    );
    const locale =
      body && typeof body === "object" && !Array.isArray(body)
        ? localeFrom(body as WriteBody)
        : null;
    for (const item of result.added) {
      await enqueueSavedItem(
        {
          admin,
          customerId: verified.loggedInCustomerId,
          marketKey,
          locale,
          languageSource: "shopper",
        },
        item,
        { sourceOverride: "merge" },
      );
    }
    scheduleKlaviyoDrain(admin);
    await reconcileBackInStockSafe(
      admin,
      verified.loggedInCustomerId,
      marketKey,
      stored.parsed,
    );
    return Response.json({
      items: stateItems(result.list),
      count: result.list.length,
      notKept: result.notKept,
      added: stateItems(result.added),
    });
  } catch (error) {
    logError("saved_items_merge_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

export async function handleMovedToBagRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }
  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }
  const body = await readBody(request);
  customerIdFromBody(body);
  const input = parseWriteInput(body);
  if (!input.ok) {
    if (!isMarketKey(body.marketKey)) {
      try {
        const admin = await getAdmin(verified.shop);
        await recordUnmatchedMarket(admin);
      } catch (error) {
        logError("unmatched_market_count_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return jsonError(400, "invalid_request");
  }
  try {
    const admin = await getAdmin(verified.shop);
    scheduleErasureDrain(admin, verified.shop);
    const list = await getList(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
    );
    const item = list.find((entry) => String(entry.p) === input.productId);
    if (item) {
      await recordSavedItemMovedToBag(
        admin,
        verified.loggedInCustomerId,
        item,
        input.marketKey,
        localeFrom(body),
      );
    }
    scheduleKlaviyoDrain(admin);
    await reconcileBackInStockSafe(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
    );
    return Response.json({ ok: true });
  } catch (error) {
    logError("saved_items_moved_to_bag_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

export async function adminFromShop(shop: string): Promise<AdminGraphqlClient> {
  const { unauthenticated } = await import("../shopify.server");
  const { admin } = await unauthenticated.admin(shop);
  return admin;
}
