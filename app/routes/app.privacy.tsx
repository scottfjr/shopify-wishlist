import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { listDataRequests, listErasureJobs } from "../lib/privacy-records.server";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    const [requests, jobs] = await Promise.all([
      listDataRequests(admin),
      listErasureJobs(admin),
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
      error: null,
    };
  } catch (error) {
    logError("admin_privacy_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      requests: [],
      pendingJobs: [],
      error: "Privacy records could not be read. The failure was logged.",
    };
  }
};

function hours(ageMs: number): string {
  const value = ageMs / (60 * 60 * 1000);
  return `${value.toFixed(1)} hours`;
}

export default function PrivacyPage() {
  const { requests, pendingJobs, error } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Privacy">
      <s-paragraph>
        Data requests are recorded when Shopify sends customers/data_request.
        This app does not send the stored data anywhere. Each request is due 30
        days after receipt.
      </s-paragraph>
      {error && <s-banner tone="critical">{error}</s-banner>}
      <s-section heading="Data requests">
        {requests.length === 0 && <s-paragraph>No data requests.</s-paragraph>}
        {requests.map((entry) => (
          <s-box
            key={entry.id}
            padding="base"
            borderWidth="base"
            borderRadius="base"
          >
            <s-paragraph>
              Received {entry.receivedAt} · due {entry.dueAt} · match{" "}
              {entry.match}
            </s-paragraph>
            <s-paragraph>
              Customer {entry.customerId ?? "unknown"} · email{" "}
              {entry.email ?? "none"} · phone {entry.phone ?? "none"}
            </s-paragraph>
            <s-paragraph>
              Categories:{" "}
              {entry.match === "not_determinable" ||
              entry.match === "lookup_failed" ||
              entry.categories.includes("not determinable")
                ? "not determinable"
                : entry.categories.length
                  ? entry.categories.join(", ")
                  : "none held"}
            </s-paragraph>
          </s-box>
        ))}
      </s-section>
      <s-section heading="Pending erasure jobs">
        {pendingJobs.length === 0 && (
          <s-paragraph>No pending erasure jobs.</s-paragraph>
        )}
        {pendingJobs.map((job) => (
          <s-paragraph key={job.handle}>
            {job.handle} · received {job.receivedAt} · age {hours(job.ageMs)}
          </s-paragraph>
        ))}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
