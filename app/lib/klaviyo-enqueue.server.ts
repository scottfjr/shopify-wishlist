import type { AdminGraphqlClient } from "./admin";
import { klaviyoIsConfigured } from "./klaviyo-config.server";
import { readProductTitle } from "./klaviyo-catalog.server";
import {
  METRIC_MOVED,
  METRIC_REMOVED,
  METRIC_SAVED,
  buildEventPayload,
  type EventPrice,
  type RemovalReason,
} from "./klaviyo-contract";
import {
  languageIfEnabled,
  marketEnabledLanguages,
} from "./klaviyo-language.server";
import { enqueueOutboxEntry } from "./klaviyo-outbox.server";
import { logError } from "./log.server";
import type { SavedItem } from "./saved-items.server";
import { parseSettingsDocument, resolveMarketSettings } from "./settings-document";
import { readStoredSettings } from "./settings.server";

export type EnqueueContext = {
  admin: AdminGraphqlClient;
  customerId: string;
  marketKey: string;
  locale?: string | null;
  languageSource: "shopper" | "background";
};

async function integrationOn(
  admin: AdminGraphqlClient,
  marketKey: string,
): Promise<{
  on: boolean;
  sendImportEvents: boolean;
  parsed: ReturnType<typeof parseSettingsDocument>;
}> {
  if (!klaviyoIsConfigured()) {
    return {
      on: false,
      sendImportEvents: false,
      parsed: parseSettingsDocument(null),
    };
  }
  const stored = await readStoredSettings(admin);
  const resolved = resolveMarketSettings(stored.parsed, marketKey);
  return {
    on: resolved.klaviyoEnabled && !resolved.klaviyoDamaged,
    sendImportEvents: stored.parsed.sendImportEvents === true,
    parsed: stored.parsed,
  };
}

async function resolveLanguage(
  admin: AdminGraphqlClient,
  marketKey: string,
  locale: string | null | undefined,
  source: "shopper" | "background",
): Promise<string | null> {
  if (source === "background") return locale?.trim() || null;
  try {
    const enabled = await marketEnabledLanguages(admin, marketKey);
    return languageIfEnabled(locale, enabled);
  } catch (error) {
    logError("klaviyo_market_languages_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

async function enqueueEvent(
  context: EnqueueContext,
  item: SavedItem,
  metric: typeof METRIC_SAVED | typeof METRIC_REMOVED | typeof METRIC_MOVED,
  options: {
    historical: boolean;
    removalReason?: RemovalReason;
    sourceOverride?: string;
    occurredAt?: string;
  },
): Promise<void> {
  const title = await readProductTitle(context.admin, item.p);
  const language = await resolveLanguage(
    context.admin,
    context.marketKey,
    context.locale,
    context.languageSource,
  );
  const payload = buildEventPayload({
    productId: String(item.p),
    variantId: item.v == null ? null : String(item.v),
    productTitle: title,
    priceWhenSaved: item.pr,
    marketKey: context.marketKey,
    language,
    source: options.sourceOverride ?? item.s,
    surface: item.w ?? null,
    savedAt: item.t,
    historical: options.historical,
    removalReason: options.removalReason,
  });
  await enqueueOutboxEntry(context.admin, {
    messageType: "event",
    eventType: metric,
    payload,
    customerId: context.customerId,
    marketKey: context.marketKey,
    occurredAt: options.occurredAt ?? new Date().toISOString(),
    languageSource: context.languageSource,
  });
  await enqueueOutboxEntry(context.admin, {
    messageType: "profile_summary",
    eventType: "profile_summary",
    payload: { market: context.marketKey },
    customerId: context.customerId,
    marketKey: context.marketKey,
    occurredAt: options.occurredAt ?? new Date().toISOString(),
    languageSource: "background",
  });
}

async function safeEnqueue(
  context: EnqueueContext,
  work: () => Promise<void>,
  replay: Record<string, unknown>,
): Promise<void> {
  try {
    const gate = await integrationOn(context.admin, context.marketKey);
    if (!gate.on) return;
    await work();
  } catch (error) {
    logError("klaviyo_enqueue_failed", {
      error: error instanceof Error ? error.message : String(error),
      payload: replay,
    });
  }
}

export async function enqueueSavedItem(
  context: EnqueueContext,
  item: SavedItem,
  options?: { historical?: boolean; sourceOverride?: string; occurredAt?: string },
): Promise<void> {
  await safeEnqueue(
    context,
    () =>
      enqueueEvent(context, item, METRIC_SAVED, {
        historical: options?.historical === true,
        sourceOverride: options?.sourceOverride,
        occurredAt: options?.occurredAt,
      }),
    { metric: METRIC_SAVED, item, marketKey: context.marketKey },
  );
}

export async function enqueueRemovedItem(
  context: EnqueueContext,
  item: SavedItem,
  reason: RemovalReason,
  options?: { historical?: boolean; occurredAt?: string },
): Promise<void> {
  await safeEnqueue(
    context,
    () =>
      enqueueEvent(context, item, METRIC_REMOVED, {
        historical: options?.historical === true,
        removalReason: reason,
        occurredAt: options?.occurredAt,
      }),
    { metric: METRIC_REMOVED, item, reason, marketKey: context.marketKey },
  );
}

export async function enqueueMovedToBag(
  context: EnqueueContext,
  item: SavedItem,
): Promise<void> {
  await safeEnqueue(
    context,
    () =>
      enqueueEvent(context, item, METRIC_MOVED, {
        historical: false,
      }),
    { metric: METRIC_MOVED, item, marketKey: context.marketKey },
  );
}

export async function enqueueImportChanges(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  before: SavedItem[],
  after: SavedItem[],
): Promise<void> {
  const gate = await integrationOn(admin, marketKey);
  if (!gate.on || !gate.sendImportEvents) return;
  const context: EnqueueContext = {
    admin,
    customerId,
    marketKey,
    languageSource: "background",
  };
  const beforeIds = new Set(before.map((item) => String(item.p)));
  const afterIds = new Set(after.map((item) => String(item.p)));
  for (const item of after) {
    if (!beforeIds.has(String(item.p))) {
      await enqueueSavedItem(context, item, { historical: true });
    }
  }
  for (const item of before) {
    if (!afterIds.has(String(item.p))) {
      await enqueueRemovedItem(context, item, "import", { historical: true });
    }
  }
}

export async function enqueueExpiryRemovals(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  removed: SavedItem[],
): Promise<void> {
  const context: EnqueueContext = {
    admin,
    customerId,
    marketKey,
    languageSource: "background",
  };
  for (const item of removed) {
    await enqueueRemovedItem(context, item, "expiry");
  }
}

export function itemFromSave(input: {
  productId: string;
  variantId: string | null;
  priceWhenSaved: EventPrice;
  surface: string;
  savedAt: string;
  source?: string;
}): SavedItem {
  return {
    p: input.productId,
    v: input.variantId,
    t: input.savedAt,
    i: null,
    s: input.source ?? "storefront",
    w: input.surface,
    pr: input.priceWhenSaved,
  };
}
