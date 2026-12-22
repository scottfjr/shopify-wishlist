import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isDevPingEnabled,
  signAppProxyQuery,
} from "../app/lib/proxy-auth.server";
import {
  handleRemoveRequest,
  handleSaveRequest,
  handleSeedRequest,
  handleSizeRequest,
} from "../app/lib/saved-items-proxy.server";
import { addItem, changeVariant, removeItem } from "../app/lib/saved-items.server";
import { action, loader } from "../app/routes/apps.saved-items.seed";

vi.mock("../app/lib/saved-items.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/saved-items.server")
  >("../app/lib/saved-items.server");
  return {
    ...actual,
    addItem: vi.fn(),
    changeVariant: vi.fn(),
    removeItem: vi.fn(),
  };
});

const SECRET = "hush";
const NOW = 1_317_327_555;
const addItemMock = vi.mocked(addItem);
const removeItemMock = vi.mocked(removeItem);
const changeVariantMock = vi.mocked(changeVariant);

afterEach(() => {
  addItemMock.mockReset();
  removeItemMock.mockReset();
  changeVariantMock.mockReset();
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
    graphql: async () => Response.json({ data: {} }),
  };
}

const WRITE_CASES = [
  {
    name: "save",
    handle: handleSaveRequest,
    mock: addItemMock,
    path: "save",
  },
  {
    name: "remove",
    handle: handleRemoveRequest,
    mock: removeItemMock,
    path: "remove",
  },
] as const;

describe("AC-8 proxy writes act only for the signed customer", () => {
  for (const write of WRITE_CASES) {
    it(`AC-8 refuses a ${write.name} with a wrong full-length signature`, async () => {
      const query = signedQuery({}, "a-different-test-secret");
      const signature = new URLSearchParams(query).get("signature");
      expect(signature).toMatch(/^[0-9a-f]{64}$/);
      const request = new Request(
        `https://app.example/apps/saved-items/${write.path}?${query}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            marketKey: "acb9f40e6001",
            productId: "111",
            variantId: "222",
          }),
        },
      );
      const response = await write.handle(request, SECRET, getAdmin, NOW);
      expect(response.status).toBe(401);
      expect(write.mock).not.toHaveBeenCalled();
    });

    it(`AC-8 refuses a ${write.name} with a valid 91-second-old timestamp`, async () => {
      const query = signedQuery({ timestamp: String(NOW - 91) });
      const request = new Request(
        `https://app.example/apps/saved-items/${write.path}?${query}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            marketKey: "acb9f40e6001",
            productId: "111",
          }),
        },
      );
      const response = await write.handle(request, SECRET, getAdmin, NOW);
      expect(response.status).toBe(401);
      expect(write.mock).not.toHaveBeenCalled();
    });

    it(`AC-8 refuses a signed guest ${write.name} that supplies a body customer ID`, async () => {
      const query = signedQuery({ logged_in_customer_id: "" });
      const request = new Request(
        `https://app.example/apps/saved-items/${write.path}?${query}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            marketKey: "acb9f40e6001",
            productId: "111",
            customerId: "999",
          }),
        },
      );
      const response = await write.handle(request, SECRET, getAdmin, NOW);
      expect(response.status).toBe(401);
      expect(write.mock).not.toHaveBeenCalled();
    });
  }

  it("AC-8 ignores a body customer ID and writes only for the signed customer", async () => {
    addItemMock.mockResolvedValue({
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
      removed: null,
    });
    const query = signedQuery({ logged_in_customer_id: "42" });
    const request = new Request(
      `https://app.example/apps/saved-items/save?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          productId: "111",
          variantId: "222",
          customerId: "999",
        }),
      },
    );
    const response = await handleSaveRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(200);
    expect(addItemMock).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      expect.objectContaining({ p: "111", v: "222", pr: null, w: "pdp" }),
    );
    expect(await response.json()).toEqual({
      items: [{ p: "111", v: "222" }],
      count: 1,
      removed: null,
    });
  });
});

