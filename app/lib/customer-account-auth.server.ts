import { authenticate, unauthenticated } from "../shopify.server";
import type { AdminGraphqlClient } from "./admin";
import { adminIssuedToken } from "./customer-account-token";

export { adminIssuedToken };

export type CustomerAccountSession = {
  cors: (response: Response) => Response;
  shop: string;
  customerId: string;
  admin: AdminGraphqlClient;
};

function shopFromDest(dest: string): string {
  return dest.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

function customerIdFromSub(sub: string | undefined): string | null {
  if (!sub) return null;
  const id = sub.replace("gid://shopify/Customer/", "");
  return /^\d+$/.test(id) ? id : null;
}

export async function authenticateCustomerAccount(
  request: Request,
): Promise<CustomerAccountSession | Response> {
  const { cors, sessionToken } =
    await authenticate.public.customerAccount(request);
  if (adminIssuedToken(sessionToken.iss)) {
    return cors(Response.json({ error: "unauthorized" }, { status: 401 }));
  }
  const customerId = customerIdFromSub(
    typeof sessionToken.sub === "string" ? sessionToken.sub : undefined,
  );
  const dest = typeof sessionToken.dest === "string" ? sessionToken.dest : "";
  if (!customerId || !dest) {
    return cors(Response.json({ error: "unauthorized" }, { status: 401 }));
  }
  const shop = shopFromDest(dest);
  const { admin } = await unauthenticated.admin(shop);
  return { cors, shop, customerId, admin };
}
