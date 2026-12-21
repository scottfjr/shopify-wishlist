import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { isDevPingEnabled } from "../lib/proxy-auth.server";
import {
  adminFromShop,
  handleSeedRequest,
} from "../lib/saved-items-proxy.server";
import { logError } from "../lib/log.server";

async function seed(request: Request) {
  if (!isDevPingEnabled()) {
    return new Response("Not found", { status: 404 });
  }

  try {
    return await handleSeedRequest(
      request,
      process.env.SHOPIFY_API_SECRET,
      adminFromShop,
    );
  } catch (error) {
    logError("proxy_seed_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return Response.json({ error: "server_error" }, { status: 500 });
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => seed(request);

export const action = async ({ request }: ActionFunctionArgs) => seed(request);
