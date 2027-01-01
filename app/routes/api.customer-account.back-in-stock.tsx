import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  readAccountBlock,
  setAccountAlerts,
} from "../lib/back-in-stock-account.server";
import { authenticateCustomerAccount } from "../lib/customer-account-auth.server";
import { logError } from "../lib/log.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  // Preflight carries no session token. authenticate.public.customerAccount
  // answers OPTIONS with CORS headers and does not treat the call as verified.
  if (request.method === "OPTIONS") {
    await authenticate.public.customerAccount(request);
    return new Response(null, { status: 204 });
  }
  const session = await authenticateCustomerAccount(request);
  if (session instanceof Response) return session;
  try {
    const language = new URL(request.url).searchParams.get("language");
    const payload = await readAccountBlock(
      session.admin,
      session.customerId,
      language,
    );
    return session.cors(Response.json(payload));
  } catch (error) {
    logError("back_in_stock_account_read_failed", {
      customerId: session.customerId,
      error: error instanceof Error ? error.message : String(error),
    });
    return session.cors(
      Response.json({ error: "unavailable" }, { status: 503 }),
    );
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method === "OPTIONS") {
    await authenticate.public.customerAccount(request);
    return new Response(null, { status: 204 });
  }
  const session = await authenticateCustomerAccount(request);
  if (session instanceof Response) return session;
  try {
    const body = (await request.json()) as {
      marketKey?: unknown;
      alerts?: unknown;
    };
    if (typeof body.marketKey !== "string" || (body.alerts !== true && body.alerts !== false)) {
      return session.cors(
        Response.json({ error: "invalid_request" }, { status: 400 }),
      );
    }
    await setAccountAlerts({
      admin: session.admin,
      customerId: session.customerId,
      marketKey: body.marketKey,
      alerts: body.alerts,
    });
    const language = new URL(request.url).searchParams.get("language");
    const payload = await readAccountBlock(
      session.admin,
      session.customerId,
      language,
    );
    return session.cors(Response.json(payload));
  } catch (error) {
    logError("back_in_stock_account_write_failed", {
      customerId: session.customerId,
      error: error instanceof Error ? error.message : String(error),
    });
    return session.cors(
      Response.json({ error: "unavailable" }, { status: 503 }),
    );
  }
};
