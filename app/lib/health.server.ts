import type { AdminGraphqlClient } from "./admin";
import { listOutboxEntries } from "./klaviyo-outbox.server";
import { listImportBatches } from "./import-records.server";
import { logError } from "./log.server";
import {
  listErasureJobs,
  listExpiryOutcomes,
} from "./privacy-records.server";
import { readUnmatchedMarketCount } from "./health-counters.server";
import {
  parseSettingsDocument,
  settingsAreDamaged,
} from "./settings-document";
import { readStoredSettings } from "./settings.server";

export const ERASURE_PENDING_FAULT_MS = 7 * 24 * 60 * 60 * 1000;

export type HealthSummary = {
  outbox: {
    pending: number;
    sent: number;
    dead: number;
    skipped: number;
    oldestPendingAgeMs: number | null;
  };
  unmatchedMarket: number | null;
  damagedSettings: boolean | null;
  failedExpiryRuns: number | null;
  failedImportBatches: number | null;
  pendingErasureJobs: Array<{ handle: string; ageMs: number }>;
  faults: string[];
  healthy: boolean;
};

function hoursSetting(parsed: ReturnType<typeof parseSettingsDocument>): number {
  if (parsed.damage.outboxPendingFaultHours) return 24;
  return parsed.outboxPendingFaultHours ?? 24;
}

export async function computeHealthSummary(
  admin: AdminGraphqlClient,
  nowMs = Date.now(),
): Promise<HealthSummary> {
  const faults: string[] = [];
  const entries = await listOutboxEntries(admin);
  const outbox = { pending: 0, sent: 0, dead: 0, skipped: 0, oldestPendingAgeMs: null as number | null };
  for (const entry of entries) {
    outbox[entry.state.status] += 1;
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
  if (outbox.dead > 0) faults.push("dead_outbox");

  let thresholdHours = 24;
  let damagedSettings: boolean | null = null;
  try {
    const stored = await readStoredSettings(admin);
    damagedSettings = settingsAreDamaged(stored.parsed.damage);
    thresholdHours = hoursSetting(stored.parsed);
    if (damagedSettings) faults.push("damaged_settings");
  } catch (error) {
    logError("health_settings_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    damagedSettings = null;
  }

  if (
    outbox.oldestPendingAgeMs != null &&
    outbox.oldestPendingAgeMs > thresholdHours * 60 * 60 * 1000
  ) {
    faults.push("stale_pending_outbox");
  }

  const unmatchedMarket = await readUnmatchedMarketCount(admin);

  let failedExpiryRuns: number | null = null;
  try {
    const outcomes = await listExpiryOutcomes(admin);
    failedExpiryRuns = outcomes.filter(
      (outcome) => outcome.status === "failed" || outcome.status === "incomplete",
    ).length;
    if (failedExpiryRuns > 0) faults.push("failed_expiry");
  } catch (error) {
    logError("health_expiry_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  let failedImportBatches: number | null = null;
  try {
    const batches = await listImportBatches(admin);
    failedImportBatches = batches.filter((batch) => batch.status === "failed").length;
    if (failedImportBatches > 0) faults.push("failed_import");
  } catch (error) {
    logError("health_import_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const pendingErasureJobs: Array<{ handle: string; ageMs: number }> = [];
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
    logError("health_erasure_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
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
      pendingErasureJobs: pendingErasureJobs.length,
    });
  }

  return {
    outbox,
    unmatchedMarket,
    damagedSettings,
    failedExpiryRuns,
    failedImportBatches,
    pendingErasureJobs,
    faults: uniqueFaults,
    healthy: uniqueFaults.length === 0,
  };
}
