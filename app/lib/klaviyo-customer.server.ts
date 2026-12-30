import {
  adminJson,
  shopifyErrorMessage,
  type AdminGraphqlClient,
} from "./admin";
import { customerGid } from "./saved-items.server";

const CUSTOMER_CONTACT_QUERY = `#graphql
  query SavedItemsCustomerContact($id: ID!) {
    customer(id: $id) {
      id
      locale
      defaultEmailAddress {
        emailAddress
      }
    }
  }
`;

export type CustomerContact =
  | { ok: true; email: string | null; locale: string | null }
  | { ok: false; fault: "level2" | "read"; error: string };

function looksLikeLevel2Fault(message: string): boolean {
  const text = message.toLowerCase();
  return (
    text.includes("protected customer data") ||
    text.includes("not approved to access") ||
    text.includes("access denied") ||
    text.includes("level 2")
  );
}

export async function readCustomerContact(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<CustomerContact> {
  try {
    const data = await adminJson<{
      customer: {
        id: string;
        locale: string | null;
        defaultEmailAddress: { emailAddress: string | null } | null;
      } | null;
    }>(admin, CUSTOMER_CONTACT_QUERY, { id: customerGid(customerId) });
    if (!data.customer) {
      return { ok: false, fault: "read", error: "customer was not found" };
    }
    const email = data.customer.defaultEmailAddress?.emailAddress?.trim() || null;
    const locale = data.customer.locale?.trim() || null;
    return { ok: true, email, locale };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      fault: looksLikeLevel2Fault(message) ? "level2" : "read",
      error: message,
    };
  }
}

export function contactErrorMessage(errors: unknown): string {
  return shopifyErrorMessage(errors) ?? String(errors);
}
