import type { AdminGraphqlClient } from "./admin";
import { readCustomerContact } from "./klaviyo-customer.server";
import {
  createEventBody,
  klaviyoRequest,
  klaviyoRequestTimeout,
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
  abandonStaleReservations,
  canonicalCustomerId,
  claimCanFinishSend,
  claimOutboxEntry,
  collectOrphanedClaimStates,
  deleteOutboxEntryConfirmed,
  deleteSentOutboxEntry,
  releaseDrainClaim,
  listOutboxEntries,
  outboxEntryIsDeliverable,
  readQueueReservations,
  updateOutboxState,
  waitForDrainClaimPauseForTests,
  type OutboxEntry,
  type OutboxState,
} from "./klaviyo-outbox.server";
import {
  clearConfigurationFault,
  readQueueBackoffUntil,
  rememberQueueBackoff,
  resetProcessQueueBackoffForTests,
  writeConfigurationFault,
  writeQueueBackoffUntil,
} from "./klaviyo-status.server";
import { isDefinitionBlockedError } from "./definition-create.server";
import {
  checkErasureTombstone,
  noteTombstoneHits,
  sweepExpiredErasureTombstones,
  withTombstoneLock,
} from "./erasure-tombstone.server";
import { logError } from "./log.server";
import { getList, type SavedItem } from "./saved-items.server";
import { listErasureJobs } from "./privacy-records.server";
import {
  parseSettingsDocument,
  resolveMarketSettings,
} from "./settings-document";
import { readStoredSettings } from "./settings.server";

let tombstoneHitPauseForTests: Promise<void> | null = null;
let tombstoneHitForTests: (() => void) | null = null;

export function pauseKlaviyoTombstoneHitForTests(
  pause: Promise<void> | null,
  onHit: (() => void) | null = null,
): void {
  tombstoneHitPauseForTests = pause;
  tombstoneHitForTests = onHit;
}

async function waitForTombstoneHitPauseForTests(): Promise<void> {
  tombstoneHitForTests?.();
  if (tombstoneHitPauseForTests) await tombstoneHitPauseForTests;
}

const HOLD_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RATE_LIMIT_MS = 60_000;

type DeliveryResult =
  | { ok: true }
  | { ok: false; skipped: true }
  | {
      ok: false;
      skipped: false;
      retry: boolean;
      error: string;
      status: number;
      retryAfterMs: number | null;
    };

