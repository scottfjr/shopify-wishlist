import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

process.env.SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY || "test-key";
process.env.SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET || "test-secret";
process.env.SHOPIFY_APP_URL =
  process.env.SHOPIFY_APP_URL || "https://example.com";
process.env.SCOPES = process.env.SCOPES || "write_app_proxy";

const { action: dataRequestAction } = (await import(
  "../app/routes/webhooks.customers.data_request"
)) as { action: (args: { request: Request }) => Promise<Response> };
const { action: customerRedactAction } = (await import(
  "../app/routes/webhooks.customers.redact"
)) as { action: (args: { request: Request }) => Promise<Response> };
const { action: shopRedactAction } = (await import(
  "../app/routes/webhooks.shop.redact"
)) as { action: (args: { request: Request }) => Promise<Response> };

afterEach(() => {
  // Keep the process env values used by the Shopify app instance.
});

function webhookRequest(
  path: string,
  body: string,
  hmac: string | null,
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-shopify-topic": path.includes("shop")
      ? "shop/redact"
      : path.includes("data_request")
        ? "customers/data_request"
        : "customers/redact",
    "x-shopify-shop-domain": "sfjr-wishlist-dev.myshopify.com",
    "x-shopify-api-version": "2027-01",
  };
  if (hmac) headers["x-shopify-hmac-sha256"] = hmac;
  return new Request(`https://example.com${path}`, {
    method: "POST",
    headers,
    body,
  });
}

async function statusOf(
  action: (args: { request: Request }) => Promise<Response>,
  request: Request,
): Promise<number> {
  try {
    const response = await action({ request });
    return response.status;
  } catch (error) {
    if (error instanceof Response) return error.status;
    throw error;
  }
}

describe("compliance webhook HMAC", () => {
  const body = JSON.stringify({
    shop_domain: "sfjr-wishlist-dev.myshopify.com",
    customer: { id: 9, email: "a@example.com" },
  });

  it("returns 401 for an invalid HMAC on each compliance topic", async () => {
    for (const [path, action] of [
      ["/webhooks/customers/data_request", dataRequestAction],
      ["/webhooks/customers/redact", customerRedactAction],
      ["/webhooks/shop/redact", shopRedactAction],
    ] as const) {
      const status = await statusOf(
        action,
        webhookRequest(path, body, "not-a-valid-hmac"),
      );
      expect(status).toBe(401);
    }
  });

  it("does not treat a missing HMAC as authenticated", async () => {
    const status = await statusOf(
      dataRequestAction,
      webhookRequest("/webhooks/customers/data_request", body, null),
    );
    expect(status === 400 || status === 401).toBe(true);
  });

  it("accepts a correctly signed unknown-customer payload as far as HMAC", async () => {
    const digest = createHmac("sha256", process.env.SHOPIFY_API_SECRET!)
      .update(body, "utf8")
      .digest("base64");
    const status = await statusOf(
      dataRequestAction,
      webhookRequest("/webhooks/customers/data_request", body, digest),
    );
    expect(status).not.toBe(401);
  });
});
