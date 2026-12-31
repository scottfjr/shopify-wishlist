import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleShopRedact } from "../lib/privacy.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  return handleShopRedact({
    shop,
    topic,
    payload,
    admin: admin ?? null,
    deleteSessions: async (domain) => {
      await db.session.deleteMany({ where: { shop: domain } });
    },
  });
};
