import type { AdminGraphqlClient } from "./admin";
import { listOutboxEntries } from "./klaviyo-outbox.server";
import { listImportBatchStateIndex } from "./import-records.server";
import { logError } from "./log.server";
import {
  ensureDataRequestDefinition,
  listErasureJobs,
  listExpiryOutcomes,
} from "./privacy-records.server";
import {
  readUnmatchedMarketCount,
  readUnqueuedKlaviyoCount,
  readUnresolvedCreates,
} from "./health-counters.server";
import {
  ERASURE_TOMBSTONE_SECRET_FAULT,
  ensureErasureTombstoneDefinition,
  erasureTombstoneSecretConfigured,
  sweepExpiredErasureTombstones,
} from "./erasure-tombstone.server";
import {
  parseSettingsDocument,
  settingsDamageCount,
} from "./settings-document";
import {
  ensureSettingsDefinition,
  readStoredSettings,
} from "./settings.server";
import { ensureMarketKeyDefinition } from "./market-keys.server";
import {
  blockedFaultCode,
  isDefinitionBlockedError,
} from "./definition-create.server";

export const ERASURE_PENDING_FAULT_MS = 7 * 24 * 60 * 60 * 1000;

export type HealthSummary = {
  outbox: {
    pending: number | null;
    sent: number | null;
    dead: number | null;
    skipped: number | null;
    oldestPendingAgeMs: number | null;
  };
  unmatchedMarket: number | null;
  unqueuedKlaviyoEvents: number | null;
  damagedSettings: number | null;
  failedExpiryRuns: number | null;
  failedImportBatches: number | null;
  pendingErasureJobs: Array<{ handle: string; ageMs: number }> | null;
  unresolvedCreates: {
    count: number | null;
    lastOccurredAt: string | null;
    minimum: true;
  };
  faults: string[];
  healthy: boolean;
};

function hoursSetting(parsed: ReturnType<typeof parseSettingsDocument>): number {
  if (parsed.damage.outboxPendingFaultHours) return 24;
  return parsed.outboxPendingFaultHours ?? 24;
}

function recordSectionFailure(
  error: unknown,
  faults: string[],
  unknownCode: string,
  logName: string,
): void {
  if (isDefinitionBlockedError(error)) {
    const blocked = blockedFaultCode(error.definitionType);
    if (blocked) faults.push(blocked);
    return;
  }
  logError(logName, {
    error: error instanceof Error ? error.message : String(error),
  });
  faults.push(unknownCode);
}

async function probeDefinition(
  ensure: () => Promise<void>,
  faults: string[],
  unknownCode: string,
  logName: string,
): Promise<void> {
  try {
    await ensure();
  } catch (error) {
    recordSectionFailure(error, faults, unknownCode, logName);
  }
}

