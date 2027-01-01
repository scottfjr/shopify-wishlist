import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAllowedSurface } from "../app/lib/saved-items-surfaces";
import { cancelScheduledErasureDrainForTests } from "../app/lib/erasure.server";
import { handleSaveRequest } from "../app/lib/saved-items-proxy.server";
import { addItem } from "../app/lib/saved-items.server";
import { signAppProxyQuery } from "../app/lib/proxy-auth.server";
import { recordSavedItemSaved } from "../app/lib/saved-items-events.server";
import { buildEventPayload } from "../app/lib/klaviyo-contract";
import { enqueueOutboxEntry } from "../app/lib/klaviyo-outbox.server";
import { cancelScheduledKlaviyoDrainForTests } from "../app/lib/klaviyo-drain.server";

vi.mock("../app/lib/saved-items-events.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/saved-items-events.server")
  >("../app/lib/saved-items-events.server");
  return {
    recordSavedItemSaved: vi.fn((...args: Parameters<typeof actual.recordSavedItemSaved>) =>
      actual.recordSavedItemSaved(...args),
    ),
    recordSavedItemRemoved: vi.fn((...args: Parameters<typeof actual.recordSavedItemRemoved>) =>
      actual.recordSavedItemRemoved(...args),
    ),
    recordSavedItemRemovedOldest: vi.fn(
      (...args: Parameters<typeof actual.recordSavedItemRemovedOldest>) =>
        actual.recordSavedItemRemovedOldest(...args),
    ),
  };
});

vi.mock("../app/lib/klaviyo-outbox.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/klaviyo-outbox.server")
  >("../app/lib/klaviyo-outbox.server");
  return { ...actual, enqueueOutboxEntry: vi.fn() };
});

vi.mock("../app/lib/saved-items.server", async () => {
  const actual = await vi.importActual<
    typeof import("../app/lib/saved-items.server")
  >("../app/lib/saved-items.server");
  return { ...actual, addItem: vi.fn() };
});

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const BASE_JS_HASH =
  "238c500a1ec252ee3d03eab5cc021fd7d900c2252056dc26f29a121a16d437b4";

function readAsset(name: string) {
  return readFileSync(join(root, "extensions/saved-items/assets", name), "utf8");
}

function drawerRow(options: {
  index: number | string;
  variantId?: string;
  name: string;
  quantity?: number;
  hint?: string | null;
}) {
  const hint =
    options.hint === null
      ? ""
      : ` data-quantity-variant-id="${options.hint ?? options.variantId ?? ""}"`;
  return `<tr class="cart-item" id="CartDrawer-Item-${options.index}">
    <td class="cart-item__details"><a class="cart-item__name" href="/products/x?variant=${options.variantId ?? ""}">${options.name}</a></td>
    <td class="cart-item__quantity">
      <input class="quantity__input"${hint} data-index="${options.index}" value="${options.quantity ?? 1}" />
    </td>
  </tr>`;
}

function pdpBlock() {
  return `<product-info>
    <form method="post" action="/cart/add" id="product-form" data-type="add-to-cart-form">
      <input type="hidden" name="id" value="22" />
      <input type="hidden" name="product-id" value="11" />
    </form>
    <div data-saved-items-block data-product-id="11" data-variant-id="22" data-variant-input-selector='[name="id"]' data-surface="pdp">
      <button type="button" data-saved-items-toggle aria-pressed="false"><span data-saved-items-label>Save item</span></button>
    </div>
  </product-info>`;
}

function drawerHtml(rows: string) {
  return `<cart-drawer><div id="CartDrawer"><table><tbody>${rows}</tbody></table></div></cart-drawer>`;
}

