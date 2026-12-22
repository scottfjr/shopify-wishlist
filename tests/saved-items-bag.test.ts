import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { Liquid } from "liquidjs";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

type FetchCall = { url: string; method: string; body: string };

function readAsset(name: string) {
  return readFileSync(join(root, "extensions/saved-items/assets", name), "utf8");
}

function productFixture(options: {
  id: string;
  title: string;
  variant?: string;
  available?: boolean;
}) {
  const variantId = options.variant || `${options.id}1`;
  return {
    id: `gid://shopify/Product/${options.id}`,
    title: options.title,
    handle: options.title.toLowerCase(),
    availableForSale: options.available !== false,
    featuredImage: { url: "https://cdn.example/p.jpg", altText: options.title },
    options: [
      { name: "Colour", optionValues: [{ name: "Navy" }] },
      { name: "Size", optionValues: [{ name: "M" }, { name: "L" }] },
    ],
    variants: {
      pageInfo: { hasNextPage: false, endCursor: null as string | null },
      nodes: [
        {
          id: `gid://shopify/ProductVariant/${variantId}`,
          availableForSale: options.available !== false,
          price: { amount: "20.0", currencyCode: "GBP" },
          compareAtPrice: null,
          selectedOptions: [
            { name: "Colour", value: "Navy" },
            { name: "Size", value: "M" },
          ],
          image: { url: "https://cdn.example/p.jpg", altText: options.title },
        },
        {
          id: `gid://shopify/ProductVariant/${options.id}2`,
          availableForSale: true,
          price: { amount: "20.0", currencyCode: "GBP" },
          compareAtPrice: null,
          selectedOptions: [
            { name: "Colour", value: "Navy" },
            { name: "Size", value: "L" },
          ],
          image: null,
        },
      ],
    },
  };
}

function pageHtml(options: {
  signedIn: boolean;
  items: Array<Record<string, unknown>>;
}) {
  const state = {
    marketKey: "640264ab53e5",
    signedIn: options.signedIn,
    items: options.signedIn ? options.items : [],
    count: options.items.length,
    limit: 250,
    savingAvailable: true,
    resolutionFailed: false,
    proxyPath: "/apps/saved-items",
    strings: {},
  };
  return `
    <div data-saved-items-state>${JSON.stringify(state)}</div>
    <section
      data-saved-items-page
      data-country="GB"
      data-language="EN"
      data-storefront-path="/api/2026-07/graphql.json"
      data-unavailable-items="show"
      data-empty-link="/"
    >
      <p data-saved-items-page-status hidden></p>
      <div data-saved-items-page-list></div>
      <div data-saved-items-page-empty hidden></div>
      <template data-saved-items-page-labels>
        <span data-label-remove>Remove</span>
        <span data-label-size>Size</span>
        <span data-label-unavailable>No longer available</span>
        <span data-label-oos>Out of stock</span>
        <span data-label-cheaper>Now cheaper</span>
        <span data-label-loading>Loading saved item</span>
        <span data-label-failed>This item could not be loaded.</span>
        <span data-label-colour>Colour</span>
        <span data-label-failed-write>Failed</span>
        <span data-label-retry>Try again</span>
        <span data-label-move>Move to bag</span>
        <span data-label-choose-size>Choose a size before moving this item to the bag.</span>
        <span data-label-moved>Added to bag</span>
        <span data-label-sold-out>That size sold out.</span>
        <span data-label-max>The maximum quantity of this item is already in the bag.</span>
        <span data-label-full>The bag is full.</span>
        <span data-label-bag-failed>Could not add this item to the bag. Please try again.</span>
      </template>
    </section>
  `;
}

function loadSavedPage(html: string) {
  const window = new Window({ url: "https://shop.example/pages/saved" });
  window.document.body.innerHTML = html;
  (window as unknown as { Shopify: { routes: { root: string } } }).Shopify = {
    routes: { root: "/" },
  };
  (globalThis as unknown as { window: Window }).window = window;
  (globalThis as unknown as { document: typeof window.document }).document =
    window.document;
  delete require.cache[
    require.resolve("../extensions/saved-items/assets/saved-items.js")
  ];
  require("../extensions/saved-items/assets/saved-items.js");
  window.eval(readAsset("saved-items-catalog.js"));
  window.eval(readAsset("saved-items-page-options.js"));
  window.eval(readAsset("saved-items-page-render.js"));
  window.eval(readAsset("saved-items-page-ui.js"));
  window.eval(readAsset("saved-items-page-bag.js"));
  return window;
}

