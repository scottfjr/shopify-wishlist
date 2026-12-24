import { randomUUID } from "node:crypto";
import type { AdminGraphqlClient } from "./admin";
import { readCustomerContact } from "./klaviyo-customer.server";
import {
  KLAVIYO_REQUEST_TIMEOUT_MS,
  createEventBody,
  klaviyoRequest,
  profileImportBody,
} from "./klaviyo-client.server";
import { readKlaviyoEventsConfig } from "./klaviyo-config.server";
import { profileSummaryProperties } from "./klaviyo-contract";
import {
  languageIfEnabled,
  marketEnabledLanguages,
} from "./klaviyo-language.server";
import {
  MAX_DELIVERY_ATTEMPTS,
  canonicalCustomerId,
  claimHasTimeForRequest,
  claimOutboxEntry,
  deleteSentOutboxEntry,
  listOutboxEntries,
  readOpenQueueSeqs,
  readOutboxClaim,
  refreshOutboxClaim,
  updateOutboxState,
  type OutboxEntry,
  type OutboxState,
} from "./klaviyo-outbox.server";
import {
  clearConfigurationFault,
  readQueueBackoffUntil,
  writeConfigurationFault,
  writeQueueBackoffUntil,
} from "./klaviyo-status.server";
import { logError } from "./log.server";
import { getList, type SavedItem } from "./saved-items.server";
import {
  parseSettingsDocument,
  resolveMarketSettings,
} from "./settings-document";
import { readStoredSettings } from "./settings.server";

const HOLD_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RATE_LIMIT_MS = 60_000;

type DeliveryResult =
  | { ok: true }
  | {
      ok: false;
      retry: boolean;
      error: string;
      status: number;
      retryAfterMs: number | null;
    };

function backoffMs(attempts: number): number {
  return Math.min(15 * 60 * 1000, 1000 * 2 ** Math.max(0, attempts - 1));
}

function customerKey(entry: OutboxEntry): string {
  return entry.customerId
    ? canonicalCustomerId(entry.customerId)
    : `cleared:${entry.handle}`;
}

function rowOrder(entry: OutboxEntry): [number, number, string] {
  return [entry.queueSeq, Date.parse(entry.enqueuedAt) || 0, entry.handle];
}

function comesBefore(left: OutboxEntry, right: OutboxEntry): boolean {
  const a = rowOrder(left);
  const b = rowOrder(right);
  if (a[0] !== b[0]) return a[0] < b[0];
  if (a[1] !== b[1]) return a[1] < b[1];
  return a[2] < b[2];
}

function earlierPending(entries: OutboxEntry[], entry: OutboxEntry): boolean {
  return entries.some(
    (other) =>
      other.handle !== entry.handle &&
      customerKey(other) === customerKey(entry) &&
      other.state.status === "pending" &&
      comesBefore(other, entry),
  );
}

async function unpublishedPredecessor(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  entry: OutboxEntry,
): Promise<boolean> {
  if (!entry.customerId) return false;
  const open = await readOpenQueueSeqs(admin, entry.customerId);
  const published = new Set(
    entries
      .filter((other) => customerKey(other) === customerKey(entry))
      .map((other) => other.queueSeq),
  );
  return open.some((seq) => seq < entry.queueSeq && !published.has(seq));
}

function heldTooLong(entry: OutboxEntry, nowMs: number): boolean {
  const enqueued = Date.parse(entry.enqueuedAt);
  return !Number.isNaN(enqueued) && nowMs - enqueued > HOLD_MS;
}

function replaceEntry(entries: OutboxEntry[], next: OutboxEntry): void {
  const index = entries.findIndex((entry) => entry.handle === next.handle);
  if (index >= 0) entries[index] = next;
}

async function persistState(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  entry: OutboxEntry,
  state: OutboxState,
): Promise<boolean> {
  const written = await updateOutboxState(admin, entry, state);
  if (!written) return false;
  replaceEntry(entries, { ...entry, state });
  return true;
}

async function releaseClaim(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  claimed: OutboxEntry,
): Promise<boolean> {
  return persistState(admin, entries, claimed, {
    ...claimed.state,
    claimedBy: null,
    claimedAt: null,
  });
}

async function deliverEvent(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
  email: string,
  locale: string | null,
  historical: boolean,
): Promise<DeliveryResult> {
  const config = readKlaviyoEventsConfig();
  if (!config) {
    return {
      ok: false,
      retry: true,
      error: "not configured",
      status: 0,
      retryAfterMs: null,
    };
  }
  const payload: Record<string, unknown> = { ...entry.payload, historical };
  if (entry.languageSource === "background" || historical) {
    payload.language = locale;
  } else if (typeof payload.language === "string") {
    try {
      const enabled = await marketEnabledLanguages(admin, entry.marketKey);
      payload.language = languageIfEnabled(String(payload.language), enabled);
    } catch {
      payload.language = payload.language ?? null;
    }
  }
  const gate = await readyToDispatch(admin, entry);
  if (gate !== "ok") {
    return {
      ok: false,
      retry: true,
      error: gate,
      status: 0,
      retryAfterMs: null,
    };
  }
  const result = await klaviyoRequest(
    config,
    "/api/events",
    createEventBody({
      email,
      metric: entry.eventType,
      properties: payload,
      time: entry.occurredAt,
      uniqueId: entry.eventId,
      backfill: historical,
    }),
  );
  if (result.status === 202 || result.status === 200) return { ok: true };
  return {
    ok: false,
    retry: result.status === 429 || result.status >= 500 || result.status === 0,
    error: result.body || `HTTP ${result.status}`,
    status: result.status,
    retryAfterMs: result.retryAfterMs,
  };
}

