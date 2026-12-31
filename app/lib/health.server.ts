import type { AdminGraphqlClient } from "./admin";
import { listOutboxEntries } from "./klaviyo-outbox.server";
import { listImportBatchStateIndex } from "./import-records.server";
import { logError } from "./log.server";
import {
  listErasureJobs,
  listExpiryOutcomes,
} from "./privacy-records.server";
import { readUnmatchedMarketCount } from "./health-counters.server";
import {
  parseSettingsDocument,
  settingsDamageCount,
} from "./settings-document";
import { readStoredSettings } from "./settings.server";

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
  damagedSettings: number | null;
  failedExpiryRuns: number | null;
  failedImportBatches: number | null;
  pendingErasureJobs: Array<{ handle: string; ageMs: number }> | null;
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
    logError("health_outbox_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    faults.push("unknown_outbox");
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

  if (
    outbox.oldestPendingAgeMs != null &&
    outbox.oldestPendingAgeMs > thresholdHours * 60 * 60 * 1000
  ) {
    faults.push("stale_pending_outbox");
  }

  const unmatchedMarket = await readUnmatchedMarketCount(admin);
  if (unmatchedMarket == null) faults.push("unknown_unmatched_market");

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
    faults.push("unknown_expiry");
  }

  let failedImportBatches: number | null = null;
  try {
    const index = await listImportBatchStateIndex(admin);
    failedImportBatches = [...index.values()].filter(
      (batch) => batch.status === "failed" && batch.marker !== "abandoned",
    ).length;
    if (failedImportBatches > 0) faults.push("failed_import");
  } catch (error) {
    logError("health_import_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    faults.push("unknown_import");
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
    logError("health_erasure_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    pendingErasureJobs = null;
    faults.push("unknown_erasure");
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
    damagedSettings,
    failedExpiryRuns,
    failedImportBatches,
    pendingErasureJobs,
    faults: uniqueFaults,
    healthy: uniqueFaults.length === 0,
  };
}
