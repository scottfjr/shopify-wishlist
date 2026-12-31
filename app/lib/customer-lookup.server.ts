import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";

const CUSTOMERS_BY_EMAIL = `#graphql
  query CustomersByExactEmail($query: String!) {
    customers(first: 2, query: $query) {
      nodes {
        id
        defaultEmailAddress { emailAddress }
      }
    }
  }
`;

export async function lookupCustomerIdByEmail(
  admin: AdminGraphqlClient,
  email: string,
): Promise<
  | { match: "email_unique"; customerId: string }
  | { match: "not_determinable" }
  | { match: "lookup_failed" }
> {
  const escaped = email.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  try {
    const data = await adminJson<{
      customers: {
        nodes: Array<{
          id: string;
          defaultEmailAddress: { emailAddress: string | null } | null;
        }>;
      };
    }>(admin, CUSTOMERS_BY_EMAIL, { query: `email:"${escaped}"` });
    const exact = data.customers.nodes.filter((node) => {
      const value = node.defaultEmailAddress?.emailAddress?.trim() ?? "";
      return value.toLowerCase() === email.toLowerCase();
    });
    if (exact.length === 1) {
      const id = exact[0]!.id.replace("gid://shopify/Customer/", "");
      return { match: "email_unique", customerId: id };
    }
    return { match: "not_determinable" };
  } catch (error) {
    logError("customer_email_lookup_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { match: "lookup_failed" };
  }
}