function cartHtml(options: {
  signedIn: boolean;
  lines: Array<Record<string, unknown>>;
  containers: string;
}) {
  const state = {
    marketKey: "640264ab53e5",
    signedIn: options.signedIn,
    items: [],
    count: 0,
    limit: 250,
    savingAvailable: true,
    resolutionFailed: false,
    proxyPath: "/apps/saved-items",
    strings: {},
  };
  return `
    <div data-saved-items-state>${JSON.stringify(state)}</div>
    <div
      data-saved-items-cart
      data-line-selector=".cart-item"
      data-line-key-selector="[data-quantity-line-key]"
    >
      <script type="application/json" data-saved-items-cart-lines>${JSON.stringify(options.lines)}</script>
      <template data-saved-items-cart-labels>
        <span data-label-move>Move to saved items</span>
        <span data-label-failed>Could not move this item to saved items. Please try again.</span>
        <span data-label-saved>Item saved</span>
        <span data-label-removed-oldest>Saved. The oldest item, product {product}, was removed to make room.</span>
      </template>
    </div>
    ${options.containers}
  `;
}

function loadCart(html: string) {
  const window = new Window({ url: "https://shop.example/cart" });
  window.document.body.innerHTML = html;
  (window as unknown as { Shopify: { routes: { root: string } } }).Shopify = {
    routes: { root: "/" },
  };
  (globalThis as unknown as { window: Window }).window = window;
  (globalThis as unknown as { document: typeof window.document }).document =
    window.document;
  delete require.cache[
    require.resolve("../extensions/saved-items/assets/saved-items.js")
  ];
  require("../extensions/saved-items/assets/saved-items.js");
  window.eval(readAsset("saved-items-cart-ui.js"));
  return window;
}

