import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { dryRunExpiry, runExpiry } from "./expiry.server";
import { staffIdentity } from "./staff.server";
import { CHANGE_LOG_TYPE } from "./change-log.server";
import { isDefinitionBlockedError } from "./definition-create.server";
import { logError } from "./log.server";
import { EXPIRY_OUTCOME_TYPE } from "./privacy-records.server";

export async function handleAdminExpiryForm(
  args: ActionFunctionArgs,
  form: FormData,
) {
  const { admin, session, sessionToken } = await authenticate.admin(
    args.request,
  );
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
      const result = await runExpiry({
        shop: session.shop,
        admin,
        actor,
        previewId: String(form.get("previewId") ?? ""),
        requirePreview: true,
      });
      if ("alreadyRunning" in result) {
        return {
          ok: false as const,
          error: "An expiry run is already in progress.",
        };
      }
      if ("previewMismatch" in result) {
        return {
          ok: false as const,
          error: "Run expiry now and confirm the preview before starting a run.",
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
    if (
      isDefinitionBlockedError(error) &&
      (error.definitionType === EXPIRY_OUTCOME_TYPE ||
        error.definitionType === CHANGE_LOG_TYPE)
    ) {
      return {
        ok: false as const,
        error: `The expiry run did not start. ${error.message}`,
      };
    }
    return {
      ok: false as const,
      error:
        error instanceof Error ? error.message : "The expiry run failed.",
    };
  }
}

export async function handleAdminExpiryAction(args: ActionFunctionArgs) {
  const form = await args.request.formData();
  return handleAdminExpiryForm(args, form);
}
