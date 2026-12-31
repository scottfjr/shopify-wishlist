import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleShopRedact } from "../lib/privacy.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, admin } = await authenticate.webhook(request);
  return handleShopRedact({
    shop,
    payload,
    admin: admin ?? null,
    deleteSessions: async (domain) => {
      await db.session.deleteMany({ where: { shop: domain } });
    },
  });
};
