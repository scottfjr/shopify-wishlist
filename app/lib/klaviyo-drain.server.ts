import { randomUUID } from "node:crypto";
import type { AdminGraphqlClient } from "./admin";
import { readCustomerContact } from "./klaviyo-customer.server";
import {
  createEventBody,
  klaviyoRequest,
  profileImportBody,
} from "./klaviyo-client.server";
import { readKlaviyoConfig } from "./klaviyo-config.server";
import { profileSummaryProperties } from "./klaviyo-contract";
import {
  languageIfEnabled,
  marketEnabledLanguages,
} from "./klaviyo-language.server";
import {
  MAX_DELIVERY_ATTEMPTS,
  claimOutboxEntry,
  deleteSentOutboxEntry,
  listOutboxEntries,
  updateOutboxState,
  type OutboxEntry,
} from "./klaviyo-outbox.server";
import {
  clearConfigurationFault,
  writeConfigurationFault,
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

let queueBackoffUntil = 0;
let draining = false;

export function setQueueBackoffForTests(until: number): void {
  queueBackoffUntil = until;
}

function backoffMs(attempts: number): number {
  return Math.min(15 * 60 * 1000, 1000 * 2 ** Math.max(0, attempts - 1));
}

function customerKey(entry: OutboxEntry): string {
  return entry.customerId ?? `cleared:${entry.handle}`;
}

function earlierPending(
  entries: OutboxEntry[],
  entry: OutboxEntry,
): boolean {
  return entries.some(
    (other) =>
      other.handle !== entry.handle &&
      customerKey(other) === customerKey(entry) &&
      other.state.status === "pending" &&
      Date.parse(other.enqueuedAt) < Date.parse(entry.enqueuedAt),
  );
}

function heldTooLong(entry: OutboxEntry, nowMs: number): boolean {
  const enqueued = Date.parse(entry.enqueuedAt);
  return !Number.isNaN(enqueued) && nowMs - enqueued > HOLD_MS;
}

async function deliverEvent(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
  email: string,
  locale: string | null,
  historical: boolean,
): Promise<{ ok: true } | { ok: false; retry: boolean; error: string; status: number }> {
  const config = readKlaviyoConfig();
  if (!config) return { ok: false, retry: true, error: "not configured", status: 0 };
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
): Promise<{ ok: true } | { ok: false; retry: boolean; error: string; status: number }> {
  const config = readKlaviyoConfig();
  if (!config) return { ok: false, retry: true, error: "not configured", status: 0 };
  if (!entry.customerId) {
    return { ok: false, retry: false, error: "no email available", status: 0 };
  }
  const list = await getList(admin, entry.customerId, entry.marketKey);
  const summary = summaryFromList(list);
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

export async function drainKlaviyoOutbox(
  admin: AdminGraphqlClient,
  nowMs = Date.now(),
): Promise<void> {
  if (!readKlaviyoConfig()) return;
  if (nowMs < queueBackoffUntil) return;
  if (draining) return;
  draining = true;
  const claimId = randomUUID();
  try {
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
      .sort((left, right) => Date.parse(left.enqueuedAt) - Date.parse(right.enqueuedAt));

    for (const candidate of pending) {
      if (nowMs < queueBackoffUntil) break;
      if (earlierPending(entries, candidate)) continue;
      const resolved = resolveMarketSettings(parsed, candidate.marketKey);
      if (!resolved.klaviyoEnabled || resolved.klaviyoDamaged) continue;
      if (
        candidate.state.nextAttemptAt &&
        Date.parse(candidate.state.nextAttemptAt) > nowMs
      ) {
        continue;
      }

      const claimed = await claimOutboxEntry(admin, candidate, claimId, nowMs);
      if (!claimed) continue;

      if (!claimed.customerId) {
        await updateOutboxState(admin, claimed, {
          ...claimed.state,
          status: "skipped",
          lastError: "no email available",
          claimedBy: null,
          claimedAt: null,
        });
        continue;
      }

      const contact = await readCustomerContact(admin, claimed.customerId);
      if (!contact.ok && contact.fault === "level2") {
        logError("klaviyo_configuration_fault", { error: contact.error });
        await writeConfigurationFault(admin, contact.error);
        await updateOutboxState(admin, claimed, {
          ...claimed.state,
          claimedBy: null,
          claimedAt: null,
        });
        continue;
      }
      if (!contact.ok) {
        const attempts = claimed.state.attempts + 1;
        await updateOutboxState(admin, claimed, {
          ...claimed.state,
          attempts,
          lastError: contact.error,
          status: attempts >= MAX_DELIVERY_ATTEMPTS ? "dead" : "pending",
          claimedBy: null,
          claimedAt: null,
          nextAttemptAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
        });
        continue;
      }
      await clearConfigurationFault(admin).catch(() => undefined);
      if (!contact.email) {
        await updateOutboxState(admin, claimed, {
          ...claimed.state,
          status: "skipped",
          lastError: "no email available",
          claimedBy: null,
          claimedAt: null,
        });
        continue;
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

      if (result.ok) {
        await updateOutboxState(admin, claimed, {
          ...claimed.state,
          status: "sent",
          lastError: null,
          claimedBy: null,
          claimedAt: null,
          sentAt: new Date(nowMs).toISOString(),
          nextAttemptAt: null,
        });
        continue;
      }

      logError("klaviyo_delivery_failed", { error: result.error });
      if (result.status === 429) {
        queueBackoffUntil = nowMs + 60_000;
      }
      const attempts = claimed.state.attempts + 1;
      await updateOutboxState(admin, claimed, {
        ...claimed.state,
        attempts,
        lastError: result.error,
        status: attempts >= MAX_DELIVERY_ATTEMPTS ? "dead" : "pending",
        claimedBy: null,
        claimedAt: null,
        nextAttemptAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
      });
    }
  } catch (error) {
    logError("klaviyo_drain_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    draining = false;
  }
}

export function scheduleKlaviyoDrain(admin: AdminGraphqlClient): void {
  setImmediate(() => {
    void drainKlaviyoOutbox(admin);
  });
}
