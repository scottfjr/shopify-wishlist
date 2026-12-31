import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authorizeScheduler } from "../lib/scheduler-auth.server";
import { adminFromOfflineShop } from "../lib/expiry.server";
import { processErasureJobs } from "../lib/erasure.server";

async function handle(request: Request): Promise<Response> {
  const auth = await authorizeScheduler(request);
  if (!auth.ok) return auth.response;
  const admin = await adminFromOfflineShop(auth.shop);
  if (!admin) {
    return Response.json({ error: "unknown_shop" }, { status: 404 });
  }
  const result = await processErasureJobs(admin, auth.shop);
  return Response.json(result);
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  if (request.method !== "POST") {
    return Response.json({ error: "method_not_allowed" }, { status: 405 });
  }
  return handle(request);
};
export const action = async ({ request }: ActionFunctionArgs) => handle(request);