describe("bag moves", () => {
  const fetches: FetchCall[] = [];

  afterEach(() => {
    fetches.length = 0;
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    vi.restoreAllMocks();
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
  });

  function mockFetch(
    window: Window,
    handler: (call: FetchCall) => unknown,
  ) {
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      const call = {
        url: String(input),
        method: init?.method || "GET",
        body: String(init?.body || ""),
      };
      fetches.push(call);
      const payload = await handler(call);
      if (payload instanceof Error) throw payload;
      if (payload && typeof payload === "object" && "status" in (payload as object) && "body" in (payload as object)) {
        const refused = payload as { status: number; body: unknown };
        return new Response(JSON.stringify(refused.body), {
          status: refused.status,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof window.fetch;
  }

  it("AC-1/6 moves a confirmed size to the bag and leaves the saved list untouched", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: { amount: "20.00", currency: "GBP" },
    };
    const window = new Window({ url: "https://shop.example/pages/saved" });
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify([item]));
    window.document.body.innerHTML = pageHtml({ signedIn: false, items: [item] });
    (window as unknown as { Shopify: { routes: { root: string } } }).Shopify = {
      routes: { root: "/" },
    };
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document =
      window.document;
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-catalog.js"));
    window.eval(readAsset("saved-items-page-options.js"));
    window.eval(readAsset("saved-items-page-render.js"));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, quantity: 1, variant_id: 111 };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    window.eval(readAsset("saved-items-page-ui.js"));
    window.eval(readAsset("saved-items-page-bag.js"));
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-page-bag]")).toBeTruthy(),
    );
    (
      window.document.querySelector(
        "[data-saved-items-page-bag]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Added to bag"),
    );
    const add = fetches.find((call) => call.url.includes("cart/add.js"));
    expect(add).toBeTruthy();
    expect(JSON.parse(add!.body)).toEqual({ id: "111", quantity: 1 });
    expect(fetches.every((call) => !call.url.includes("/apps/"))).toBe(true);
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"t":"2026-12-22T10:00:00.000Z"',
    );
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"v":"111"',
    );
  });

  it("AC-2 asks for a size and adds nothing when none is confirmed", async () => {
    const item = {
      p: "11",
      v: null,
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = loadSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("cart should not be called");
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-size]")).toBeTruthy(),
    );
    (
      window.document.querySelector(
        "[data-saved-items-page-bag]",
      ) as unknown as { click: () => void }
    ).click();
    expect(window.document.body.textContent).toContain(
      "Choose a size before moving this item to the bag.",
    );
    expect(fetches.every((call) => !call.url.includes("cart/add.js"))).toBe(true);

    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as { value: string; dispatchEvent: (event: unknown) => void };
    select.value = "112";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    mockFetch(window, (call) => {
      if (call.url.includes("/size")) return { items: [{ p: "11", v: "112" }], count: 1 };
      if (call.url.includes("cart/add.js")) return { id: 112, quantity: 1 };
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    await vi.waitFor(() =>
      expect(
        (
          window.document.querySelector("[data-saved-items-size]") as unknown as {
            value: string;
          }
        ).value,
      ).toBe("112"),
    );
    (
      window.document.querySelector(
        "[data-saved-items-page-bag]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(fetches.some((call) => call.url.includes("cart/add.js"))).toBe(true),
    );
    const add = fetches.find((call) => call.url.includes("cart/add.js"));
    expect(JSON.parse(add!.body)).toEqual({ id: "112", quantity: 1 });
  });

  it("AC-3 shows the sold-out refusal and refreshes availability", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = loadSavedPage(pageHtml({ signedIn: true, items: [item] }));
    let soldOut = false;
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        soldOut = true;
        return {
          status: 422,
          body: {
            status: 422,
            message: "Cart Error",
            description: "The product 'Coat - M' is already sold out.",
          },
        };
      }
      return {
        data: {
          nodes: [productFixture({ id: "11", title: "Coat", available: !soldOut })],
        },
      };
    });
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-page-bag]")).toBeTruthy(),
    );
    (
      window.document.querySelector(
        "[data-saved-items-page-bag]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("That size sold out."),
    );
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Out of stock"),
    );
    expect(window.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
    expect(fetches.every((call) => !call.url.includes("/remove"))).toBe(true);
  });

  it("AC-4 shows the maximum-quantity refusal", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = loadSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return {
          status: 422,
          body: {
            description: "The maximum quantity of this item is already in your cart.",
          },
        };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-page-bag]")).toBeTruthy(),
    );
    (
      window.document.querySelector(
        "[data-saved-items-page-bag]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "The maximum quantity of this item is already in the bag.",
      ),
    );
  });

  it("AC-5 uses the general message when the add request gets no answer", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = loadSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("network");
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-page-bag]")).toBeTruthy(),
    );
    (
      window.document.querySelector(
        "[data-saved-items-page-bag]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(window.document.body.textContent).not.toContain("That size sold out.");
    expect(window.document.body.textContent).not.toContain(
      "The maximum quantity of this item is already in the bag.",
    );
  });

  it("AC-7 shows a control only for a uniquely associated cart line", () => {
    const window = loadCart(
      cartHtml({
        signedIn: false,
        lines: [
          {
            key: "111:aaa",
            variantId: 111,
            productId: 11,
            price: { amount: 20, currency: "GBP" },
          },
          {
            key: "222:bbb",
            variantId: 222,
            productId: 22,
            price: { amount: 15, currency: "GBP" },
          },
        ],
        containers: `
          <div class="cart-item" id="one">
            <input data-quantity-line-key="111:aaa" data-quantity-variant-id="111" value="1" />
          </div>
          <div class="cart-item" id="two">
            <input data-quantity-variant-id="222" value="1" />
          </div>
          <div class="cart-item" id="dup-a">
            <input data-quantity-line-key="222:bbb" value="1" />
          </div>
          <div class="cart-item" id="dup-b">
            <input data-quantity-line-key="222:bbb" value="1" />
          </div>
        `,
      }),
    );
    expect(
      window.document.querySelector("#one [data-saved-items-cart-move]"),
    ).toBeTruthy();
    expect(
      window.document.querySelector("#two [data-saved-items-cart-move]"),
    ).toBeNull();
    expect(
      window.document.querySelector("#dup-a [data-saved-items-cart-move]"),
    ).toBeNull();
    expect(
      window.document.querySelector("#dup-b [data-saved-items-cart-move]"),
    ).toBeNull();
  });

  it("AC-8/11 saves the bag line first and removes it only after the write", async () => {
    const window = loadCart(
      cartHtml({
        signedIn: false,
        lines: [
          {
            key: "111:aaa",
            variantId: 111,
            productId: 11,
            price: { amount: 20, currency: "GBP" },
          },
        ],
        containers: `
          <div class="cart-item" id="one">
            <input data-quantity-line-key="111:aaa" value="1" />
          </div>
        `,
      }),
    );
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    mockFetch(window, (call) => {
      if (call.url.includes("cart/change.js")) return { items: [] };
      throw new Error("unexpected " + call.url);
    });
    (
      window.document.querySelector(
        "[data-saved-items-cart-move]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<Record<string, unknown>>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      p: "11",
      v: "111",
      w: "bag",
      pr: { amount: "20", currency: "GBP" },
    });
    const change = fetches.find((call) => call.url.includes("cart/change.js"));
    expect(change).toBeTruthy();
    expect(JSON.parse(change!.body)).toEqual({ id: "111:aaa", quantity: 0 });
    expect(fetches.every((call) => !call.url.includes("/apps/"))).toBe(true);
  });

  it("AC-9 leaves the bag line in place when the save fails", async () => {
    const window = loadCart(
      cartHtml({
        signedIn: true,
        lines: [
          {
            key: "111:aaa",
            variantId: 111,
            productId: 11,
            price: { amount: 20, currency: "GBP" },
          },
        ],
        containers: `
          <div class="cart-item" id="one">
            <input data-quantity-line-key="111:aaa" value="1" />
          </div>
        `,
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/save")) {
        return { status: 503, body: { error: "unavailable" } };
      }
      throw new Error("cart should not change");
    });
    (
      window.document.querySelector(
        "[data-saved-items-cart-move]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Could not move this item to saved items. Please try again.",
      ),
    );
    expect(fetches.some((call) => call.url.includes("cart/change.js"))).toBe(false);
    expect(window.document.querySelector("#one")).toBeTruthy();
  });

  it("AC-8 signed-in save uses the existing save route and the line price", async () => {
    const window = loadCart(
      cartHtml({
        signedIn: true,
        lines: [
          {
            key: "111:aaa",
            variantId: 111,
            productId: 11,
            price: { amount: 20, currency: "GBP" },
          },
        ],
        containers: `
          <div class="cart-item" id="one">
            <input data-quantity-line-key="111:aaa" value="1" />
          </div>
        `,
      }),
    );
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    mockFetch(window, (call) => {
      if (call.url.includes("/save")) {
        return { items: [{ p: "11", v: "111" }], count: 1, removed: null };
      }
      if (call.url.includes("cart/change.js")) return { items: [] };
      throw new Error("unexpected " + call.url);
    });
    (
      window.document.querySelector(
        "[data-saved-items-cart-move]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    const save = fetches.find((call) => call.url.includes("/save"));
    expect(JSON.parse(save!.body)).toMatchObject({
      productId: "11",
      variantId: "111",
      surface: "bag",
      priceWhenSaved: { amount: "20", currency: "GBP" },
    });
    expect(fetches.some((call) => call.url.includes("/remove"))).toBe(false);
  });

  it("AC-10 updates an existing saved entry and then removes the bag line", async () => {
    const window = loadCart(
      cartHtml({
        signedIn: false,
        lines: [
          {
            key: "112:ccc",
            variantId: 112,
            productId: 11,
            price: { amount: 20, currency: "GBP" },
          },
        ],
        containers: `
          <div class="cart-item" id="one">
            <input data-quantity-line-key="112:ccc" value="1" />
          </div>
        `,
      }),
    );
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "11",
          v: "111",
          t: "2026-12-22T10:00:00.000Z",
          pr: { amount: "18.00", currency: "GBP" },
        },
      ]),
    );
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    mockFetch(window, () => ({ items: [] }));
    (
      window.document.querySelector(
        "[data-saved-items-cart-move]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<Record<string, unknown>>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ p: "11", v: "112", w: "bag" });
  });

  it("stores a null price when the bag line price cannot be read", async () => {
    const window = loadCart(
      cartHtml({
        signedIn: false,
        lines: [
          {
            key: "111:aaa",
            variantId: 111,
            productId: 11,
            price: null,
          },
        ],
        containers: `
          <div class="cart-item" id="one">
            <input data-quantity-line-key="111:aaa" value="1" />
          </div>
        `,
      }),
    );
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    mockFetch(window, () => ({ items: [] }));
    (
      window.document.querySelector(
        "[data-saved-items-cart-move]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ pr: unknown }>;
    expect(stored[0]?.pr).toBeNull();
  });
});

