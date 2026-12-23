import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import {
  consumeExpiryPreview,
  dryRunExpiry,
  runExpiry,
} from "../lib/expiry.server";
import { readStoredSettings } from "../lib/settings.server";
import { staffIdentity } from "../lib/staff.server";
import { logError } from "../lib/log.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return { ready: true };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, sessionToken } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const actor = staffIdentity(sessionToken);
  if (!actor) {
    return {
      ok: false as const,
      error: "This session has no staff identity, so expiry cannot be run.",
    };
  }

  try {
    if (intent === "dry-run") {
      const preview = await dryRunExpiry(admin, {
        shop: session.shop,
        actor,
      });
      return { ok: true as const, preview };
    }
    if (intent === "run") {
      const stored = await readStoredSettings(admin);
      if (!consumeExpiryPreview(session.shop, actor, stored.compareDigest)) {
        return {
          ok: false as const,
          error: "Run expiry now and confirm the preview before starting a run.",
        };
      }
      const result = await runExpiry({
        shop: session.shop,
        admin,
        actor,
      });
      if ("alreadyRunning" in result) {
        return {
          ok: false as const,
          error: "An expiry run is already in progress.",
        };
      }
      if ("incomplete" in result) {
        return {
          ok: false as const,
          error: "The expiry read did not complete. No counts were recorded.",
        };
      }
      return { ok: true as const, report: result };
    }
    return { ok: false as const, error: "Unknown expiry action." };
  } catch (error) {
    logError("admin_expiry_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false as const,
      error:
        error instanceof Error ? error.message : "The expiry run failed.",
    };
  }
};

export default function ExpiryPage() {
  useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const preview =
    actionData && actionData.ok && "preview" in actionData
      ? actionData.preview
      : null;
  const report =
    actionData && actionData.ok && "report" in actionData
      ? actionData.report
      : null;

  return (
    <s-page heading="Expiry">
      <s-paragraph>
        An expiry run removes signed-in items that have outlived the retention
        setting for their market. Imported items are measured from their import
        date. The report holds counts only.
      </s-paragraph>
      {actionData?.ok === false && (
        <s-banner tone="critical">{actionData.error}</s-banner>
      )}
      {report && (
        <s-banner tone="success">
          Scanned {report.customersScanned} customers, removed{" "}
          {report.itemsRemoved} items, skipped {report.listsSkipped} lists.
        </s-banner>
      )}
      {!preview && (
        <Form method="post">
          <input type="hidden" name="intent" value="dry-run" />
          <s-button type="submit">Run expiry now</s-button>
        </Form>
      )}
      {preview && (
        <s-section heading="Confirm expiry run">
          <s-paragraph>
            This run would affect {preview.customersAffected} customers and{" "}
            {preview.itemsAffected} items.
          </s-paragraph>
          <Form method="post">
            <input type="hidden" name="intent" value="run" />
            <s-button type="submit">Confirm run</s-button>
          </Form>
          <Form method="get">
            <s-button type="submit">Abandon</s-button>
          </Form>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