export async function computeHealthSummary(
  admin: AdminGraphqlClient,
  nowMs = Date.now(),
): Promise<HealthSummary> {
  const faults: string[] = [];
  const outbox = {
    pending: null as number | null,
    sent: null as number | null,
    dead: null as number | null,
    skipped: null as number | null,
    oldestPendingAgeMs: null as number | null,
  };
  try {
    const entries = await listOutboxEntries(admin);
    outbox.pending = 0;
    outbox.sent = 0;
    outbox.dead = 0;
    outbox.skipped = 0;
    for (const entry of entries) {
      if (
        entry.state.status !== "pending" &&
        entry.state.status !== "sent" &&
        entry.state.status !== "dead" &&
        entry.state.status !== "skipped"
      ) {
        continue;
      }
      outbox[entry.state.status] = (outbox[entry.state.status] ?? 0) + 1;
      if (entry.state.status === "pending") {
        const age = nowMs - Date.parse(entry.enqueuedAt);
        if (Number.isFinite(age)) {
          outbox.oldestPendingAgeMs =
            outbox.oldestPendingAgeMs == null
              ? age
              : Math.max(outbox.oldestPendingAgeMs, age);
        }
      }
    }
    if ((outbox.dead ?? 0) > 0) faults.push("dead_outbox");
  } catch (error) {
    recordSectionFailure(
      error,
      faults,
      "unknown_outbox",
      "health_outbox_unreadable",
    );
  }

  let thresholdHours = 24;
  let damagedSettings: number | null = null;
  try {
    const stored = await readStoredSettings(admin);
    damagedSettings = settingsDamageCount(stored.parsed.damage);
    thresholdHours = hoursSetting(stored.parsed);
    if (damagedSettings > 0) faults.push("damaged_settings");
  } catch (error) {
    logError("health_settings_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    damagedSettings = null;
    faults.push("unknown_settings");
  }
  try {
    await ensureSettingsDefinition(admin);
  } catch (error) {
    if (isDefinitionBlockedError(error)) {
      // A readable document does not confirm the damage count while the
      // settings definition itself is blocked.
      damagedSettings = null;
    }
    recordSectionFailure(
      error,
      faults,
      "unknown_settings",
      "health_settings_definition_unreadable",
    );
  }

  if (
    outbox.oldestPendingAgeMs != null &&
    outbox.oldestPendingAgeMs > thresholdHours * 60 * 60 * 1000
  ) {
    faults.push("stale_pending_outbox");
  }

  const unmatchedMarket = await readUnmatchedMarketCount(admin);
  if (unmatchedMarket == null) faults.push("unknown_unmatched_market");

  const unqueuedKlaviyoEvents = await readUnqueuedKlaviyoCount(admin);
  const unresolved = await readUnresolvedCreates(admin, nowMs);
  const unresolvedCreates = {
    count: unresolved?.count ?? null,
    lastOccurredAt: unresolved?.lastOccurredAt ?? null,
    minimum: true as const,
  };

  if (!erasureTombstoneSecretConfigured()) {
    faults.push(ERASURE_TOMBSTONE_SECRET_FAULT);
  }
  await sweepExpiredErasureTombstones(admin);
  await probeDefinition(
    () => ensureErasureTombstoneDefinition(admin),
    faults,
    "unknown_erasure_tombstone",
    "health_erasure_tombstone_unreadable",
  );

  await probeDefinition(
    () => ensureMarketKeyDefinition(admin),
    faults,
    "unknown_market_keys",
    "health_market_keys_unreadable",
  );

  await probeDefinition(
    () => ensureDataRequestDefinition(admin),
    faults,
    "unknown_data_request",
    "health_data_request_unreadable",
  );

  let failedExpiryRuns: number | null = null;
  try {
    const outcomes = await listExpiryOutcomes(admin);
    failedExpiryRuns = outcomes.filter(
      (outcome) => outcome.status === "failed" || outcome.status === "incomplete",
    ).length;
    if (failedExpiryRuns > 0) faults.push("failed_expiry");
  } catch (error) {
    recordSectionFailure(
      error,
      faults,
      "unknown_expiry",
      "health_expiry_unreadable",
    );
  }

  let failedImportBatches: number | null = null;
  try {
    const index = await listImportBatchStateIndex(admin);
    failedImportBatches = [...index.values()].filter(
      (batch) => batch.status === "failed" && batch.marker !== "abandoned",
    ).length;
    if (failedImportBatches > 0) faults.push("failed_import");
  } catch (error) {
    recordSectionFailure(
      error,
      faults,
      "unknown_import",
      "health_import_unreadable",
    );
  }

  let pendingErasureJobs: Array<{ handle: string; ageMs: number }> | null = [];
  try {
    const jobs = await listErasureJobs(admin);
    for (const job of jobs) {
      if (job.status !== "pending") continue;
      const ageMs = nowMs - Date.parse(job.receivedAt);
      pendingErasureJobs.push({
        handle: job.handle,
        ageMs: Number.isFinite(ageMs) ? ageMs : 0,
      });
      if (Number.isFinite(ageMs) && ageMs > ERASURE_PENDING_FAULT_MS) {
        faults.push("stale_erasure_job");
      }
    }
  } catch (error) {
    recordSectionFailure(
      error,
      faults,
      "unknown_erasure",
      "health_erasure_unreadable",
    );
    pendingErasureJobs = null;
  }

  const uniqueFaults = [...new Set(faults)];
  if (uniqueFaults.length) {
    logError("health_fault", {
      faults: uniqueFaults,
      dead: outbox.dead,
      pending: outbox.pending,
      skipped: outbox.skipped,
      failedExpiryRuns,
      failedImportBatches,
      pendingErasureJobs: pendingErasureJobs?.length ?? null,
    });
  }

  return {
    outbox,
    unmatchedMarket,
    unqueuedKlaviyoEvents,
    damagedSettings,
    failedExpiryRuns,
    failedImportBatches,
    pendingErasureJobs,
    unresolvedCreates,
    faults: uniqueFaults,
    healthy: uniqueFaults.length === 0,
  };
}
