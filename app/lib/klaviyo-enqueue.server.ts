import type { AdminGraphqlClient } from "./admin";
import { randomUUID } from "node:crypto";
import { klaviyoEventsConfigured } from "./klaviyo-config.server";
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
import {
  canonicalCustomerId,
  enqueueOutboxEntry,
} from "./klaviyo-outbox.server";
import { isDefinitionBlockedError } from "./definition-create.server";
import { recordUnqueuedKlaviyoEvent } from "./health-counters.server";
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
  if (!klaviyoEventsConfigured()) {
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
    skipSummary?: boolean;
    titleFromEntry?: boolean;
  },
): Promise<void> {
  // Page removals are built from the stored entry. The entry holds no title,
  // so a deleted product's title goes out empty and nothing is looked up.
  const title = options.titleFromEntry
    ? null
    : await readProductTitle(context.admin, item.p);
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
  const customerId = canonicalCustomerId(context.customerId);
  const occurredAt = options.occurredAt ?? new Date().toISOString();
  const eventId = randomUUID();
  const summaryId = randomUUID();
  const eventEnvelope = {
    write: "event",
    customerId,
    eventId,
    occurredAt,
    metric,
    payload,
    marketKey: context.marketKey,
  };
  try {
    await enqueueOutboxEntry(context.admin, {
      messageType: "event",
      eventType: metric,
      payload,
      customerId,
      marketKey: context.marketKey,
      occurredAt,
      languageSource: context.languageSource,
      eventId,
    });
  } catch (error) {
    logError("klaviyo_enqueue_failed", {
      error: enqueueFailureMessage(error),
      envelope: eventEnvelope,
    });
    if (isDefinitionBlockedError(error)) {
      await recordUnqueuedKlaviyoEvent(context.admin);
    }
    return;
  }
  if (options.skipSummary) return;
  const summaryEnvelope = {
    write: "profile_summary",
    customerId,
    eventId: summaryId,
    occurredAt,
    metric: "profile_summary",
    payload: { market: context.marketKey },
    marketKey: context.marketKey,
  };
  try {
    await enqueueOutboxEntry(context.admin, {
      messageType: "profile_summary",
      eventType: "profile_summary",
      payload: { market: context.marketKey },
      customerId,
      marketKey: context.marketKey,
      occurredAt,
      languageSource: "background",
      eventId: summaryId,
    });
  } catch (error) {
    logError("klaviyo_enqueue_failed", {
      error: enqueueFailureMessage(error),
      envelope: summaryEnvelope,
    });
  }
}

function enqueueFailureMessage(error: unknown): string {
  if (isDefinitionBlockedError(error)) {
    // settleDefinitionCreate already logged the Shopify message once.
    return `definition_blocked: ${error.definitionType}`;
  }
  return error instanceof Error ? error.message : String(error);
}

async function safeEnqueue(
  context: EnqueueContext,
  work: () => Promise<void>,
): Promise<void> {
  try {
    const gate = await integrationOn(context.admin, context.marketKey);
    if (!gate.on) return;
    await work();
  } catch (error) {
    logError("klaviyo_enqueue_failed", {
      error: enqueueFailureMessage(error),
      envelope: {
        customerId: canonicalCustomerId(context.customerId),
        marketKey: context.marketKey,
      },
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
  );
}

export async function enqueueRemovedItem(
  context: EnqueueContext,
  item: SavedItem,
  reason: RemovalReason,
  options?: {
    historical?: boolean;
    occurredAt?: string;
    skipSummary?: boolean;
    titleFromEntry?: boolean;
  },
): Promise<void> {
  await safeEnqueue(
    context,
    () =>
      enqueueEvent(context, item, METRIC_REMOVED, {
        historical: options?.historical === true,
        removalReason: reason,
        occurredAt: options?.occurredAt,
        skipSummary: options?.skipSummary === true,
        titleFromEntry: options?.titleFromEntry === true,
      }),
  );
}

export async function enqueueProfileSummary(
  context: EnqueueContext,
  occurredAt?: string,
): Promise<void> {
  await safeEnqueue(context, async () => {
    const customerId = canonicalCustomerId(context.customerId);
    const stamp = occurredAt ?? new Date().toISOString();
    const summaryId = randomUUID();
    try {
      await enqueueOutboxEntry(context.admin, {
        messageType: "profile_summary",
        eventType: "profile_summary",
        payload: { market: context.marketKey },
        customerId,
        marketKey: context.marketKey,
        occurredAt: stamp,
        languageSource: "background",
        eventId: summaryId,
      });
    } catch (error) {
      logError("klaviyo_enqueue_failed", {
        error: enqueueFailureMessage(error),
        envelope: {
          write: "profile_summary",
          customerId,
          eventId: summaryId,
          occurredAt: stamp,
          metric: "profile_summary",
          payload: { market: context.marketKey },
          marketKey: context.marketKey,
        },
      });
    }
  });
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
  );
}

function itemSnapshot(
  items: SavedItem[],
  productId: string,
  variantId: string | null,
): SavedItem | undefined {
  return items.find((item) => {
    if (String(item.p) !== String(productId)) return false;
    if (variantId == null) return true;
    return String(item.v ?? "") === String(variantId);
  });
}

export async function enqueueImportChanges(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  before: SavedItem[],
  after: SavedItem[],
  results: Array<{
    action: string;
    productId: string;
    variantId: string | null;
    outcome: string;
  }> = [],
): Promise<void> {
  const gate = await integrationOn(admin, marketKey);
  if (!gate.on || !gate.sendImportEvents) return;
  const context: EnqueueContext = {
    admin,
    customerId,
    marketKey,
    languageSource: "background",
  };
  const outcomes =
    results.length > 0
      ? results
      : [
          ...before
            .filter(
              (item) =>
                !after.some((kept) => String(kept.p) === String(item.p)),
            )
            .map((item) => ({
              action: "delete",
              productId: String(item.p),
              variantId: item.v == null ? null : String(item.v),
              outcome: "deleted",
            })),
          ...after
            .filter(
              (item) =>
                !before.some((kept) => String(kept.p) === String(item.p)),
            )
            .map((item) => ({
              action: "add",
              productId: String(item.p),
              variantId: item.v == null ? null : String(item.v),
              outcome: "added",
            })),
        ];
  for (const result of outcomes) {
    if (result.action !== "delete" || result.outcome !== "deleted") continue;
    const item = itemSnapshot(before, result.productId, result.variantId);
    if (item) await enqueueRemovedItem(context, item, "import", { historical: true });
  }
  for (const result of outcomes) {
    if (result.action !== "add" || result.outcome !== "added") continue;
    const item = itemSnapshot(after, result.productId, result.variantId);
    if (item) await enqueueSavedItem(context, item, { historical: true });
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