function pageHtml(options: {
  signedIn?: boolean;
  savingAvailable?: boolean;
  items?: Array<{ p: string; v: string | null }>;
  drawer: string;
  extra?: string;
}) {
  const state = {
    marketKey: "640264ab53e5",
    signedIn: Boolean(options.signedIn),
    items: options.items ?? [],
    count: (options.items ?? []).length,
    limit: 250,
    savingAvailable: options.savingAvailable !== false,
    resolutionFailed: false,
    proxyPath: "/apps/saved-items",
    locale: "en",
    strings: {
      save: "Save item",
      saved: "Saved",
      savedAnnounce: "Item saved",
      removedAnnounce: "Item removed",
      removedOldest: "Saved. The oldest item, product {product}, was removed to make room.",
      failed: "Could not update saved items. Please try again.",
      saveNamed: "Save {product}",
      removeNamed: "Remove {product} from saved items",
    },
  };
  return `<div data-saved-items-state>${JSON.stringify(state)}</div>${options.extra ?? ""}${options.drawer}`;
}

type FetchCall = { url: string; method: string; body: string };

async function loadDrawer(
  html: string,
  cart: unknown,
  guestItems?: Array<Record<string, unknown>>,
) {
  const window = new Window({ url: "https://shop.example/products/demo" });
  if (guestItems) {
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify(guestItems),
    );
  }
  window.document.body.innerHTML = html;
  const published: Array<{ name: string; data: Record<string, unknown> }> = [];
  (window as unknown as { Shopify: { routes: { root: string }; analytics: { publish: (name: string, data: Record<string, unknown>) => void } } }).Shopify = {
    routes: { root: "/" },
    analytics: {
      publish(name: string, data: Record<string, unknown>) {
        published.push({ name, data });
      },
    },
  };
  const calls: FetchCall[] = [];
  window.fetch = (async (input: string, init?: { method?: string; body?: string }) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method || "GET",
      body: init?.body || "",
    });
    if (url.indexOf("cart.js") >= 0) {
      return { ok: true, json: async () => cart };
    }
    return {
      ok: true,
      json: async () => ({ items: [{ p: "11", v: "22" }], count: 1, removed: null }),
    };
  }) as typeof window.fetch;
  (globalThis as unknown as { window: Window }).window = window;
  (globalThis as unknown as { document: typeof window.document }).document =
    window.document;
  delete require.cache[
    require.resolve("../extensions/saved-items/assets/saved-items.js")
  ];
  require("../extensions/saved-items/assets/saved-items.js");
  window.eval(readAsset("saved-items-form.js"));
  window.eval(readAsset("saved-items-confirm.js"));
  window.eval(readAsset("saved-items-ui-core.js"));
  window.eval(readAsset("saved-items-ui.js"));
  window.eval(readAsset("saved-items-analytics.js"));
  window.eval(readAsset("saved-items-drawer.js"));
  await vi.waitFor(() => {
    expect(window.document.querySelector("[data-saved-items-state]")).toBeTruthy();
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  return { window, calls, published };
}

afterEach(() => {
  vi.mocked(addItem).mockReset();
  vi.mocked(enqueueOutboxEntry).mockReset();
  cancelScheduledErasureDrainForTests();
  cancelScheduledKlaviyoDrainForTests();
  delete process.env.KLAVIYO_API_KEY;
});

describe("Brief #16 cart drawer save", () => {
  it("AC-1 keeps saved-items.js byte-identical and places a Save control on every recognised line", async () => {
    const hash = createHash("sha256")
      .update(readFileSync(join(root, "extensions/saved-items/assets/saved-items.js")))
      .digest("hex");
    expect(hash).toBe(BASE_JS_HASH);
    const embed = readFileSync(
      join(root, "extensions/saved-items/blocks/saved-items-embed.liquid"),
      "utf8",
    );
    expect(embed).toContain("saved-items-drawer.js");
    expect(readAsset("saved-items-drawer.js").length).toBeLessThan(10000);

    const { window } = await loadDrawer(
      pageHtml({
        drawer: drawerHtml(
          drawerRow({ index: 1, variantId: "22", name: "Scarf", quantity: 3 }) +
            drawerRow({ index: 2, variantId: "44", name: "Dress" }),
        ),
      }),
      {
        currency: "GBP",
        items: [
          { product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 3 },
          { product_id: 33, variant_id: 44, id: 44, final_price: 6500, quantity: 1 },
        ],
      },
    );
    await vi.waitFor(() => {
      expect(window.document.querySelectorAll("[data-saved-items-drawer-save]")).toHaveLength(2);
    });
    const labels = [...window.document.querySelectorAll("[data-saved-items-label]")].map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(["Save item", "Save item"]);
  });

  it("AC-2 saves the cart JSON variant for a guest and issues no cart mutation", async () => {
    const cart = {
      currency: "GBP",
      items: [
        { product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 3 },
      ],
    };
    const { window, calls } = await loadDrawer(
      pageHtml({
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf", quantity: 3 })),
      }),
      cart,
    );
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-drawer-toggle]")).toBeTruthy();
    });
    (window.document.querySelector("[data-saved-items-drawer-toggle]") as unknown as { click: () => void }).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; v: string; w: string; pr: { amount: string } }>;
    expect(stored).toEqual([
      expect.objectContaining({
        p: "11",
        v: "22",
        w: "bag drawer",
        pr: { amount: "18", currency: "GBP" },
      }),
    ]);
    expect(calls.some((call) => /cart\/(change|update|add)/.test(call.url))).toBe(false);
    expect(
      (window.document.querySelector("[data-quantity-variant-id]") as unknown as { value: string }).value,
    ).toBe("3");
  });

  it("AC-2 posts the signed-in save with product, variant and market from cart JSON", async () => {
    const { window, calls } = await loadDrawer(
      pageHtml({
        signedIn: true,
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
      }),
      {
        currency: "GBP",
        items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
      },
    );
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-drawer-toggle]")).toBeTruthy();
    });
    (window.document.querySelector("[data-saved-items-drawer-toggle]") as unknown as { click: () => void }).click();
    await vi.waitFor(() => {
      expect(calls.some((call) => call.url.indexOf("/apps/saved-items/save") >= 0)).toBe(true);
    });
    const save = calls.find((call) => call.url.indexOf("/apps/saved-items/save") >= 0);
    expect(JSON.parse(save?.body || "{}")).toMatchObject({
      marketKey: "640264ab53e5",
      productId: "11",
      variantId: "22",
      surface: "bag drawer",
    });
    expect(calls.some((call) => /cart\/(change|update|add)/.test(call.url))).toBe(false);
  });

  it("AC-3 shows Saved for an already-saved product and removes it on the next click", async () => {
    const { window } = await loadDrawer(
      pageHtml({
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
      }),
      {
        currency: "GBP",
        items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
      },
      [{ p: "11", v: "22", t: "2026-12-21T10:00:00.000Z", w: "pdp" }],
    );
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-label]")?.textContent).toBe("Saved");
    });
    (window.document.querySelector("[data-saved-items-drawer-toggle]") as unknown as { click: () => void }).click();
    expect(JSON.parse(window.localStorage.getItem("saved_items_640264ab53e5") || "[]")).toEqual([]);
  });

  it("AC-4 restores state-accurate controls after the drawer re-renders", async () => {
    const cart = {
      currency: "GBP",
      items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 2 }],
    };
    const { window } = await loadDrawer(
      pageHtml({
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf", quantity: 1 })),
      }),
      cart,
      [{ p: "11", v: "22", t: "2026-12-21T10:00:00.000Z" }],
    );
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-drawer-save]")).toBeTruthy();
    });
    const host = window.document.querySelector("#CartDrawer") as unknown as { innerHTML: string };
    host.innerHTML = `<table><tbody>${drawerRow({ index: 1, variantId: "22", name: "Scarf", quantity: 2 })}</tbody></table>`;
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-label]")?.textContent).toBe("Saved");
    });
  });

  it("AC-5 leaves unrecognised drawer markup untouched", async () => {
    const { window } = await loadDrawer(
      pageHtml({
        drawer: `<cart-drawer><div class="mini-cart"><div class="line">Scarf</div></div></cart-drawer>`,
      }),
      { currency: "GBP", items: [{ product_id: 11, variant_id: 22, quantity: 1 }] },
    );
    expect(window.document.querySelector("[data-saved-items-drawer-save]")).toBeNull();
    expect(window.document.querySelector(".mini-cart")?.textContent).toContain("Scarf");
  });

  it("AC-6 shows no drawer control when the market is off", async () => {
    const { window } = await loadDrawer(
      pageHtml({
        savingAvailable: false,
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
      }),
      {
        currency: "GBP",
        items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
      },
    );
    expect(window.document.querySelector("[data-saved-items-drawer-save]")).toBeNull();
  });

  it("AC-7 records surface bag drawer and keeps it distinct from bag", async () => {
    expect(isAllowedSurface("bag drawer")).toBe(true);
    expect(isAllowedSurface("bag")).toBe(true);
    process.env.KLAVIYO_API_KEY = "pk_test";
    vi.mocked(enqueueOutboxEntry).mockResolvedValue("evt-bag-drawer");
    vi.mocked(addItem).mockResolvedValue({
      list: [
        {
          p: "11",
          v: "22",
          t: "2027-01-01T12:00:00.000Z",
          i: null,
          s: "storefront",
          w: "bag drawer",
          pr: { amount: "18", currency: "GBP" },
        },
      ],
      removed: null,
    });
    const query = signAppProxyQuery(
      {
        shop: "shop-name.myshopify.com",
        logged_in_customer_id: "42",
        path_prefix: "/apps/saved-items",
        timestamp: "1317327555",
      },
      "hush",
    );
    const response = await handleSaveRequest(
      new Request(`https://app.example/apps/saved-items/save?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "acb9f40e6001",
          productId: "11",
          variantId: "22",
          surface: "bag drawer",
          priceWhenSaved: { amount: "18", currency: "GBP" },
        }),
      }),
      "hush",
      async () => ({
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
      }),
      1317327555,
    );
    expect(response.status).toBe(200);
    expect(addItem).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      "acb9f40e6001",
      expect.objectContaining({ w: "bag drawer" }),
      expect.anything(),
    );
    expect(recordSavedItemSaved).toHaveBeenCalledWith(
      expect.anything(),
      "42",
      expect.objectContaining({ surface: "bag drawer", productId: "11", variantId: "22" }),
      expect.anything(),
      null,
    );

    const drawerEvent = vi.mocked(recordSavedItemSaved).mock.calls[0]?.[2] as {
      productId: string;
      variantId: string;
      marketKey: string;
      surface: string;
      priceWhenSaved: { amount: string; currency: string } | null;
    };
    const pdpPayload = buildEventPayload({
      productId: "11",
      variantId: "22",
      productTitle: null,
      priceWhenSaved: { amount: "18", currency: "GBP" },
      marketKey: "acb9f40e6001",
      language: null,
      source: "storefront",
      surface: "pdp",
      savedAt: "2027-01-01T12:00:00.000Z",
      historical: false,
    });
    const drawerPayload = buildEventPayload({
      productId: drawerEvent.productId,
      variantId: drawerEvent.variantId,
      productTitle: null,
      priceWhenSaved: drawerEvent.priceWhenSaved,
      marketKey: drawerEvent.marketKey,
      language: null,
      source: "storefront",
      surface: drawerEvent.surface,
      savedAt: "2027-01-01T12:00:00.000Z",
      historical: false,
    });
    const bagPayload = buildEventPayload({
      productId: "11",
      variantId: "22",
      productTitle: null,
      priceWhenSaved: { amount: "18", currency: "GBP" },
      marketKey: "acb9f40e6001",
      language: null,
      source: "storefront",
      surface: "bag",
      savedAt: "2027-01-01T12:00:00.000Z",
      historical: false,
    });
    expect(Object.keys(drawerPayload).sort()).toEqual(Object.keys(pdpPayload).sort());
    expect(drawerPayload).toMatchObject({
      shopify_product_id: pdpPayload.shopify_product_id,
      shopify_variant_id: pdpPayload.shopify_variant_id,
      surface: "bag drawer",
    });
    expect(drawerPayload.surface).not.toBe("bag");
    expect(bagPayload.surface).toBe("bag");
    const savedEnqueue = vi.mocked(enqueueOutboxEntry).mock.calls.find(
      (call) => call[1]?.eventType === "Saved Item",
    );
    expect(savedEnqueue?.[1]?.payload).toMatchObject({
      shopify_product_id: "11",
      shopify_variant_id: "22",
      surface: "bag drawer",
    });
    expect(savedEnqueue?.[1]?.payload?.surface).not.toBe("bag");

    const drawerSave = await loadDrawer(
      pageHtml({
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
      }),
      {
        currency: "GBP",
        items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
      },
    );
    await vi.waitFor(() => {
      expect(drawerSave.window.document.querySelector("[data-saved-items-drawer-toggle]")).toBeTruthy();
    });
    (drawerSave.window.document.querySelector("[data-saved-items-drawer-toggle]") as unknown as { click: () => void }).click();
    const drawerPublish = drawerSave.published.find((entry) => entry.name === "saved_items:save");
    expect(drawerPublish?.data.surface).toBe("bag drawer");
    expect(drawerPublish?.data.product_id).toBe("11");
    expect(drawerPublish?.data.variant_id).toBe("22");

    const pdpSave = await loadDrawer(
      pageHtml({
        extra: pdpBlock(),
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
      }),
      {
        currency: "GBP",
        items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
      },
    );
    (pdpSave.window.document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }).click();
    const pdpPublish = pdpSave.published.find((entry) => entry.name === "saved_items:save");
    expect(pdpPublish?.data.surface).toBe("pdp");
    expect(Object.keys(drawerPublish?.data ?? {}).sort()).toEqual(
      Object.keys(pdpPublish?.data ?? {}).sort(),
    );
  });

  it("places no controls when a row index or variant hint cannot be trusted", async () => {
    const cart = {
      currency: "GBP",
      items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
    };
    for (const row of [
      drawerRow({ index: "1bad", variantId: "22", name: "Scarf" }),
      drawerRow({ index: 1, variantId: "22", name: "Scarf", hint: null }),
      drawerRow({ index: 1, variantId: "22", name: "Scarf", hint: "99" }),
    ]) {
      const { window } = await loadDrawer(pageHtml({ drawer: drawerHtml(row) }), cart);
      expect(window.document.querySelector("[data-saved-items-drawer-save]")).toBeNull();
    }
  });

  it("repaints an existing drawer control after a save made outside the drawer", async () => {
    const { window } = await loadDrawer(
      pageHtml({
        extra: pdpBlock(),
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
      }),
      {
        currency: "GBP",
        items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
      },
    );
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-drawer-save] [data-saved-items-label]")?.textContent).toBe("Save item");
    });
    (window.document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }).click();
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-drawer-save] [data-saved-items-label]")?.textContent).toBe("Saved");
    });
  });

  function holdSaves(window: Window) {
    const releases: Array<(value: unknown) => void> = [];
    const original = window.fetch.bind(window);
    window.fetch = ((input: string, init?: { method?: string; body?: string }) => {
      if (String(input).indexOf("/apps/saved-items/save") >= 0) {
        return new Promise((resolve) => {
          releases.push(resolve);
        }).then(() => original(input, init));
      }
      return original(input, init);
    }) as typeof window.fetch;
    return {
      count: () => releases.length,
      releaseAll: () => {
        for (const release of releases) release({});
      },
    };
  }

  it("keeps one membership when two lines of the same product are saved together", async () => {
    const { window, calls } = await loadDrawer(
      pageHtml({
        signedIn: true,
        drawer: drawerHtml(
          drawerRow({ index: 1, variantId: "22", name: "Hoodie" }) +
            drawerRow({ index: 2, variantId: "22", name: "Hoodie" }),
        ),
      }),
      {
        currency: "GBP",
        items: [
          { product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 },
          { product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 },
        ],
      },
    );
    const held = holdSaves(window);
    await vi.waitFor(() => {
      expect(window.document.querySelectorAll("[data-saved-items-drawer-toggle]")).toHaveLength(2);
    });
    const buttons = [...window.document.querySelectorAll("[data-saved-items-drawer-toggle]")] as unknown as Array<{ click: () => void }>;
    buttons[0]?.click();
    buttons[1]?.click();
    expect(held.count()).toBe(1);
    held.releaseAll();
    await vi.waitFor(() => {
      expect(calls.filter((call) => call.url.indexOf("/apps/saved-items/save") >= 0)).toHaveLength(1);
    });
    const live = JSON.parse(
      window.document.querySelector("[data-saved-items-state]")?.textContent || "{}",
    ) as { items: Array<{ p: string }> };
    expect(live.items.filter((item) => item.p === "11")).toHaveLength(1);
  });

  it("keeps one membership when a product is saved from the page and the drawer together", async () => {
    for (const order of ["page-first", "drawer-first"] as const) {
      const { window, calls } = await loadDrawer(
        pageHtml({
          signedIn: true,
          extra: pdpBlock(),
          drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
        }),
        {
          currency: "GBP",
          items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
        },
      );
      const held = holdSaves(window);
      await vi.waitFor(() => {
        expect(window.document.querySelector("[data-saved-items-drawer-toggle]")).toBeTruthy();
      });
      const pageButton = window.document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void };
      const drawerButton = window.document.querySelector("[data-saved-items-drawer-toggle]") as unknown as { click: () => void };
      if (order === "page-first") {
        pageButton.click();
        drawerButton.click();
      } else {
        drawerButton.click();
        pageButton.click();
      }
      expect(held.count()).toBe(1);
      held.releaseAll();
      await vi.waitFor(() => {
        expect(calls.filter((call) => call.url.indexOf("/apps/saved-items/save") >= 0)).toHaveLength(1);
      });
      const live = JSON.parse(
        window.document.querySelector("[data-saved-items-state]")?.textContent || "{}",
      ) as { items: Array<{ p: string }>; count: number };
      expect(live.items.filter((item) => item.p === "11")).toHaveLength(1);
      expect(live.count).toBe(1);
    }
  });

  it("clears drawer pending presentation after a page save settles across a re-render", async () => {
    const cart = {
      currency: "GBP",
      items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
    };
    const { window } = await loadDrawer(
      pageHtml({
        signedIn: true,
        extra: pdpBlock(),
        drawer: drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
      }),
      cart,
    );
    const held = holdSaves(window);
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-drawer-toggle]")).toBeTruthy();
    });
    (window.document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }).click();
    expect(held.count()).toBe(1);
    const host = window.document.querySelector("#CartDrawer") as unknown as { innerHTML: string };
    host.innerHTML = `<table><tbody>${drawerRow({ index: 1, variantId: "22", name: "Scarf" })}</tbody></table>`;
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-drawer-toggle]")?.getAttribute("aria-disabled")).toBe("true");
    });
    held.releaseAll();
    await vi.waitFor(() => {
      const block = window.document.querySelector("[data-saved-items-drawer-save]");
      const button = window.document.querySelector("[data-saved-items-drawer-toggle]");
      expect(block?.querySelector("[data-saved-items-label]")?.textContent).toBe("Saved");
      expect(block?.getAttribute("data-pending")).toBeNull();
      expect(button?.getAttribute("aria-disabled")).toBeNull();
    });
    const core = (window as unknown as { SavedItemsUICore: { isPending: (id: string) => boolean } }).SavedItemsUICore;
    expect(core.isPending("11")).toBe(false);
  });

  it("places controls when the cart drawer host is inserted after ready", async () => {
    const { window } = await loadDrawer(
      pageHtml({ drawer: "" }),
      {
        currency: "GBP",
        items: [{ product_id: 11, variant_id: 22, id: 22, final_price: 1800, quantity: 1 }],
      },
    );
    expect(window.document.querySelector("cart-drawer")).toBeNull();
    window.document.body.insertAdjacentHTML(
      "beforeend",
      drawerHtml(drawerRow({ index: 1, variantId: "22", name: "Scarf" })),
    );
    await vi.waitFor(() => {
      expect(window.document.querySelector("[data-saved-items-drawer-save]")).toBeTruthy();
    });
  });
});