function summaryFromList(items: SavedItem[]): {
  count: number;
  lastSavedAt: string | null;
} {
  if (!items.length) return { count: 0, lastSavedAt: null };
  let latest = items[0]!;
  for (const item of items) {
    if (Date.parse(item.t) > Date.parse(latest.t)) latest = item;
  }
  return { count: items.length, lastSavedAt: latest.t };
}

async function deliverSummary(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
  email: string,
): Promise<DeliveryResult> {
  const config = readKlaviyoEventsConfig();
  if (!config) {
    return {
      ok: false,
      retry: true,
      error: "not configured",
      status: 0,
      retryAfterMs: null,
    };
  }
  if (!entry.customerId) {
    return {
      ok: false,
      retry: false,
      error: "no email available",
      status: 0,
      retryAfterMs: null,
    };
  }
  const list = await getList(admin, entry.customerId, entry.marketKey);
  const summary = summaryFromList(list);
  const gate = await readyToDispatch(admin, entry);
  if (gate !== "ok") {
    return {
      ok: false,
      retry: true,
      error: gate,
      status: 0,
      retryAfterMs: null,
    };
  }
  const result = await klaviyoRequest(
    config,
    "/api/profile-import",
    profileImportBody({
      email,
      properties: profileSummaryProperties(
        entry.marketKey,
        summary.count,
        summary.lastSavedAt,
      ),
    }),
  );
  if (result.status === 200 || result.status === 201 || result.status === 202) {
    return { ok: true };
  }
  return {
    ok: false,
    retry: result.status === 429 || result.status >= 500 || result.status === 0,
    error: result.body || `HTTP ${result.status}`,
    status: result.status,
    retryAfterMs: result.retryAfterMs,
  };
}

async function sweepSent(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  retentionDays: number,
  nowMs: number,
): Promise<void> {
  for (const entry of entries) {
    if (entry.state.status !== "sent" || !entry.state.sentAt) continue;
    const sent = Date.parse(entry.state.sentAt);
    if (Number.isNaN(sent)) continue;
    if (nowMs - sent > retentionDays * DAY_MS) {
      await deleteSentOutboxEntry(admin, entry);
    }
  }
}

async function readyToDispatch(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
): Promise<"ok" | "lease" | "backoff" | "order"> {
  const claimId = entry.state.claimedBy;
  if (!claimId) return "lease";
  const refreshed = await refreshOutboxClaim(admin, entry, claimId, Date.now());
  if (!refreshed) return "lease";
  const claimed = await readOutboxClaim(admin, entry.handle);
  const backoffUntil = await readQueueBackoffUntil(admin);
  const listed = await listOutboxEntries(admin);
  const blockedAhead = await unpublishedPredecessor(admin, listed, entry);
  const nowMs = Date.now();
  if (nowMs < backoffUntil) return "backoff";
  if (blockedAhead || earlierPending(listed, entry)) return "order";
  if (
    !claimHasTimeForRequest(
      claimed,
      claimId,
      nowMs,
      KLAVIYO_REQUEST_TIMEOUT_MS,
    )
  ) {
    return "lease";
  }
  return "ok";
}

async function settleFailure(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  claimed: OutboxEntry,
  error: string,
  nowMs: number,
): Promise<void> {
  const attempts = claimed.state.attempts + 1;
  const written = await persistState(admin, entries, claimed, {
    ...claimed.state,
    attempts,
    lastError: error,
    status: attempts >= MAX_DELIVERY_ATTEMPTS ? "dead" : "pending",
    claimedBy: null,
    claimedAt: null,
    nextAttemptAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
  });
  if (!written) throw new Error("outbox state write was not confirmed");
}

