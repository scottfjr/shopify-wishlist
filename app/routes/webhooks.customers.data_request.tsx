import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleDataRequest } from "../lib/privacy.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, admin } = await authenticate.webhook(request);
  return handleDataRequest({ shop, payload, admin: admin ?? null });
};
