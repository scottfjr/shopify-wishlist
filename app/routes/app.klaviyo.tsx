import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { klaviyoApiKey } from "../lib/klaviyo-config.server";
import { computeHealthSummary } from "../lib/health.server";
import { readStoredSettings } from "../lib/settings.server";
import {
  resolveMarketSettings,
  resolvedKlaviyoListId,
} from "../lib/settings-document";
import {
  PAGE_HEADINGS,
  klaviyoConfiguredState,
} from "../lib/admin-presentation";
import { logError } from "../lib/log.server";

function ageLabel(ageMs: number | null): string {
  if (ageMs == null) return "none";
  return `${(ageMs / (60 * 60 * 1000)).toFixed(1)} hours`;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const stored = await readStoredSettings(admin);
  const apiKeyPresent = Boolean(klaviyoApiKey());
  const enabled = resolveMarketSettings(stored.parsed, "").klaviyoEnabled;
  const listId = resolvedKlaviyoListId(stored.parsed);
  let delivery = null;
  let error: string | null = null;
  try {
    const summary = await computeHealthSummary(admin);
    delivery = summary.outbox;
  } catch (err) {
    logError("admin_klaviyo_failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    error = "Klaviyo delivery status could not be read. The failure was logged.";
  }
  return {
    configured: klaviyoConfiguredState({
      apiKeyPresent,
      enabled,
      listIdPresent: Boolean(listId),
    }),
    apiKeyPresent,
    enabled,
    listIdPresent: Boolean(listId),
    delivery,
    error,
  };
};

export default function KlaviyoPage() {
  const data = useLoaderData<typeof loader>();
  return (
    <s-page heading={PAGE_HEADINGS.klaviyo}>
      {data.error && <s-banner tone="critical">{data.error}</s-banner>}
      <s-section heading="Configuration">
        <s-paragraph>Status: {data.configured}</s-paragraph>
        <s-paragraph>
          API key: {data.apiKeyPresent ? "present" : "missing"}
        </s-paragraph>
        <s-paragraph>
          Integration setting: {data.enabled ? "on" : "off"}
        </s-paragraph>
        <s-paragraph>
          List ID: {data.listIdPresent ? "present" : "missing"}
        </s-paragraph>
      </s-section>
      <s-section heading="Delivery status">
        {data.delivery ? (
          <>
            <s-paragraph>
              {data.delivery.pending == null
                ? "Outbox unreadable"
                : `Pending ${data.delivery.pending} · sent ${data.delivery.sent} · dead ${data.delivery.dead} · skipped ${data.delivery.skipped}`}
            </s-paragraph>
            <s-paragraph>
              Oldest pending age:{" "}
              {data.delivery.pending == null
                ? "unreadable"
                : ageLabel(data.delivery.oldestPendingAgeMs)}
            </s-paragraph>
          </>
        ) : (
          <s-paragraph>Delivery status is unavailable.</s-paragraph>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
