import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleDataRequest } from "../lib/privacy.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  return handleDataRequest({ shop, topic, payload, admin: admin ?? null });
};
