import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { loadOperationsPage, type IsolatedSet } from "../lib/admin-operations.server";
import { PAGE_HEADINGS } from "../lib/admin-presentation";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  return loadOperationsPage(admin);
};

function hours(ageMs: number): string {
  return `${(ageMs / (60 * 60 * 1000)).toFixed(1)} hours`;
}

function emptyOrUnreadable<T>(
  set: IsolatedSet<T>,
  empty: string,
  unreadable: string,
) {
  if (set.status === "unreadable") return unreadable;
  if (set.records.length === 0) return empty;
  return null;
}

export default function OperationsPage() {
  const data = useLoaderData<typeof loader>();
  const requestsMessage = emptyOrUnreadable(
    data.requests,
    "No data requests.",
    "Data requests could not be read.",
  );
  const jobsMessage = emptyOrUnreadable(
    data.pendingJobs,
    "No pending erasure jobs.",
    "Pending deletions could not be read.",
  );
  const outcomesMessage = emptyOrUnreadable(
    data.outcomes,
    "No expiry runs recorded.",
    "Expiry runs could not be read.",
  );
  const batchesMessage = emptyOrUnreadable(
    data.batches,
    "No import batches.",
    "Import batches could not be read.",
  );
  const entriesMessage = emptyOrUnreadable(
    data.entries,
    "No change log entries.",
    "The change log could not be read.",
  );
  return (
    <s-page heading={PAGE_HEADINGS.operations}>
      <s-section heading="Data requests" padding="none">
        <s-box padding="base">
          <s-paragraph>
            Data requests are recorded when Shopify sends customers/data_request.
            This app does not send the stored data anywhere. Each request is due
            30 days after receipt.
          </s-paragraph>
        </s-box>
        {requestsMessage ? (
          <s-box padding="base">
            <s-paragraph>{requestsMessage}</s-paragraph>
          </s-box>
        ) : data.requests.status === "ok" ? (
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
              {data.requests.records.map((entry) => (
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
        ) : null}
      </s-section>

      <s-section heading="Pending deletions" padding="none">
        {jobsMessage ? (
          <s-box padding="base">
            <s-paragraph>{jobsMessage}</s-paragraph>
          </s-box>
        ) : data.pendingJobs.status === "ok" ? (
          <s-table>
            <s-table-header-row>
              <s-table-header>Job</s-table-header>
              <s-table-header>Received</s-table-header>
              <s-table-header>Age</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.pendingJobs.records.map((job) => (
                <s-table-row key={job.handle}>
                  <s-table-cell>{job.handle}</s-table-cell>
                  <s-table-cell>{job.receivedAt}</s-table-cell>
                  <s-table-cell>{hours(job.ageMs)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : null}
      </s-section>

      <s-section heading="Expiry runs" padding="none">
        {outcomesMessage ? (
          <s-box padding="base">
            <s-paragraph>{outcomesMessage}</s-paragraph>
          </s-box>
        ) : data.outcomes.status === "ok" ? (
          <s-table>
            <s-table-header-row>
              <s-table-header>Occurred at</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Actor</s-table-header>
              <s-table-header>Error</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.outcomes.records.map((outcome) => (
                <s-table-row key={outcome.id}>
                  <s-table-cell>{outcome.occurredAt}</s-table-cell>
                  <s-table-cell>{outcome.status}</s-table-cell>
                  <s-table-cell>{outcome.actor}</s-table-cell>
                  <s-table-cell>{outcome.error ?? ""}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : null}
      </s-section>

      <s-section heading="Import batches" padding="none">
        {batchesMessage ? (
          <s-box padding="base">
            <s-paragraph>{batchesMessage}</s-paragraph>
          </s-box>
        ) : data.batches.status === "ok" ? (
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
              {data.batches.records.map((batch) => (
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
        ) : null}
      </s-section>

      <s-section heading="Change log">
        <s-paragraph>
          Entries are append-only. This view is read-only and shows newest first.
        </s-paragraph>
        {entriesMessage ? (
          <s-paragraph>{entriesMessage}</s-paragraph>
        ) : data.entries.status === "ok" ? (
          data.entries.records.map((entry) => (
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
          ))
        ) : null}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
