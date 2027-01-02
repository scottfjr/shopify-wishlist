import { afterEach, describe, expect, it, vi } from "vitest";
import { Liquid } from "liquidjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { signAppProxyQuery } from "../app/lib/proxy-auth.server";
import {
  handleMergeRequest,
  handleRemoveManyRequest,
  handleRemoveRequest,
  handleSaveRequest,
  handleSizeRequest,
} from "../app/lib/saved-items-proxy.server";
import { addItem, changeVariant, mergeGuestList, removeItem } from "../app/lib/saved-items.server";

vi.mock("../app/lib/saved-items.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/saved-items.server")
  >("../app/lib/saved-items.server");
  return {
    ...actual,
    addItem: vi.fn(),
    removeItem: vi.fn(),
    changeVariant: vi.fn(),
    mergeGuestList: vi.fn(),
  };
});

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "hush";
const NOW = 1_317_327_555;

afterEach(() => {
  vi.mocked(addItem).mockReset();
  vi.mocked(removeItem).mockReset();
  vi.mocked(changeVariant).mockReset();
  vi.mocked(mergeGuestList).mockReset();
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

async function offAdmin() {
  return {
    graphql: async () =>
      Response.json({
        data: {
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: {
              value: JSON.stringify({
                savedItemsLimit: 250,
                markets: { acb9f40e6001: { enabled: false } },
              }),
              compareDigest: "d",
            },
          },
        },
      }),
  };
}

describe("market switched off", () => {
  it("AC-6 refuses save, remove, size and merge and leaves storage untouched", async () => {
    const query = signedQuery();
    const body = {
      marketKey: "acb9f40e6001",
      productId: "111",
      variantId: "222",
    };
    const save = await handleSaveRequest(
      new Request(`https://app.example/save?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      SECRET,
      offAdmin,
      NOW,
    );
    const remove = await handleRemoveRequest(
      new Request(`https://app.example/remove?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      SECRET,
      offAdmin,
      NOW,
    );
    const removeMany = await handleRemoveManyRequest(
      new Request(`https://app.example/remove-many?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          surface: "saved-page",
          occurredAt: "2026-12-22T12:00:00.000Z",
          entries: [
            {
              productId: "111",
              variantId: "222",
              savedAt: "2026-12-21T12:00:00.000Z",
            },
          ],
        }),
      }),
      SECRET,
      offAdmin,
      NOW,
    );
    const size = await handleSizeRequest(
      new Request(`https://app.example/size?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      SECRET,
      offAdmin,
      NOW,
    );
    const merge = await handleMergeRequest(
      new Request(`https://app.example/merge?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          items: [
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
        }),
      }),
      SECRET,
      offAdmin,
      NOW,
    );
    expect(save.status).toBe(409);
    expect(remove.status).toBe(409);
    expect(removeMany.status).toBe(409);
    expect(size.status).toBe(409);
    expect(await merge.json()).toEqual({ marketOff: true });
    expect(addItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(changeVariant).not.toHaveBeenCalled();
    expect(mergeGuestList).not.toHaveBeenCalled();
  });

  it("AC-5 and AC-7 render no controls and the neutral saved-page message", async () => {
    const engine = new Liquid({ strictVariables: false });
    engine.registerFilter("t", (key: string) =>
      key === "saved_page_market_off"
        ? "Saved items isn't available here."
        : key,
    );
    const context = {
      shop: {
        metafields: {
          $app: {
            settings: {
              value: { markets: { acb9f40e6001: { enabled: false } } },
            },
          },
        },
      },
      localization: {
        market: {
          metafields: { $app: { saved_items_key: { value: "acb9f40e6001" } } },
        },
        country: { iso_code: "GB" },
        language: { iso_code: "en" },
      },
      customer: null,
      product: {
        id: 1,
        selected_variant: null,
        selected_or_first_available_variant: { id: 2 },
      },
      cart: { currency: { iso_code: "GBP" } },
      routes: { root_url: "/" },
      request: { locale: { iso_code: "en" } },
      block: { settings: {} },
    };
    const embed = await engine.parseAndRender(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-embed.liquid"),
        "utf8",
      ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, ""),
      context,
    );
    const page = await engine.parseAndRender(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-page.liquid"),
        "utf8",
      ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, ""),
      context,
    );
    const pdp = await engine.parseAndRender(
      readFileSync(
        join(root, "extensions/saved-items/blocks/save-item.liquid"),
        "utf8",
      ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, ""),
      context,
    );
    const cart = await engine.parseAndRender(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-cart.liquid"),
        "utf8",
      ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, ""),
      context,
    );
    expect(embed).toContain('"savingAvailable": false');
    expect(pdp).not.toContain("data-saved-items-toggle");
    expect(page).toContain("Saved items isn't available here.");
    expect(page).not.toContain("data-saved-items-page-empty");
    expect(cart).toContain("data-saved-items-market-off");
  });

  it("AC-30 refuses a save when the stored limit is damaged and still allows remove", async () => {
    const query = signedQuery();
    const damagedAdmin = async () => ({
      graphql: async () =>
        Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({ savedItemsLimit: "nope" }),
                compareDigest: "d",
              },
            },
          },
        }),
    });
    const body = {
      marketKey: "acb9f40e6001",
      productId: "111",
      variantId: "222",
    };
    const save = await handleSaveRequest(
      new Request(`https://app.example/save?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      SECRET,
      damagedAdmin,
      NOW,
    );
    vi.mocked(removeItem).mockResolvedValue({ list: [], removed: null });
    const remove = await handleRemoveRequest(
      new Request(`https://app.example/remove?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      SECRET,
      damagedAdmin,
      NOW,
    );
    expect(save.status).toBe(409);
    expect(addItem).not.toHaveBeenCalled();
    expect(remove.status).toBe(200);
    expect(removeItem).toHaveBeenCalled();
  });
});
