import type { AdminGraphqlClient } from "./admin";
import { lookupCustomerIdByEmail } from "./customer-lookup.server";
import { customerDataCategories, eraseShopStores, scheduleErasureDrain } from "./erasure.server";
import { isDefinitionBlockedError } from "./definition-create.server";
import { logError } from "./log.server";
import {
  appendDataRequest,
  appendErasureJob,
} from "./privacy-records.server";

export type PrivacyAdmin = AdminGraphqlClient | null;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function identityFrom(source: Record<string, unknown>): {
  id: string | null;
  email: string | null;
  phone: string | null;
} | null {
  const rawId = source.id;
  const id =
    typeof rawId === "number" && Number.isInteger(rawId)
      ? String(rawId)
      : typeof rawId === "string" && /^\d+$/.test(rawId)
        ? rawId
        : typeof source.admin_graphql_api_id === "string"
          ? source.admin_graphql_api_id.replace("gid://shopify/Customer/", "")
          : null;
  const email =
    typeof source.email === "string" && source.email.trim()
      ? source.email.trim()
      : null;
  const phone =
    typeof source.phone === "string" && source.phone.trim()
      ? source.phone.trim()
      : null;
  if (!id && !email && !phone) return null;
  return { id: id && /^\d+$/.test(id) ? id : null, email, phone };
}

function customerFromPayload(payload: unknown): {
  id: string | null;
  email: string | null;
  phone: string | null;
} | null {
  const root = asRecord(payload);
  if (!root) return null;
  const nested = asRecord(root.customer);
  if (nested) return identityFrom(nested);
  return identityFrom(root);
}

function shopFromPayload(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;
  return typeof root.shop_domain === "string" && root.shop_domain.trim()
    ? root.shop_domain.trim()
    : null;
}

function topicMatches(actual: string, expected: string): boolean {
  return (
    actual.trim().toUpperCase().replace(/\//g, "_") ===
    expected.trim().toUpperCase().replace(/\//g, "_")
  );
}

function authenticatedCompliance(input: {
  shop: string;
  topic: string;
  expectedTopic: string;
  payload: unknown;
}): boolean {
  if (!input.shop.trim()) return false;
  if (!topicMatches(input.topic, input.expectedTopic)) return false;
  const payloadShop = shopFromPayload(input.payload);
  if (!payloadShop) return false;
  return payloadShop.toLowerCase() === input.shop.trim().toLowerCase();
}

export async function handleDataRequest(input: {
  shop: string;
  topic: string;
  payload: unknown;
  admin: PrivacyAdmin;
}): Promise<Response> {
  if (
    !authenticatedCompliance({
      shop: input.shop,
      topic: input.topic,
      expectedTopic: "customers/data_request",
      payload: input.payload,
    })
  ) {
    return new Response("malformed", { status: 400 });
  }
  const customer = customerFromPayload(input.payload);
  if (!customer) {
    return new Response("malformed", { status: 400 });
  }
  if (!input.admin) {
    logError("data_request_unrecorded", { reason: "admin_unreachable" });
    return new Response("admin unavailable", { status: 503 });
  }

  let customerId = customer.id;
  let match:
    | "customer_id"
    | "email_unique"
    | "not_determinable"
    | "lookup_failed" = customerId
    ? "customer_id"
    : "not_determinable";
  if (!customerId && customer.email) {
    const lookup = await lookupCustomerIdByEmail(input.admin, customer.email);
    if (lookup.match === "email_unique") {
      customerId = lookup.customerId;
      match = "email_unique";
    } else if (lookup.match === "lookup_failed") {
      match = "lookup_failed";
    } else {
      match = "not_determinable";
    }
  }

  let categories: string[] = [];
  if (customerId) {
    try {
      categories = await customerDataCategories(input.admin, customerId);
    } catch (error) {
      logError("data_request_categories_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      categories = ["unreadable"];
    }
  } else {
    categories = ["not determinable"];
  }

  try {
    await appendDataRequest(input.admin, {
      shop: input.shop,
      receivedAt: new Date().toISOString(),
      customerId,
      email: customer.email,
      phone: customer.phone,
      match,
      categories,
    });
  } catch (error) {
    if (isDefinitionBlockedError(error)) {
      return new Response("definition blocked", { status: 503 });
    }
    throw error;
  }
  return new Response();
}

export async function handleCustomerRedact(input: {
  shop: string;
  topic: string;
  payload: unknown;
  admin: PrivacyAdmin;
}): Promise<Response> {
  if (
    !authenticatedCompliance({
      shop: input.shop,
      topic: input.topic,
      expectedTopic: "customers/redact",
      payload: input.payload,
    })
  ) {
    return new Response("malformed", { status: 400 });
  }
  const customer = customerFromPayload(input.payload);
  if (!customer) {
    return new Response("malformed", { status: 400 });
  }
  if (!input.admin) {
    logError("customer_redact_unrecorded", { reason: "admin_unreachable" });
    return new Response("admin unavailable", { status: 503 });
  }

  let customerId = customer.id;
  if (!customerId && customer.email) {
    const lookup = await lookupCustomerIdByEmail(input.admin, customer.email);
    if (lookup.match === "email_unique") customerId = lookup.customerId;
  }

  try {
    await appendErasureJob(input.admin, {
      shop: input.shop,
      receivedAt: new Date().toISOString(),
      customerId,
      email: customer.email,
    });
  } catch (error) {
    if (isDefinitionBlockedError(error)) {
      return new Response("definition blocked", { status: 503 });
    }
    throw error;
  }
  scheduleErasureDrain(input.admin, input.shop);
  return new Response();
}

export async function handleShopRedact(input: {
  shop: string;
  topic: string;
  payload: unknown;
  admin: PrivacyAdmin;
  deleteSessions: (shop: string) => Promise<void>;
}): Promise<Response> {
  if (
    !authenticatedCompliance({
      shop: input.shop,
      topic: input.topic,
      expectedTopic: "shop/redact",
      payload: input.payload,
    })
  ) {
    return new Response("malformed", { status: 400 });
  }
  try {
    await eraseShopStores(input.admin, input.shop);
  } catch (error) {
    logError("shop_redact_noop", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    await input.deleteSessions(input.shop);
  } catch (error) {
    logError("shop_redact_session_noop", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return new Response();
}

export { lookupCustomerIdByEmail };
