import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelScheduledErasureDrainForTests } from "../app/lib/erasure.server";
import { signAppProxyQuery } from "../app/lib/proxy-auth.server";
import { handleRemoveManyRequest } from "../app/lib/saved-items-proxy.server";
import { removeMatchingItems } from "../app/lib/saved-items.server";
import { recordSavedItemsRemoved } from "../app/lib/saved-items-events.server";
import {
  enqueueProfileSummary,
  enqueueRemovedItem,
} from "../app/lib/klaviyo-enqueue.server";
import { readProductTitle } from "../app/lib/klaviyo-catalog.server";

vi.mock("../app/lib/saved-items.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/saved-items.server")
  >("../app/lib/saved-items.server");
  return {
    ...actual,
    removeMatchingItems: vi.fn(),
  };
});

vi.mock("../app/lib/saved-items-events.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/saved-items-events.server")
  >("../app/lib/saved-items-events.server");
  return {
    ...actual,
    recordSavedItemsRemoved: vi.fn(),
  };
});

vi.mock("../app/lib/klaviyo-enqueue.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/klaviyo-enqueue.server")
  >("../app/lib/klaviyo-enqueue.server");
  return {
    ...actual,
    enqueueRemovedItem: vi.fn(),
    enqueueProfileSummary: vi.fn(),
  };
});

vi.mock("../app/lib/klaviyo-catalog.server", () => ({
  readProductTitle: vi.fn(async () => "Looked up title"),
}));

const SECRET = "hush";
const NOW = 1_317_327_555;
const removeMatchingItemsMock = vi.mocked(removeMatchingItems);
const recordRemovedMock = vi.mocked(recordSavedItemsRemoved);
const enqueueRemovedMock = vi.mocked(enqueueRemovedItem);
const enqueueSummaryMock = vi.mocked(enqueueProfileSummary);
const titleMock = vi.mocked(readProductTitle);

afterEach(() => {
  removeMatchingItemsMock.mockReset();
  recordRemovedMock.mockReset();
  enqueueRemovedMock.mockReset();
  enqueueSummaryMock.mockReset();
  titleMock.mockClear();
  cancelScheduledErasureDrainForTests();
});

function signedQuery() {
  return signAppProxyQuery(
    {
      shop: "shop-name.myshopify.com",
      logged_in_customer_id: "42",
      path_prefix: "/apps/saved-items",
      timestamp: String(NOW),
    },
    SECRET,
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
              }),
            },
          },
        },
      }),
  };
}

describe("brief 20 remove-many", () => {
  it("AC-1/8/11 commits matching entries and records one removal action", async () => {
    removeMatchingItemsMock.mockResolvedValue({
      list: [
        {
          p: "333",
          v: "334",
          t: "2026-12-21T12:00:00.000Z",
          i: null,
          s: "storefront",
          w: "pdp",
          pr: null,
        },
      ],
      removed: [
        {
          p: "111",
          v: "222",
          t: "2026-12-20T12:00:00.000Z",
          i: null,
          s: "storefront",
          w: "saved-page",
          pr: { amount: "20.00", currency: "GBP" },
        },
        {
          p: "444",
          v: null,
          t: "2026-12-19T12:00:00.000Z",
          i: null,
          s: "import",
          pr: null,
        },
      ],
    });
    const response = await handleRemoveManyRequest(
      new Request(`https://app.example/remove-many?${signedQuery()}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          surface: "saved-page",
          occurredAt: "2026-12-22T12:00:00.000Z",
          locale: "en",
          entries: [
            {
              productId: "111",
              variantId: "222",
              savedAt: "2026-12-20T12:00:00.000Z",
            },
            {
              productId: "444",
              variantId: null,
              savedAt: "2026-12-19T12:00:00.000Z",
            },
          ],
        }),
      }),
      SECRET,
      getAdmin,
      NOW,
    );
    expect(response.status).toBe(200);
    expect(removeMatchingItemsMock).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      [
        { p: "111", v: "222", t: "2026-12-20T12:00:00.000Z" },
        { p: "444", v: null, t: "2026-12-19T12:00:00.000Z" },
      ],
    );
    expect(recordRemovedMock).toHaveBeenCalledTimes(1);
    expect(recordRemovedMock.mock.calls[0]?.[4]).toBe("2026-12-22T12:00:00.000Z");
    const payload = (await response.json()) as {
      removed: Array<{ p: string; pr: unknown }>;
    };
    expect(payload.removed.map((item) => item.p)).toEqual(["111", "444"]);
    expect(payload.removed[1]?.pr).toBeNull();
  });

  it("AC-8 builds Klaviyo removals from the entry and queues one summary", async () => {
    const actual = await vi.importActual<
      typeof import("../app/lib/saved-items-events.server")
    >("../app/lib/saved-items-events.server");
    await actual.recordSavedItemsRemoved(
      { graphql: async () => Response.json({ data: {} }) },
      "42",
      "acb9f40e6001",
      [
        {
          p: "111",
          v: "222",
          t: "2026-12-20T12:00:00.000Z",
          i: null,
          s: "storefront",
          w: "pdp",
          pr: { amount: "20.00", currency: "GBP" },
        },
        {
          p: "444",
          v: null,
          t: "2026-12-19T12:00:00.000Z",
          i: null,
          s: "import",
          pr: null,
        },
      ],
      "2026-12-22T12:00:00.000Z",
      "en",
    );
    expect(enqueueRemovedMock).toHaveBeenCalledTimes(2);
    expect(enqueueRemovedMock.mock.calls[0]?.[3]).toMatchObject({
      occurredAt: "2026-12-22T12:00:00.000Z",
      skipSummary: true,
      titleFromEntry: true,
    });
    expect(enqueueSummaryMock).toHaveBeenCalledTimes(1);
    expect(enqueueSummaryMock.mock.calls[0]?.[1]).toBe(
      "2026-12-22T12:00:00.000Z",
    );
    expect(titleMock).not.toHaveBeenCalled();
  });
});
