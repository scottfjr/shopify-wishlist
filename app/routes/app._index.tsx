import { useEffect } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { ensureDefaultSettings } from "../lib/settings.server";
import { syncMarketKeys } from "../lib/market-keys.server";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    const settings = await ensureDefaultSettings(admin);
    return { settings: settings.settings, settingsCreated: settings.created };
  } catch (error) {
    logError("admin_home_settings_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { settings: null, settingsCreated: false };
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    const result = await syncMarketKeys(admin);
    return { ok: true as const, result };
  } catch (error) {
    logError("admin_sync_markets_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Sync markets failed",
    };
  }
};

export default function Index() {
  const { settings, settingsCreated } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const isSyncing =
    ["loading", "submitting"].includes(fetcher.state) &&
    fetcher.formMethod === "POST";

  useEffect(() => {
    if (fetcher.data?.ok) {
      shopify.toast.show("Markets synced");
    }
  }, [fetcher.data, shopify]);

  return (
    <s-page heading="Saved items">
      <s-button
        slot="primary-action"
        onClick={() => fetcher.submit({}, { method: "POST" })}
        {...(isSyncing ? { loading: true } : {})}
      >
        Sync markets
      </s-button>

      <s-section heading="Market saved-items keys">
        <s-paragraph>
          Each market needs an app-owned saved-items key. Sync markets lists
          markets and creates a key on any market that does not have one.
          Re-running sync leaves existing keys unchanged.
        </s-paragraph>
        <s-button
          onClick={() => fetcher.submit({}, { method: "POST" })}
          {...(isSyncing ? { loading: true } : {})}
        >
          Sync markets
        </s-button>
        {fetcher.data?.ok === false && (
          <s-paragraph>{fetcher.data.error}</s-paragraph>
        )}
        {fetcher.data?.ok && (
          <s-box
            padding="base"
            borderWidth="base"
            borderRadius="base"
            background="subdued"
          >
            <pre
              style={{
                margin: 0,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              <code>{JSON.stringify(fetcher.data.result, null, 2)}</code>
            </pre>
          </s-box>
        )}
      </s-section>

      <s-section heading="Settings document">
        {settings ? (
          <s-paragraph>
            Launch limit {settings.savedItemsLimit}, system max{" "}
            {settings.systemMax}
            {settingsCreated ? " (defaults written on this load)" : ""}.
          </s-paragraph>
        ) : (
          <s-paragraph>
            Settings could not be read. The failure was logged.
          </s-paragraph>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