async function stillDeliverable(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<boolean> {
  try {
    return await outboxEntryIsDeliverable(admin, handle);
  } catch (error) {
    // An unreadable gate is not a confirmed send. Leave the entry for
    // the next drain or for erasure.
    logError("klaviyo_delivery_gate_unreadable", {
      error: error instanceof Error ? error.message : String(error),
      handle,
    });
    return false;
  }
}

type PassResult = "progress" | "idle" | "halt";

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

function unpublishedPredecessor(
  entries: OutboxEntry[],
  entry: OutboxEntry,
  openByCustomer: Map<string, number[]>,
): boolean {
  if (!entry.customerId) return false;
  const open = openByCustomer.get(canonicalCustomerId(entry.customerId)) ?? [];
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

function customerIds(entries: OutboxEntry[]): string[] {
  return [
    ...new Set(
      entries
        .map((entry) => entry.customerId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
}

function logReservationReadFailure(customerId: string, error: unknown): void {
  logError("klaviyo_outbox_cleanup_failed", {
    error: error instanceof Error ? error.message : String(error),
    customerId: canonicalCustomerId(customerId),
  });
}

async function reservationTokens(
  admin: AdminGraphqlClient,
  ids: string[],
): Promise<{ tokens: Map<string, string>; unreadable: Set<string> }> {
  const tokens = new Map<string, string>();
  const unreadable = new Set<string>();
  for (const id of ids) {
    try {
      tokens.set(id, (await readQueueReservations(admin, id)).token);
    } catch (error) {
      // An unreadable reservation stays that customer's barrier. It is
      // never treated as absent, and it must not abort the scan.
      logReservationReadFailure(id, error);
      unreadable.add(id);
    }
  }
  return { tokens, unreadable };
}

async function listConsistentOutbox(admin: AdminGraphqlClient): Promise<{
  entries: OutboxEntry[];
  unstable: Set<string>;
  openByCustomer: Map<string, number[]>;
}> {
  let entries = await listOutboxEntries(admin);
  const unstable = new Set<string>();
  let openByCustomer = new Map<string, number[]>();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const ids = customerIds(entries);
    const before = await reservationTokens(admin, ids);
    entries = await listOutboxEntries(admin);
    const afterIds = customerIds(entries);
    const after = new Map<string, string>();
    const unreadable = new Set(before.unreadable);
    openByCustomer = new Map();
    for (const id of afterIds) {
      try {
        const reserved = await readQueueReservations(admin, id);
        after.set(id, reserved.token);
        openByCustomer.set(
          id,
          reserved.open.map((item) => item.seq),
        );
      } catch (error) {
        logReservationReadFailure(id, error);
        unreadable.add(id);
      }
    }
    unstable.clear();
    for (const id of afterIds) {
      if (unreadable.has(id)) {
        unstable.add(id);
        continue;
      }
      if ((before.tokens.get(id) ?? "") !== (after.get(id) ?? "")) {
        unstable.add(id);
      }
    }
    if (!unstable.size) return { entries, unstable, openByCustomer };
  }
  return { entries, unstable, openByCustomer };
}

async function recoverAbandonedReservations(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
): Promise<void> {
  const nowMs = Date.now();
  for (const id of customerIds(entries)) {
    const published = new Set(
      entries
        .filter((entry) => entry.customerId === id)
        .map((entry) => entry.queueSeq),
    );
    try {
      await abandonStaleReservations(admin, id, published, nowMs);
    } catch (error) {
      logError("klaviyo_outbox_cleanup_failed", {
        error: error instanceof Error ? error.message : String(error),
        customerId: canonicalCustomerId(id),
      });
    }
  }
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
      skipped: false,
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
  if (!(await stillDeliverable(admin, entry.handle))) {
    return { ok: false, skipped: true };
  }
  if (!claimCanFinishSend(entry.state, klaviyoRequestTimeout())) {
    return { ok: false, skipped: true };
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
    skipped: false,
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
      skipped: false,
      retry: true,
      error: "not configured",
      status: 0,
      retryAfterMs: null,
    };
  }
  if (!entry.customerId) {
    return {
      ok: false,
      skipped: false,
      retry: false,
      error: "no email available",
      status: 0,
      retryAfterMs: null,
    };
  }
  const list = await getList(admin, entry.customerId, entry.marketKey);
  const summary = summaryFromList(list);
  if (!(await stillDeliverable(admin, entry.handle))) {
    return { ok: false, skipped: true };
  }
  if (!claimCanFinishSend(entry.state, klaviyoRequestTimeout())) {
    return { ok: false, skipped: true };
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
    skipped: false,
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
): Promise<void> {
  const nowMs = Date.now();
  for (const entry of entries) {
    if (entry.state.status !== "sent" || !entry.state.sentAt) continue;
    const sent = Date.parse(entry.state.sentAt);
    if (Number.isNaN(sent)) continue;
    if (nowMs - sent > retentionDays * DAY_MS) {
      await deleteSentOutboxEntry(admin, entry);
    }
  }
}

async function settleFailure(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  entry: OutboxEntry,
  error: string,
): Promise<void> {
  const attempts = entry.state.attempts + 1;
  const written = await persistState(admin, entries, entry, {
    ...entry.state,
    attempts,
    lastError: error,
    status: attempts >= MAX_DELIVERY_ATTEMPTS ? "dead" : "pending",
    nextAttemptAt: new Date(Date.now() + backoffMs(attempts)).toISOString(),
    claimedBy: null,
    claimedAt: null,
  });
  if (!written) throw new Error("outbox state write was not confirmed");
}

async function settleRateLimit(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  entry: OutboxEntry,
  result: Extract<DeliveryResult, { ok: false; skipped: false }>,
): Promise<"rate_limited" | "blocked"> {
  const wait = result.retryAfterMs ?? DEFAULT_RATE_LIMIT_MS;
  const until = Date.now() + wait;
  rememberQueueBackoff(until);
  try {
    await writeQueueBackoffUntil(admin, until);
  } catch (error) {
    logError("klaviyo_backoff_write_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    await persistState(admin, entries, entry, {
      ...entry.state,
      lastError: result.error,
      nextAttemptAt: new Date(until).toISOString(),
      claimedBy: null,
      claimedAt: null,
    });
  } catch (error) {
    logError("klaviyo_backoff_release_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return "rate_limited";
}

async function retryDeletingRows(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
): Promise<void> {
  for (const entry of entries) {
    if (entry.state.status !== "deleting" || !entry.customerId) continue;
    // A deleting row was already adjudicated for deletion. Completing
    // that deletion is safe even after the tombstone has expired.
    try {
      await deleteOutboxEntryConfirmed(admin, entry);
    } catch (error) {
      logError("klaviyo_tombstone_delete_retry_failed", {
        reason: "delete_failed",
        errorName: error instanceof Error ? error.name : "unknown",
      });
    }
  }
}

function emailsMatch(left: string | null, right: string | null): boolean {
  const a = left?.trim().toLowerCase() ?? "";
  const b = right?.trim().toLowerCase() ?? "";
  return Boolean(a) && a === b;
}

async function deleteAdjudicatedOutboxEntry(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
): Promise<void> {
  let lastError: unknown;
  // A single transient read before the deleting marker must not leave
  // an adjudicated entry pending after its tombstone has been swept.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await deleteOutboxEntryConfirmed(admin, entry);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function settleRow(
  admin: AdminGraphqlClient,
  entries: OutboxEntry[],
  entry: OutboxEntry,
): Promise<"continue" | "skipped" | "rate_limited" | "blocked"> {
  try {
    if (!entry.customerId) {
      const written = await persistState(admin, entries, entry, {
        ...entry.state,
        status: "skipped",
        lastError: "no email available",
      });
      return written ? "continue" : "blocked";
    }

    try {
      const jobs = await listErasureJobs(admin);
      const pending = jobs.some(
        (job) =>
          job.status === "pending" &&
          job.customerId != null &&
          canonicalCustomerId(job.customerId) ===
            canonicalCustomerId(entry.customerId ?? ""),
      );
      if (pending) return "blocked";
    } catch (error) {
      logError("klaviyo_erasure_job_unreadable", {
        error: error instanceof Error ? error.message : String(error),
      });
      return "blocked";
    }

    const tombstone = await checkErasureTombstone(admin, entry.customerId);
    if (tombstone.result === "unreadable") {
      // Unreadable is a barrier, never absence. Leave the entry pending.
      return "blocked";
    }
    if (tombstone.result === "hit") {
      await waitForTombstoneHitPauseForTests();
      // The initial check already resolved the shop domain. Reuse it so
      // no further Admin API read stands between the hit and the lock.
      const domain = tombstone.domain;
      if (!domain) return "blocked";
      return withTombstoneLock(domain, async () => {
        await checkErasureTombstone(admin, entry.customerId);
        // A hit observed during this entry's processing stays adjudicated
        // even if the re-check misses or cannot be read.
        try {
          await deleteAdjudicatedOutboxEntry(admin, entry);
          noteTombstoneHits(1);
        } catch (error) {
          // Leave the deleting mark in place. A later pass retries the
          // deletion; rewriting the row as pending would put it back in
          // the send scan.
          logError("klaviyo_tombstone_delete_failed", {
            reason: "delete_failed",
            errorName: error instanceof Error ? error.name : "unknown",
          });
          // A failed deletion is not progress. Returning continue would
          // keep drainKlaviyoOutbox looping on an unchanged pending row.
          return "blocked";
        }
        return "continue";
      });
    }

    const contact = await readCustomerContact(admin, entry.customerId);
    if (!contact.ok && contact.fault === "level2") {
      logError("klaviyo_configuration_fault", { error: contact.error });
      await writeConfigurationFault(admin, contact.error);
      return "blocked";
    }
    if (!contact.ok) {
      await settleFailure(admin, entries, entry, contact.error);
      return "continue";
    }
    await clearConfigurationFault(admin).catch(() => undefined);
    if (!contact.email) {
      const written = await persistState(admin, entries, entry, {
        ...entry.state,
        status: "skipped",
        lastError: "no email available",
        claimedBy: null,
        claimedAt: null,
      });
      return written ? "continue" : "blocked";
    }

    try {
      const jobs = await listErasureJobs(admin);
      const pending = jobs.some((job) => {
        if (job.status !== "pending") return false;
        if (
          job.customerId != null &&
          canonicalCustomerId(job.customerId) ===
            canonicalCustomerId(entry.customerId ?? "")
        ) {
          return true;
        }
        return job.customerId == null && emailsMatch(job.email, contact.email);
      });
      if (pending) return "blocked";
    } catch (error) {
      logError("klaviyo_erasure_job_unreadable", {
        error: error instanceof Error ? error.message : String(error),
      });
      return "blocked";
    }

    const claimed = await claimOutboxEntry(admin, entry.handle, "drain");
    if (claimed.outcome !== "claimed") return "skipped";
    const claimedEntry = {
      ...entry,
      state: claimed.state,
    };
    replaceEntry(entries, claimedEntry);
    await waitForDrainClaimPauseForTests();

    const historical =
      entry.payload.historical === true || heldTooLong(entry, Date.now());
    const result =
      claimedEntry.messageType === "profile_summary"
        ? await deliverSummary(admin, claimedEntry, contact.email)
        : await deliverEvent(
            admin,
            claimedEntry,
            contact.email,
            contact.locale,
            historical,
          );

    if (result.ok) {
      const written = await persistState(admin, entries, claimedEntry, {
        ...claimedEntry.state,
        status: "sent",
        lastError: null,
        sentAt: new Date().toISOString(),
        nextAttemptAt: null,
        claimedBy: null,
        claimedAt: null,
      });
      return written ? "continue" : "blocked";
    }
    if (!result.ok && result.skipped) {
      try {
        await releaseDrainClaim(admin, claimedEntry.handle);
      } catch (error) {
        logError("klaviyo_claim_release_failed", {
          error: error instanceof Error ? error.message : String(error),
          handle: claimedEntry.handle,
        });
      }
      return "skipped";
    }

    if (result.status === 429) {
      return settleRateLimit(admin, entries, claimedEntry, result);
    }

    logError("klaviyo_delivery_failed", { error: result.error });
    await settleFailure(admin, entries, claimedEntry, result.error);
    return "continue";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError("klaviyo_delivery_failed", { error: message });
    await settleFailure(admin, entries, entry, message);
    return "continue";
  }
}

async function drainPass(admin: AdminGraphqlClient): Promise<PassResult> {
  if (Date.now() < (await readQueueBackoffUntil(admin))) return "halt";
  const stored = await readStoredSettings(admin);
  const parsed = stored.parsed.absent
    ? parseSettingsDocument(null)
    : stored.parsed;
  const retention =
    parsed.klaviyoOutboxRetentionDays ??
    parseSettingsDocument(null).klaviyoOutboxRetentionDays ??
    7;
  try {
    await collectOrphanedClaimStates(admin);
  } catch (error) {
    logError("klaviyo_orphan_claim_scan_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  await sweepExpiredErasureTombstones(admin);
  let entries = await listOutboxEntries(admin);
  await retryDeletingRows(admin, entries);
  entries = await listOutboxEntries(admin);
  await sweepSent(admin, entries, retention);
  let scanned = await listConsistentOutbox(admin);
  entries = scanned.entries;
  await recoverAbandonedReservations(admin, entries);
  scanned = await listConsistentOutbox(admin);
  entries = scanned.entries;

  const pending = entries
    .filter((entry) => entry.state.status === "pending")
    .sort((left, right) => (comesBefore(left, right) ? -1 : 1));
  const blockedCustomers = new Set(
    [...scanned.unstable].map((id) => canonicalCustomerId(id)),
  );
  let progressed = false;

  for (const candidate of pending) {
    if (Date.now() < (await readQueueBackoffUntil(admin))) return "halt";
    const current =
      entries.find((entry) => entry.handle === candidate.handle) ?? candidate;
    if (blockedCustomers.has(customerKey(current))) continue;
    if (current.state.status !== "pending") continue;
    if (earlierPending(entries, current)) continue;
    if (unpublishedPredecessor(entries, current, scanned.openByCustomer)) {
      blockedCustomers.add(customerKey(current));
      continue;
    }
    const resolved = resolveMarketSettings(parsed, current.marketKey);
    if (!resolved.klaviyoEnabled || resolved.klaviyoDamaged) continue;
    if (
      current.state.nextAttemptAt &&
      Date.parse(current.state.nextAttemptAt) > Date.now()
    ) {
      continue;
    }

    const outcome = await settleRow(admin, entries, current);
    if (outcome === "rate_limited") return "halt";
    if (outcome === "blocked") {
      blockedCustomers.add(customerKey(current));
      continue;
    }
    if (outcome === "skipped") continue;
    progressed = true;
  }

  return progressed ? "progress" : "idle";
}

let drainRunning = false;

export async function drainKlaviyoOutbox(
  admin: AdminGraphqlClient,
): Promise<void> {
  if (drainRunning) return;
  drainRunning = true;
  try {
    if (!readKlaviyoEventsConfig()) return;
    for (;;) {
      const outcome = await drainPass(admin);
      if (outcome !== "progress") break;
    }
  } catch (error) {
    if (isDefinitionBlockedError(error)) {
      // The ensure already logged definition_blocked once. Entries stay
      // pending: nothing was sent, marked failed, or marked dead.
      return;
    }
    logError("klaviyo_drain_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    drainRunning = false;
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
  drainRunning = false;
  resetProcessQueueBackoffForTests();
}