async function settleRateLimit(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  claimed: OutboxEntry,
  result: Extract<DeliveryResult, { ok: false }>,
): Promise<"rate_limited" | "blocked"> {
  const wait = result.retryAfterMs ?? DEFAULT_RATE_LIMIT_MS;
  const until = Date.now() + wait;
  try {
    await writeQueueBackoffUntil(admin, until);
  } catch (error) {
    logError("klaviyo_backoff_write_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    await persistState(admin, entries, claimed, {
      ...claimed.state,
      lastError: result.error,
      claimedBy: null,
      claimedAt: null,
      nextAttemptAt: new Date(until).toISOString(),
    });
  } catch (error) {
    logError("klaviyo_backoff_release_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return "rate_limited";
}

async function settleClaim(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  claimed: OutboxEntry,
  nowMs: number,
): Promise<"continue" | "rate_limited" | "blocked"> {
  try {
    if (!claimed.customerId) {
      const written = await persistState(admin, entries, claimed, {
        ...claimed.state,
        status: "skipped",
        lastError: "no email available",
        claimedBy: null,
        claimedAt: null,
      });
      return written ? "continue" : "blocked";
    }

    const contact = await readCustomerContact(admin, claimed.customerId);
    if (!contact.ok && contact.fault === "level2") {
      logError("klaviyo_configuration_fault", { error: contact.error });
      await writeConfigurationFault(admin, contact.error);
      const written = await persistState(admin, entries, claimed, {
        ...claimed.state,
        claimedBy: null,
        claimedAt: null,
      });
      return written ? "continue" : "blocked";
    }
    if (!contact.ok) {
      await settleFailure(admin, entries, claimed, contact.error, nowMs);
      return "continue";
    }
    await clearConfigurationFault(admin).catch(() => undefined);
    if (!contact.email) {
      const written = await persistState(admin, entries, claimed, {
        ...claimed.state,
        status: "skipped",
        lastError: "no email available",
        claimedBy: null,
        claimedAt: null,
      });
      return written ? "continue" : "blocked";
    }

    const historical =
      claimed.payload.historical === true || heldTooLong(claimed, nowMs);
    const result =
      claimed.messageType === "profile_summary"
        ? await deliverSummary(admin, claimed, contact.email)
        : await deliverEvent(
            admin,
            claimed,
            contact.email,
            contact.locale,
            historical,
          );

    if (!result.ok && (result.error === "lease" || result.error === "order")) {
      const released = await releaseClaim(admin, entries, claimed);
      return released ? "blocked" : "blocked";
    }
    if (!result.ok && result.error === "backoff") {
      const released = await releaseClaim(admin, entries, claimed);
      return released ? "rate_limited" : "blocked";
    }

    if (result.ok) {
      const written = await persistState(admin, entries, claimed, {
        ...claimed.state,
        status: "sent",
        lastError: null,
        claimedBy: null,
        claimedAt: null,
        sentAt: new Date(nowMs).toISOString(),
        nextAttemptAt: null,
      });
      return written ? "continue" : "blocked";
    }

    if (result.status === 429) {
      return settleRateLimit(admin, entries, claimed, result);
    }

    logError("klaviyo_delivery_failed", { error: result.error });

    await settleFailure(admin, entries, claimed, result.error, nowMs);
    return "continue";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError("klaviyo_delivery_failed", { error: message });
    await settleFailure(admin, entries, claimed, message, Date.now());
    return "continue";
  }
}

export async function drainKlaviyoOutbox(
  admin: AdminGraphqlClient,
  nowMs = Date.now(),
): Promise<void> {
  if (!readKlaviyoEventsConfig()) return;
  try {
    if (Date.now() < (await readQueueBackoffUntil(admin))) return;
    const stored = await readStoredSettings(admin);
    const parsed = stored.parsed.absent
      ? parseSettingsDocument(null)
      : stored.parsed;
    const retention =
      parsed.klaviyoOutboxRetentionDays ??
      parseSettingsDocument(null).klaviyoOutboxRetentionDays ??
      7;
    let entries = await listOutboxEntries(admin);
    await sweepSent(admin, entries, retention, nowMs);
    entries = await listOutboxEntries(admin);

    const pending = entries
      .filter((entry) => entry.state.status === "pending")
      .sort((left, right) => (comesBefore(left, right) ? -1 : 1));
    const blockedCustomers = new Set<string>();

    for (const candidate of pending) {
      if (Date.now() < (await readQueueBackoffUntil(admin))) break;
      const current =
        entries.find((entry) => entry.handle === candidate.handle) ?? candidate;
      if (blockedCustomers.has(customerKey(current))) continue;
      if (current.state.status !== "pending") continue;
      if (earlierPending(entries, current)) continue;
      if (await unpublishedPredecessor(admin, entries, current)) {
        blockedCustomers.add(customerKey(current));
        continue;
      }
      const resolved = resolveMarketSettings(parsed, current.marketKey);
      if (!resolved.klaviyoEnabled || resolved.klaviyoDamaged) continue;
      if (
        current.state.nextAttemptAt &&
        Date.parse(current.state.nextAttemptAt) > nowMs
      ) {
        continue;
      }

      const claimed = await claimOutboxEntry(
        admin,
        current,
        randomUUID(),
        Date.now(),
      );
      if (!claimed) continue;
      replaceEntry(entries, claimed);

      const outcome = await settleClaim(admin, entries, claimed, nowMs);
      if (outcome === "rate_limited") break;
      if (outcome === "blocked") blockedCustomers.add(customerKey(claimed));
    }
  } catch (error) {
    logError("klaviyo_drain_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

let drainSchedule = 0;

export function scheduleKlaviyoDrain(admin: AdminGraphqlClient): void {
  const scheduled = drainSchedule;
  setImmediate(() => {
    if (scheduled !== drainSchedule) return;
    void drainKlaviyoOutbox(admin);
  });
}

export function cancelScheduledKlaviyoDrainForTests(): void {
  drainSchedule += 1;
}
