import { createHmac, timingSafeEqual } from "node:crypto";

const SHOPIFY_PARAMS = [
  "logged_in_customer_id",
  "path_prefix",
  "shop",
  "timestamp",
] as const;

const SHOP_DOMAIN_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;
const MAX_TIMESTAMP_AGE_SECONDS = 90;

export type ProxyAuthSuccess = {
  ok: true;
  shop: string;
  loggedInCustomerId: string | null;
  timestamp: number;
};

export type ProxyAuthFailure = {
  ok: false;
  status: 401 | 500;
  reason: string;
};

export type ProxyAuthResult = ProxyAuthSuccess | ProxyAuthFailure;

type ParsedParams = Record<string, string[]>;

function decodeQueryComponent(value: string): string {
  return decodeURIComponent(value.replace(/\+/g, " "));
}

export function parseRawQuery(queryString: string): ParsedParams {
  const params: ParsedParams = {};
  for (const pair of queryString.split("&")) {
    if (!pair) continue;
    const separator = pair.indexOf("=");
    const rawKey = separator === -1 ? pair : pair.slice(0, separator);
    const rawValue = separator === -1 ? "" : pair.slice(separator + 1);
    const key = decodeQueryComponent(rawKey);
    const value = decodeQueryComponent(rawValue);
    (params[key] ??= []).push(value);
  }
  return params;
}

function utf8Compare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function buildParamString(params: ParsedParams): string {
  return Object.entries(params)
    .map(([key, values]) => `${key}=${values.join(",")}`)
    .sort(utf8Compare)
    .join("");
}

function shopifyParamsUnambiguous(
  paramString: string,
  params: ParsedParams,
): boolean {
  if (
    SHOPIFY_PARAMS.some(
      (name) => !(name in params) && paramString.includes(`${name}=`),
    )
  ) {
    return false;
  }

  const present = SHOPIFY_PARAMS.filter((name) => name in params);
  if (present.length === 0) return true;

  const shop = params.shop?.[0];
  const onlyValidShops = Boolean(shop && SHOP_DOMAIN_REGEX.test(shop));
  const ways = [1, ...Array.from({ length: present.length }, () => 0)];
  const matcher = new RegExp(`(?=(${present.join("|")})=)`, "g");

  for (const match of paramString.matchAll(matcher)) {
    const name = match[1];
    const pos = match.index ?? 0;
    if (
      name === "shop" &&
      onlyValidShops &&
      !/^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com/.test(
        paramString.slice(pos + "shop=".length),
      )
    ) {
      continue;
    }
    const index = present.indexOf(name as (typeof SHOPIFY_PARAMS)[number]);
    ways[index + 1] = Math.min(ways[index + 1] + ways[index], 2);
  }

  return ways[ways.length - 1] === 1;
}

function signaturesMatch(expectedHex: string, actual: string): boolean {
  const expected = Buffer.from(expectedHex, "utf8");
  const received = Buffer.from(actual, "utf8");
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

export function isDevPingEnabled(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  return nodeEnv === "development";
}

export function verifyAppProxyQuery(
  queryString: string,
  clientSecret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): ProxyAuthResult {
  if (!clientSecret) {
    return { ok: false, status: 500, reason: "missing_client_secret" };
  }

  let params: ParsedParams;
  try {
    params = parseRawQuery(queryString);
  } catch {
    return { ok: false, status: 401, reason: "malformed_query" };
  }

  for (const name of SHOPIFY_PARAMS) {
    if ((params[name]?.length ?? 0) > 1) {
      return { ok: false, status: 401, reason: "repeated_shopify_param" };
    }
  }

  const timestamp = params.timestamp?.[0];
  if (!timestamp || !/^[0-9]+$/.test(timestamp)) {
    return { ok: false, status: 401, reason: "invalid_timestamp" };
  }
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_TIMESTAMP_AGE_SECONDS) {
    return { ok: false, status: 401, reason: "stale_timestamp" };
  }

  const signatures = params.signature;
  delete params.signature;
  if (!signatures || signatures.length !== 1) {
    return { ok: false, status: 401, reason: "missing_or_repeated_signature" };
  }

  const paramString = buildParamString(params);
  if (!shopifyParamsUnambiguous(paramString, params)) {
    return { ok: false, status: 401, reason: "ambiguous_signed_string" };
  }

  const digest = createHmac("sha256", clientSecret)
    .update(paramString, "utf8")
    .digest("hex");
  if (!signaturesMatch(digest, signatures[0])) {
    return { ok: false, status: 401, reason: "invalid_signature" };
  }

  const shop = params.shop?.[0];
  if (!shop || !SHOP_DOMAIN_REGEX.test(shop)) {
    return { ok: false, status: 401, reason: "invalid_shop" };
  }

  const customerId = params.logged_in_customer_id?.[0] ?? "";
  if (!/^[0-9]*$/.test(customerId)) {
    return { ok: false, status: 401, reason: "invalid_customer_id" };
  }

  return {
    ok: true,
    shop,
    loggedInCustomerId: customerId === "" ? null : customerId,
    timestamp: Number(timestamp),
  };
}

export function customerIdFromBody(body: unknown): null {
  // The body may name products and variants, never a customer.
  void body;
  return null;
}

export async function readIgnoredCustomerHint(request: Request): Promise<void> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json") && !contentType.includes("form")) {
    return;
  }
  try {
    if (contentType.includes("application/json")) {
      await request.clone().json();
    } else {
      await request.clone().formData();
    }
  } catch {
    // A malformed body is ignored; identity still comes from the signed query.
  }
}

export async function handlePingRequest(
  request: Request,
  clientSecret: string | undefined,
  nowSeconds?: number,
): Promise<Response> {
  const url = new URL(request.url);
  const queryString = url.search.startsWith("?")
    ? url.search.slice(1)
    : url.search;
  const verified = verifyAppProxyQuery(queryString, clientSecret, nowSeconds);
  if (!verified.ok) {
    return Response.json(
      { error: "unauthorized" },
      { status: verified.status },
    );
  }

  await readIgnoredCustomerHint(request);
  if (request.method !== "GET" && request.method !== "HEAD") {
    try {
      customerIdFromBody(await request.clone().json());
    } catch {
      customerIdFromBody(null);
    }
  }

  return Response.json({
    loggedInCustomerId: verified.loggedInCustomerId,
    shop: verified.shop,
  });
}

export function signAppProxyQuery(
  params: Record<string, string>,
  clientSecret: string,
): string {
  const search = new URLSearchParams(params);
  const parsed = parseRawQuery(search.toString());
  delete parsed.signature;
  const digest = createHmac("sha256", clientSecret)
    .update(buildParamString(parsed), "utf8")
    .digest("hex");
  search.set("signature", digest);
  return search.toString();
}
