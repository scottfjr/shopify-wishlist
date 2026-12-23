import { afterEach, describe, expect, it, vi } from "vitest";
import { signAppProxyQuery } from "../app/lib/proxy-auth.server";
import { handleMergeRequest } from "../app/lib/saved-items-proxy.server";
import { mergeGuestList } from "../app/lib/saved-items.server";

vi.mock("../app/lib/saved-items.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/saved-items.server")
  >("../app/lib/saved-items.server");
  return {
    ...actual,
    mergeGuestList: vi.fn(),
  };
});

const SECRET = "hush";
const NOW = 1_317_327_555;
const mergeMock = vi.mocked(mergeGuestList);

afterEach(() => {
  mergeMock.mockReset();
});

function signedQuery(
  overrides: Record<string, string> = {},
  secret = SECRET,
): string {
  return signAppProxyQuery(
    {
      shop: "shop-name.myshopify.com",
      logged_in_customer_id: "42",
      path_prefix: "/apps/saved-items",
      timestamp: String(NOW),
      ...overrides,
    },
    secret,
  );
}

async function getAdmin() {
  return {
    graphql: async () =>
      Response.json({
        data: {
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: {
              value: JSON.stringify({
                savedItemsLimit: 250,
                systemMax: 500,
                unavailableItems: "show",
                surfaceRules: [{ value: "new-arrivals", selector: ".new-arrivals" }],
              }),
            },
          },
        },
      }),
  };
}

function mergeRequest(query: string, body: unknown): Request {
  return new Request(`https://app.example/apps/saved-items/merge?${query}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const guestItem = {
  p: "111",
  v: "222",
  t: "2026-12-21T12:00:00.000Z",
  i: null,
  s: "storefront",
  w: "pdp",
  pr: null,
};

describe("AC-11 merge proxy authentication", () => {
  it("refuses an unsigned merge", async () => {
    const request = new Request(
      "https://app.example/apps/saved-items/merge?shop=shop-name.myshopify.com&logged_in_customer_id=42&path_prefix=%2Fapps%2Fsaved-items&timestamp=1317327555",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ marketKey: "acb9f40e6001", items: [guestItem] }),
      },
    );
    const response = await handleMergeRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(401);
    expect(mergeMock).not.toHaveBeenCalled();
  });

  it("refuses a forged merge signature", async () => {
    const query = signedQuery({}, "a-different-test-secret");
    const response = await handleMergeRequest(
      mergeRequest(query, { marketKey: "acb9f40e6001", items: [guestItem] }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(401);
    expect(mergeMock).not.toHaveBeenCalled();
  });

  it("refuses a stale merge timestamp", async () => {
    const query = signedQuery({ timestamp: String(NOW - 91) });
    const response = await handleMergeRequest(
      mergeRequest(query, { marketKey: "acb9f40e6001", items: [guestItem] }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(401);
    expect(mergeMock).not.toHaveBeenCalled();
  });
});

describe("AC-12 merge acts only for the signed customer", () => {
  it("ignores a body customer ID and writes only for the signed customer", async () => {
    mergeMock.mockResolvedValue({
      list: [
        {
          p: "111",
          v: "222",
          t: "2026-12-21T12:00:00.000Z",
          i: null,
          s: "storefront",
          w: "pdp",
          pr: null,
        },
      ],
      notKept: [],
      added: [
        {
          p: "111",
          v: "222",
          t: "2026-12-21T12:00:00.000Z",
          i: null,
          s: "storefront",
          w: "pdp",
          pr: null,
        },
      ],
    });
    const query = signedQuery({ logged_in_customer_id: "42" });
    const response = await handleMergeRequest(
      mergeRequest(query, {
        marketKey: "acb9f40e6001",
        items: [guestItem],
        customerId: "999",
      }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(200);
    expect(mergeMock).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      [expect.objectContaining({ p: "111", v: "222" })],
      [],
      expect.objectContaining({ savedItemsLimit: 250 }),
    );
    expect(await response.json()).toMatchObject({
      count: 1,
      notKept: [],
      added: [
        {
          p: "111",
          v: "222",
          t: "2026-12-21T12:00:00.000Z",
          pr: null,
        },
      ],
    });
  });

  it("refuses a signed guest merge that supplies a body customer ID", async () => {
    const query = signedQuery({ logged_in_customer_id: "" });
    const response = await handleMergeRequest(
      mergeRequest(query, {
        marketKey: "acb9f40e6001",
        items: [guestItem],
        customerId: "999",
      }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(401);
    expect(mergeMock).not.toHaveBeenCalled();
  });
});

describe("AC-9 wholesale payload refusal", () => {
  it("refuses a body whose items are not a list and does not write", async () => {
    const query = signedQuery();
    const response = await handleMergeRequest(
      mergeRequest(query, { marketKey: "acb9f40e6001", items: { p: "111" } }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(400);
    expect(mergeMock).not.toHaveBeenCalled();
  });

  it("refuses more than 500 entries and does not write", async () => {
    const query = signedQuery();
    const response = await handleMergeRequest(
      mergeRequest(query, {
        marketKey: "acb9f40e6001",
        items: Array.from({ length: 501 }, () => guestItem),
      }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(400);
    expect(mergeMock).not.toHaveBeenCalled();
  });
});

describe("AC-10 invalid entries are excluded", () => {
  it("merges valid entries and reports invalid ones as not kept", async () => {
    mergeMock.mockResolvedValue({
      list: [
        {
          p: "111",
          v: "222",
          t: "2026-12-21T12:00:00.000Z",
          i: null,
          s: "storefront",
          w: "pdp",
          pr: null,
        },
      ],
      notKept: [{ p: null, v: "222", reason: "invalid" }],
      added: [],
    });
    const query = signedQuery();
    const response = await handleMergeRequest(
      mergeRequest(query, {
        marketKey: "acb9f40e6001",
        items: [
          guestItem,
          { p: "bad", v: "222", t: "2026-12-21T12:00:00.000Z", s: "storefront", w: "pdp" },
        ],
      }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(200);
    expect(mergeMock).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      [expect.objectContaining({ p: "111", v: "222" })],
      [{ p: null, v: "222", reason: "invalid" }],
      expect.objectContaining({ savedItemsLimit: 250 }),
    );
    expect(await response.json()).toMatchObject({
      notKept: [{ p: null, v: "222", reason: "invalid" }],
    });
  });
});

describe("AC-6 merge write failure", () => {
  it("returns unavailable when the write cannot be confirmed", async () => {
    mergeMock.mockRejectedValue(new Error("compare-and-set"));
    const query = signedQuery();
    const response = await handleMergeRequest(
      mergeRequest(query, { marketKey: "acb9f40e6001", items: [guestItem] }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });
});

describe("configuration read failure", () => {
  it("returns unavailable and does not merge when settings cannot be read", async () => {
    const query = signedQuery();
    const response = await handleMergeRequest(
      mergeRequest(query, {
        marketKey: "acb9f40e6001",
        items: [{ ...guestItem, w: "new-arrivals" }],
      }),
      SECRET,
      async () => ({
        graphql: async () => {
          throw new Error("settings unavailable");
        },
      }),
      NOW,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
    expect(mergeMock).not.toHaveBeenCalled();
  });
});

describe("merge route file", () => {
  it("hangs the merge route off the saved-items proxy root", async () => {
    const { existsSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    expect(existsSync(join(root, "app/routes/apps.saved-items.merge.tsx"))).toBe(
      true,
    );
  });
});
