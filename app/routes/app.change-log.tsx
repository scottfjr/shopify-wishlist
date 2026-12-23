import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { listChangeLog } from "../lib/change-log.server";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    return { entries: await listChangeLog(admin), error: null };
  } catch (error) {
    logError("admin_change_log_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      entries: [],
      error: "The change log could not be read. The failure was logged.",
    };
  }
};

export default function ChangeLogPage() {
  const { entries, error } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Change log">
      <s-paragraph>
        Entries are append-only. This view is read-only and shows newest first.
      </s-paragraph>
      {error && <s-banner tone="critical">{error}</s-banner>}
      {entries.map((entry) => (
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
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