describe("AC-9 save failure is returned as unavailable", () => {
  it("AC-9 returns 503 when storage refuses the write", async () => {
    addItemMock.mockRejectedValue(new Error("budget exhausted"));
    const query = signedQuery();
    const request = new Request(
      `https://app.example/apps/saved-items/save?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          productId: "111",
        }),
      },
    );
    const response = await handleSaveRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });
});

describe("AC-11 save stores Shopify-rendered price-when-saved", () => {
  it("stores a well-formed client price and ignores a malformed one", async () => {
    addItemMock.mockResolvedValue({
      list: [
        {
          p: "111",
          v: "222",
          t: "2026-12-21T12:00:00.000Z",
          i: null,
          s: "storefront",
          w: "pdp",
          pr: { amount: "19.99", currency: "GBP" },
        },
      ],
      removed: null,
    });
    const query = signedQuery();
    const priced = new Request(
      `https://app.example/apps/saved-items/save?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          productId: "111",
          variantId: "222",
          priceWhenSaved: { amount: "19.99", currency: "GBP" },
        }),
      },
    );
    await handleSaveRequest(priced, SECRET, getAdmin, NOW);
    expect(addItemMock).toHaveBeenLastCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      expect.objectContaining({
        pr: { amount: "19.99", currency: "GBP" },
      }),
    );

    const malformed = new Request(
      `https://app.example/apps/saved-items/save?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          productId: "111",
          variantId: "222",
          priceWhenSaved: { amount: "free", currency: "GBP" },
        }),
      },
    );
    await handleSaveRequest(malformed, SECRET, getAdmin, NOW);
    expect(addItemMock).toHaveBeenLastCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      expect.objectContaining({ pr: null }),
    );
  });
});

describe("size proxy", () => {
  it("AC-5 changes only the signed customer's variant in one write", async () => {
    changeVariantMock.mockResolvedValue([
      {
        p: "111",
        v: "333",
        t: "2026-12-21T12:00:00.000Z",
        i: null,
        s: "storefront",
        w: "pdp",
        pr: null,
      },
    ]);
    const query = signedQuery();
    const request = new Request(
      `https://app.example/apps/saved-items/size?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          productId: "111",
          variantId: "333",
          customerId: "999",
        }),
      },
    );
    const response = await handleSizeRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(200);
    expect(changeVariantMock).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      "111",
      "333",
    );
  });
});

describe("remove proxy", () => {
  it("removes only for the signed customer", async () => {
    removeItemMock.mockResolvedValue([]);
    const query = signedQuery();
    const request = new Request(
      `https://app.example/apps/saved-items/remove?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          productId: "111",
          customerId: "999",
        }),
      },
    );
    const response = await handleRemoveRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(200);
    expect(removeItemMock).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      "111",
    );
  });
});

describe("dev-only seed route", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  it("returns 404 unless NODE_ENV is exactly development", async () => {
    process.env.NODE_ENV = "production";
    const request = new Request("https://app.example/apps/saved-items/seed");
    expect(
      (
        await loader({
          request,
          params: {},
          context: {},
        } as never)
      ).status,
    ).toBe(404);
    expect(
      (
        await action({
          request,
          params: {},
          context: {},
        } as never)
      ).status,
    ).toBe(404);
    expect(isDevPingEnabled("development")).toBe(true);
  });

  it("GET serves a form and does not write", async () => {
    const query = signedQuery({ logged_in_customer_id: "42" });
    const request = new Request(
      `https://app.example/apps/saved-items/seed?${query}`,
    );
    const response = await handleSeedRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("method=\"post\"");
    expect(addItemMock).not.toHaveBeenCalled();
  });

  it("rejects a guest seed even when a customerId is supplied", async () => {
    const query = signedQuery({
      logged_in_customer_id: "",
    });
    const request = new Request(
      `https://app.example/apps/saved-items/seed?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerId: "31553071677779",
          productId: "111",
          variantId: "222",
          marketKey: "acb9f40e6001",
        }),
      },
    );
    const response = await handleSeedRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(401);
    expect(addItemMock).not.toHaveBeenCalled();
  });

  it("rejects a customerId that does not match the signed customer", async () => {
    const query = signedQuery({ logged_in_customer_id: "42" });
    const request = new Request(
      `https://app.example/apps/saved-items/seed?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerId: "999",
          productId: "111",
          marketKey: "acb9f40e6001",
        }),
      },
    );
    const response = await handleSeedRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(401);
    expect(addItemMock).not.toHaveBeenCalled();
  });

  it("seeds only the signed-in customer through addItem", async () => {
    addItemMock.mockResolvedValue({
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
      removed: null,
    });
    const query = signedQuery({ logged_in_customer_id: "42" });
    const request = new Request(
      `https://app.example/apps/saved-items/seed?${query}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          productId: "111",
          variantId: "222",
          marketKey: "acb9f40e6001",
        }),
      },
    );
    const response = await handleSeedRequest(request, SECRET, getAdmin, NOW);
    expect(response.status).toBe(200);
    expect(addItemMock).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      expect.objectContaining({ p: "111", v: "222", pr: null }),
    );
  });
});
