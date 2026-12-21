import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  handlePingRequest,
  isDevPingEnabled,
} from "../lib/proxy-auth.server";
import { logError } from "../lib/log.server";

async function ping(request: Request) {
  if (!isDevPingEnabled()) {
    return new Response("Not found", { status: 404 });
  }

  try {
    return await handlePingRequest(request, process.env.SHOPIFY_API_SECRET);
  } catch (error) {
    logError("proxy_ping_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return Response.json({ error: "server_error" }, { status: 500 });
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => ping(request);

export const action = async ({ request }: ActionFunctionArgs) => ping(request);
