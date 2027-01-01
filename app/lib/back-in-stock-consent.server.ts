import { adminJson, type AdminGraphqlClient } from "./admin";
import { customerGid } from "./saved-items.server";

// CustomerEmailAddress.marketingState, Admin GraphQL.
// SUBSCRIBED is granted consent. PENDING is unconfirmed double opt-in.
export type MarketingConsentState =
  | "granted"
  | "pending"
  | "not_granted";

const CONSENT_QUERY = `#graphql
  query CustomerBackInStockConsent($id: ID!) {
    customer(id: $id) {
      id
      locale
      defaultEmailAddress {
        emailAddress
        marketingState
      }
    }
  }
`;

export type CustomerConsentRead =
  | {
      ok: true;
      email: string | null;
      locale: string | null;
      consent: MarketingConsentState;
    }
  | { ok: false; error: string };

export function consentFromMarketingState(
  state: string | null | undefined,
): MarketingConsentState {
  if (state === "SUBSCRIBED") return "granted";
  if (state === "PENDING") return "pending";
  return "not_granted";
}

export async function readCustomerConsent(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<CustomerConsentRead> {
  try {
    const data = await adminJson<{
      customer: {
        locale: string | null;
        defaultEmailAddress: {
          emailAddress: string | null;
          marketingState: string | null;
        } | null;
      } | null;
    }>(admin, CONSENT_QUERY, { id: customerGid(customerId) });
    if (!data.customer) {
      return { ok: false, error: "customer was not found" };
    }
    return {
      ok: true,
      email: data.customer.defaultEmailAddress?.emailAddress?.trim() || null,
      locale: data.customer.locale?.trim() || null,
      consent: consentFromMarketingState(
        data.customer.defaultEmailAddress?.marketingState,
      ),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
