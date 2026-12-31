import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  signAppProxyQuery,
  verifyAppProxyQuery,
} from "../app/lib/proxy-auth.server";

const SECRET = "hush";
const NOW = 1_317_327_555;

function signedQuery(
  overrides: Record<string, string> = {},
  secret = SECRET,
): string {
  return signAppProxyQuery(
    {
      extra: "1",
      shop: "shop-name.myshopify.com",
      logged_in_customer_id: "1",
      path_prefix: "/apps/saved-items",
      timestamp: String(NOW),
      ...overrides,
    },
    secret,
  );
}

describe("Shopify documented app proxy example", () => {
  it("accepts the logged-in example from shopify.dev", () => {
    const query =
      "extra=1&extra=2&shop=shop-name.myshopify.com&logged_in_customer_id=1&path_prefix=%2Fapps%2Fawesome_reviews&timestamp=1317327555&signature=4c68c8624d737112c91818c11017d24d334b524cb5c2b8ba08daa056f7395ddb";
    const result = verifyAppProxyQuery(query, SECRET, NOW);
    expect(result).toMatchObject({
      ok: true,
      shop: "shop-name.myshopify.com",
      loggedInCustomerId: "1",
    });
  });
});

describe("AC-2 missing or invalid signature is refused", () => {
  it("AC-2 refuses a request with no signature", () => {
    const query =
      "shop=shop-name.myshopify.com&logged_in_customer_id=1&path_prefix=%2Fapps%2Fsaved-items&timestamp=1317327555";
    const result = verifyAppProxyQuery(query, SECRET, NOW);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it("AC-2 refuses a request with an invalid signature", () => {
    const query = signedQuery();
    const tampered = query.replace(/signature=[0-9a-f]+/, "signature=deadbeef");
    const result = verifyAppProxyQuery(tampered, SECRET, NOW);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it("AC-2 refuses a full-length well-formed signature that does not match", () => {
    const query = signedQuery({}, "a-different-test-secret");
    const signature = new URLSearchParams(query).get("signature");
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    const result = verifyAppProxyQuery(query, SECRET, NOW);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });
});

describe("AC-3 stale timestamp is refused", () => {
  it("AC-3 refuses a valid signature whose timestamp is older than 90 seconds", () => {
    const query = signedQuery({ timestamp: String(NOW - 91) });
    const result = verifyAppProxyQuery(query, SECRET, NOW);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });
});

describe("proxy signing helper", () => {
  it("matches Node HMAC of the documented param string shape", () => {
    const paramString =
      "extra=1,2logged_in_customer_id=1path_prefix=/apps/awesome_reviewsshop=shop-name.myshopify.comtimestamp=1317327555";
    const digest = createHmac("sha256", SECRET)
      .update(paramString, "utf8")
      .digest("hex");
    expect(digest).toBe(
      "4c68c8624d737112c91818c11017d24d334b524cb5c2b8ba08daa056f7395ddb",
    );
  });
});
