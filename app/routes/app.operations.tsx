import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { listDataRequests, listErasureJobs, listExpiryOutcomes } from "../lib/privacy-records.server";
import { listChangeLog } from "../lib/change-log.server";
import { listAdminImportBatches } from "../lib/admin-operations.server";
import { PAGE_HEADINGS } from "../lib/admin-presentation";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    const [requests, jobs, outcomes, batches, entries] = await Promise.all([
      listDataRequests(admin),
      listErasureJobs(admin),
      listExpiryOutcomes(admin),
      listAdminImportBatches(admin),
      listChangeLog(admin),
    ]);
    const now = Date.now();
    return {
      requests,
      pendingJobs: jobs
        .filter((job) => job.status === "pending")
        .map((job) => ({
          handle: job.handle,
          receivedAt: job.receivedAt,
          ageMs: Math.max(0, now - Date.parse(job.receivedAt) || 0),
        })),
      outcomes,
      batches,
      entries,
      error: null,
    };
  } catch (error) {
    logError("admin_operations_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      requests: [],
      pendingJobs: [],
      outcomes: [],
      batches: [],
      entries: [],
      error: "Operations records could not be read. The failure was logged.",
    };
  }
};

function hours(ageMs: number): string {
  return `${(ageMs / (60 * 60 * 1000)).toFixed(1)} hours`;
}

export default function OperationsPage() {
  const data = useLoaderData<typeof loader>();
  return (
    <s-page heading={PAGE_HEADINGS.operations}>
      {data.error && <s-banner tone="critical">{data.error}</s-banner>}

      <s-section heading="Data requests" padding="none">
        <s-box padding="base">
          <s-paragraph>
            Data requests are recorded when Shopify sends customers/data_request.
            This app does not send the stored data anywhere. Each request is due
            30 days after receipt.
          </s-paragraph>
        </s-box>
        {data.requests.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>No data requests.</s-paragraph>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Received</s-table-header>
              <s-table-header>Due</s-table-header>
              <s-table-header>Match</s-table-header>
              <s-table-header>Customer</s-table-header>
              <s-table-header>Email</s-table-header>
              <s-table-header>Phone</s-table-header>
              <s-table-header>Categories</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.requests.map((entry) => (
                <s-table-row key={entry.id}>
                  <s-table-cell>{entry.receivedAt}</s-table-cell>
                  <s-table-cell>{entry.dueAt}</s-table-cell>
                  <s-table-cell>{entry.match}</s-table-cell>
                  <s-table-cell>{entry.customerId ?? "unknown"}</s-table-cell>
                  <s-table-cell>{entry.email ?? "none"}</s-table-cell>
                  <s-table-cell>{entry.phone ?? "none"}</s-table-cell>
                  <s-table-cell>
                    {entry.match === "not_determinable" ||
                    entry.match === "lookup_failed" ||
                    entry.categories.includes("not determinable")
                      ? "not determinable"
                      : entry.categories.length
                        ? entry.categories.join(", ")
                        : "none held"}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading="Pending deletions" padding="none">
        {data.pendingJobs.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>No pending erasure jobs.</s-paragraph>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Job</s-table-header>
              <s-table-header>Received</s-table-header>
              <s-table-header>Age</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.pendingJobs.map((job) => (
                <s-table-row key={job.handle}>
                  <s-table-cell>{job.handle}</s-table-cell>
                  <s-table-cell>{job.receivedAt}</s-table-cell>
                  <s-table-cell>{hours(job.ageMs)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading="Expiry runs" padding="none">
        {data.outcomes.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>No expiry runs recorded.</s-paragraph>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Occurred at</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Actor</s-table-header>
              <s-table-header>Error</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.outcomes.map((outcome) => (
                <s-table-row key={outcome.id}>
                  <s-table-cell>{outcome.occurredAt}</s-table-cell>
                  <s-table-cell>{outcome.status}</s-table-cell>
                  <s-table-cell>{outcome.actor}</s-table-cell>
                  <s-table-cell>{outcome.error ?? ""}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading="Import batches" padding="none">
        {data.batches.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>No import batches.</s-paragraph>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Batch</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Created</s-table-header>
              <s-table-header>Caller</s-table-header>
              <s-table-header>Items</s-table-header>
              <s-table-header>Validate only</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.batches.map((batch) => (
                <s-table-row key={batch.handle}>
                  <s-table-cell>{batch.handle}</s-table-cell>
                  <s-table-cell>{batch.status}</s-table-cell>
                  <s-table-cell>{batch.createdAt}</s-table-cell>
                  <s-table-cell>{batch.caller}</s-table-cell>
                  <s-table-cell>{batch.itemCount}</s-table-cell>
                  <s-table-cell>{batch.validateOnly ? "yes" : "no"}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading="Change log">
        <s-paragraph>
          Entries are append-only. This view is read-only and shows newest first.
        </s-paragraph>
        {data.entries.map((entry) => (
          <s-box
            key={entry.id}
            padding="base"
            borderWidth="base"
            borderRadius="base"
          >
            <s-paragraph>
              {entry.occurredAt} · {entry.actor} · {entry.summary}
            </s-paragraph>
            {entry.details && (
              <pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                {JSON.stringify(entry.details, null, 2)}
              </pre>
            )}
          </s-box>
        ))}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
