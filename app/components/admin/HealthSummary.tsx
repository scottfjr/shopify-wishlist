import type { HealthSummary } from "../../lib/health.server";

function ageLabel(ageMs: number | null): string {
  if (ageMs == null) return "none";
  return `${(ageMs / (60 * 60 * 1000)).toFixed(1)} hours`;
}

export function HealthSummaryView({
  summary,
  error,
}: {
  summary: HealthSummary | null;
  error: string | null;
}) {
  return (
    <s-section heading="Health summary">
      {error && <s-banner tone="critical">{error}</s-banner>}
      {summary && (
        <s-stack gap="base">
          <s-banner tone={summary.healthy ? "success" : "critical"}>
            {summary.healthy ? "Healthy" : `Fault: ${summary.faults.join(", ")}`}
          </s-banner>
          <s-paragraph>
            {summary.outbox.pending == null
              ? "Outbox unreadable"
              : `Pending ${summary.outbox.pending} · sent ${summary.outbox.sent} · dead ${summary.outbox.dead} · skipped ${summary.outbox.skipped}`}
          </s-paragraph>
          <s-paragraph>
            Oldest pending age:{" "}
            {summary.outbox.pending == null
              ? "unreadable"
              : ageLabel(summary.outbox.oldestPendingAgeMs)}
          </s-paragraph>
          <s-paragraph>
            Unmatched-market refusals observed by the server:{" "}
            {summary.unmatchedMarket == null
              ? "unknown"
              : summary.unmatchedMarket}
          </s-paragraph>
          <s-paragraph>
            Events that could not be queued:{" "}
            {summary.unqueuedKlaviyoEvents == null
              ? "unknown"
              : summary.unqueuedKlaviyoEvents}
          </s-paragraph>
          <s-paragraph>
            Damaged settings:{" "}
            {summary.damagedSettings == null
              ? "unknown"
              : summary.damagedSettings}
          </s-paragraph>
          <s-paragraph>
            Failed expiry runs:{" "}
            {summary.failedExpiryRuns == null
              ? "unknown"
              : summary.failedExpiryRuns}
          </s-paragraph>
          <s-paragraph>
            Failed import batches:{" "}
            {summary.failedImportBatches == null
              ? "unknown"
              : summary.failedImportBatches}
          </s-paragraph>
          <s-paragraph>
            Pending erasure jobs:{" "}
            {summary.pendingErasureJobs == null
              ? "unreadable"
              : summary.pendingErasureJobs.length}
          </s-paragraph>
          <s-paragraph>
            Unresolved creates in the last 24 hours (minimum):{" "}
            {summary.unresolvedCreates.count == null
              ? "unknown"
              : summary.unresolvedCreates.count}
            {summary.unresolvedCreates.lastOccurredAt
              ? ` · last ${summary.unresolvedCreates.lastOccurredAt}`
              : ""}
          </s-paragraph>
        </s-stack>
      )}
    </s-section>
  );
}
