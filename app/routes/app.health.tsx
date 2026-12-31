import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { computeHealthSummary } from "../lib/health.server";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    return { summary: await computeHealthSummary(admin), error: null };
  } catch (error) {
    logError("admin_health_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      summary: null,
      error: "The health summary could not be read. The failure was logged.",
    };
  }
};

function ageLabel(ageMs: number | null): string {
  if (ageMs == null) return "none";
  return `${(ageMs / (60 * 60 * 1000)).toFixed(1)} hours`;
}

export default function HealthPage() {
  const { summary, error } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Health">
      {error && <s-banner tone="critical">{error}</s-banner>}
      {summary && (
        <>
          <s-banner tone={summary.healthy ? "success" : "critical"}>
            {summary.healthy ? "Healthy" : `Fault: ${summary.faults.join(", ")}`}
          </s-banner>
          <s-section heading="Klaviyo outbox">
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
          </s-section>
          <s-section heading="Counts">
            <s-paragraph>
              Unmatched-market refusals observed by the server:{" "}
              {summary.unmatchedMarket == null
                ? "unknown"
                : summary.unmatchedMarket}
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
          </s-section>
        </>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
