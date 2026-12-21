import type { AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";
import {
  customerIdFromBody,
  verifyAppProxyQuery,
} from "./proxy-auth.server";
import {
  addItem,
  removeItem,
  type SavedItem,
} from "./saved-items.server";
import {
  recordSavedItemRemoved,
  recordSavedItemRemovedOldest,
  recordSavedItemSaved,
} from "./saved-items-events.server";
import { idsOnly, isMarketKey, isShopifyResourceId } from "./saved-items-ids";

export type ProxyAdminLoader = (
  shop: string,
) => Promise<AdminGraphqlClient>;

type WriteBody = {
  marketKey?: unknown;
  productId?: unknown;
  variantId?: unknown;
  surface?: unknown;
  customerId?: unknown;
};

async function readBody(request: Request): Promise<WriteBody> {
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      return (await request.json()) as WriteBody;
    }
    if (contentType.includes("form")) {
      const form = await request.formData();
      return {
        marketKey: form.get("marketKey"),
        productId: form.get("productId"),
        variantId: form.get("variantId"),
        surface: form.get("surface"),
        customerId: form.get("customerId"),
      };
    }
  } catch {
    return {};
  }
  return {};
}

function queryStringFrom(request: Request): string {
  const url = new URL(request.url);
  return url.search.startsWith("?") ? url.search.slice(1) : url.search;
}

function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

function parseWriteInput(body: WriteBody):
  | { ok: true; marketKey: string; productId: string; variantId: string | null }
  | { ok: false } {
  const variantRaw = body.variantId;
  if (
    variantRaw != null &&
    variantRaw !== "" &&
    typeof variantRaw !== "string" &&
    typeof variantRaw !== "number"
  ) {
    return { ok: false };
  }
  const variantId =
    variantRaw == null || variantRaw === "" ? null : String(variantRaw);
  if (
    !isMarketKey(body.marketKey) ||
    !isShopifyResourceId(String(body.productId ?? "")) ||
    (variantId !== null && !isShopifyResourceId(variantId))
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    marketKey: body.marketKey,
    productId: String(body.productId),
    variantId,
  };
}

function storefrontItem(
  productId: string,
  variantId: string | null,
): SavedItem {
  return {
    p: productId,
    v: variantId,
    t: new Date().toISOString(),
    i: null,
    s: "storefront",
    w: "pdp",
    // Price-when-saved stays unset until a market-context lookup can be
    // done without trusting the client or adding an unmeasured Admin cost.
    pr: null,
  };
}

export async function handleSaveRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }

  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }

  const body = await readBody(request);
  customerIdFromBody(body);
  const input = parseWriteInput(body);
  if (!input.ok) {
    return jsonError(400, "invalid_request");
  }

  try {
    const admin = await getAdmin(verified.shop);
    const result = await addItem(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
      storefrontItem(input.productId, input.variantId),
    );
    const event = {
      productId: input.productId,
      variantId: input.variantId,
      marketKey: input.marketKey,
      surface: "pdp" as const,
      priceWhenSaved: null,
    };
    recordSavedItemSaved(event);
    if (result.removed) {
      recordSavedItemRemovedOldest({
        ...event,
        productId: result.removed.p,
        variantId: result.removed.v,
      });
    }
    return Response.json({
      items: idsOnly(result.list),
      count: result.list.length,
      removed: result.removed
        ? { p: result.removed.p, v: result.removed.v }
        : null,
    });
  } catch (error) {
    logError("saved_items_save_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

export async function handleRemoveRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }

  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }

  const body = await readBody(request);
  customerIdFromBody(body);
  const input = parseWriteInput(body);
  if (!input.ok) {
    return jsonError(400, "invalid_request");
  }

  try {
    const admin = await getAdmin(verified.shop);
    const list = await removeItem(
      admin,
      verified.loggedInCustomerId,
      input.marketKey,
      input.productId,
    );
    recordSavedItemRemoved({
      productId: input.productId,
      variantId: input.variantId,
      marketKey: input.marketKey,
      surface: "pdp",
      priceWhenSaved: null,
    });
    return Response.json({
      items: idsOnly(list),
      count: list.length,
      removed: null,
    });
  } catch (error) {
    logError("saved_items_remove_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

function seedFormHtml(query: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Saved items seed</title>
  </head>
  <body>
    <h1>Seed the signed-in customer</h1>
    <p>Writes only for the customer Shopify signed on this proxy request.</p>
    <form method="post" action="?${query}">
      <label>productId <input name="productId" required /></label>
      <label>variantId <input name="variantId" /></label>
      <label>marketKey <input name="marketKey" required /></label>
      <button type="submit">Seed</button>
    </form>
  </body>
</html>`;
}

export async function handleSeedRequest(
  request: Request,
  clientSecret: string | undefined,
  getAdmin: ProxyAdminLoader,
  nowSeconds?: number,
): Promise<Response> {
  const verified = verifyAppProxyQuery(
    queryStringFrom(request),
    clientSecret,
    nowSeconds,
  );
  if (!verified.ok) {
    return jsonError(verified.status, "unauthorized");
  }
  if (!verified.loggedInCustomerId) {
    return jsonError(401, "unauthorized");
  }

  if (request.method === "GET" || request.method === "HEAD") {
    return new Response(seedFormHtml(queryStringFrom(request)), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  if (request.method !== "POST") {
    return jsonError(405, "method_not_allowed");
  }

  const body = await readBody(request);
  const suppliedCustomerId = body.customerId;
  if (
    suppliedCustomerId != null &&
    String(suppliedCustomerId) !== "" &&
    String(suppliedCustomerId) !== verified.loggedInCustomerId
  ) {
    return jsonError(401, "unauthorized");
  }

  const marketKey = body.marketKey;
  const productId = String(body.productId ?? "");
  const variantRaw = body.variantId;
  const variantId =
    variantRaw == null || variantRaw === "" ? null : String(variantRaw);

  if (
    !isMarketKey(marketKey) ||
    !isShopifyResourceId(productId) ||
    (variantId !== null && !isShopifyResourceId(variantId))
  ) {
    return jsonError(400, "invalid_request");
  }

  try {
    const admin = await getAdmin(verified.shop);
    const result = await addItem(
      admin,
      verified.loggedInCustomerId,
      marketKey,
      storefrontItem(productId, variantId),
    );
    return Response.json({
      customerId: verified.loggedInCustomerId,
      marketKey,
      items: idsOnly(result.list),
      count: result.list.length,
    });
  } catch (error) {
    logError("saved_items_seed_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError(503, "unavailable");
  }
}

export async function adminFromShop(shop: string): Promise<AdminGraphqlClient> {
  const { unauthenticated } = await import("../shopify.server");
  const { admin } = await unauthenticated.admin(shop);
  return admin;
}