describe("cart Liquid", () => {
  it("emits cart line keys, variants, and rendered prices", async () => {
    const locales = JSON.parse(
      readFileSync(
        join(root, "extensions/saved-items/locales/en.default.json"),
        "utf8",
      ),
    ) as Record<string, string>;
    const engine = new Liquid({ strictFilters: true, strictVariables: false });
    engine.registerFilter("t", (key: string) => locales[key] ?? key);
    const source = readFileSync(
      join(root, "extensions/saved-items/blocks/saved-items-cart.liquid"),
      "utf8",
    ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, "");
    const html = await engine.parseAndRender(source, {
      cart: {
        currency: { iso_code: "GBP" },
        items: [
          {
            key: "111:aaa",
            variant_id: 111,
            product_id: 11,
            final_price: 1999,
          },
        ],
      },
      localization: {
        market: {
          metafields: { $app: { saved_items_key: { value: "640264ab53e5" } } },
        },
      },
      block: { settings: {} },
    });
    const jsonMatch = html.match(
      /<script type="application\/json" data-saved-items-cart-lines>([\s\S]*?)<\/script>/,
    );
    expect(JSON.parse(jsonMatch![1])).toEqual([
      {
        key: "111:aaa",
        variantId: 111,
        productId: 11,
        price: { amount: 19.99, currency: "GBP" },
      },
    ]);
    expect(html).toContain('data-line-selector=".cart-item"');
    expect(html).toContain("data-quantity-line-key");
  });
});
