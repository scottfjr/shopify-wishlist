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
  sized?: boolean;
}) {
  const variantId = options.variant || `${options.id}1`;
  const sized = options.sized !== false;
  return {
    id: `gid://shopify/Product/${options.id}`,
    title: options.title,
    handle: options.title.toLowerCase(),
    availableForSale: options.available !== false,
    featuredImage: { url: "https://cdn.example/p.jpg", altText: options.title },
    options: sized
      ? [
          { name: "Colour", optionValues: [{ name: "Navy" }] },
          { name: "Size", optionValues: [{ name: "M" }, { name: "L" }] },
        ]
      : [{ name: "Title", optionValues: [{ name: "Default Title" }] }],
    variants: {
      pageInfo: { hasNextPage: false, endCursor: null as string | null },
      nodes: sized
        ? [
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
          ]
        : [
            {
              id: `gid://shopify/ProductVariant/${variantId}`,
              availableForSale: options.available !== false,
              price: { amount: "20.0", currencyCode: "GBP" },
              compareAtPrice: null,
              selectedOptions: [{ name: "Title", value: "Default Title" }],
              image: { url: "https://cdn.example/p.jpg", altText: options.title },
            },
          ],
    },
  };
}

function pageHtml(options: {
  signedIn: boolean;
  items: Array<Record<string, unknown>>;
  timeout?: string;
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
      ${options.timeout ? `data-timeout="${options.timeout}"` : ""}
      data-empty-link="/"
      data-cart-sections="cart-drawer,cart-icon-bubble"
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
        <span data-label-market>This item isn't available in this market.</span>
        <span data-label-bag-failed>Could not add this item to the bag. Please try again.</span>
      </template>
    </section>
  `;
}

function prepareSavedPage(html: string, guestItems?: Array<Record<string, unknown>>) {
  const window = new Window({ url: "https://shop.example/pages/saved" });
  if (guestItems) {
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify(guestItems),
    );
  }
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
  return window;
}

function startSavedPage(window: Window) {
  window.eval(readAsset("saved-items-stage.js"));
  window.eval(readAsset("saved-items-page-ui.js"));
  window.eval(readAsset("saved-items-page-undo.js"));
  window.eval(readAsset("saved-items-page-manage.js"));
  window.eval(readAsset("saved-items-page-bag-refresh.js"));
  window.eval(readAsset("saved-items-page-bag.js"));
}

function cartHtml(options: {
  signedIn: boolean;
  lines: Array<Record<string, unknown>>;
  containers: string;
  lineSelector?: string;
  keySelector?: string;
  limit?: unknown;
}) {
  const state = {
    marketKey: "640264ab53e5",
    signedIn: options.signedIn,
    items: [],
    count: 0,
    limit: options.limit ?? 250,
    savingAvailable: true,
    resolutionFailed: false,
    proxyPath: "/apps/saved-items",
    strings: {},
  };
  return `
    <div data-saved-items-state>${JSON.stringify(state)}</div>
    <div
      data-saved-items-cart
      data-line-selector="${options.lineSelector || "#main-cart-items .cart-item"}"
      data-line-key-selector="${options.keySelector || "[data-quantity-line-key]"}"
      data-currency="GBP"
    >
      <script type="application/json" data-saved-items-cart-lines>${JSON.stringify(options.lines)}</script>
      <template data-saved-items-cart-labels>
        <span data-label-move>Move to saved items</span>
        <span data-label-failed>Could not move this item to saved items. Please try again.</span>
        <span data-label-saved-unremoved>Saved, but this item could not be confirmed as removed from the bag.</span>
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
  window.eval(readAsset("saved-items-cart-associate.js"));
  window.eval(readAsset("saved-items-cart-move.js"));
  window.eval(readAsset("saved-items-cart-ui.js"));
  return window;
}

function click(window: Window, selector: string) {
  (
    window.document.querySelector(selector) as unknown as { click: () => void }
  ).click();
}

function storedGuest(window: Window) {
  return JSON.parse(
    window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
  ) as Array<Record<string, unknown>>;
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
    handler: (call: FetchCall, init?: RequestInit) => unknown,
  ) {
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      const call = {
        url: String(input),
        method: init?.method || "GET",
        body: String(init?.body || ""),
      };
      fetches.push(call);
      const payload = await handler(call, init);
      if (payload instanceof Error) throw payload;
      if (payload && typeof payload === "object" && "hangBody" in (payload as object)) {
        return {
          ok: true,
          status: 200,
          json: () =>
            new Promise((_, reject) => {
              init?.signal?.addEventListener("abort", () => {
                reject(new Error("stalled"));
              });
            }),
        } as unknown as Response;
      }
      if (
        payload &&
        typeof payload === "object" &&
        "status" in (payload as object) &&
        "body" in (payload as object)
      ) {
        const refused = payload as { status: number; body: unknown };
        return new Response(JSON.stringify(refused.body), {
          status: refused.status,
          headers: { "content-type": "application/json" },
        });
      }
      if (payload && typeof payload === "object" && "raw" in (payload as object)) {
        const raw = payload as { status?: number; raw: string };
        return new Response(raw.raw, {
          status: raw.status || 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof window.fetch;
  }

  function catalogue(call: FetchCall, product = productFixture({ id: "11", title: "Coat" })) {
    if (call.url.includes("graphql")) {
      return { data: { nodes: [product] } };
    }
    return null;
  }

  async function readyMove(window: Window) {
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-page-bag]")).toBeTruthy(),
    );
  }

  it("AC-1/6 moves a confirmed size to the bag and leaves the saved list untouched", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: { amount: "20.00", currency: "GBP" },
    };
    const window = prepareSavedPage(pageHtml({ signedIn: false, items: [item] }), [
      item,
    ]);
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, quantity: 1, variant_id: 111 };
      }
      return catalogue(call) || { data: { nodes: [] } };
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Added to bag"),
    );
    const add = fetches.find((call) => call.url.includes("cart/add.js"));
    expect(add).toBeTruthy();
    expect(JSON.parse(add!.body)).toEqual({
      id: "111",
      quantity: 1,
      properties: { _saved_items: "1" },
    });
    expect(fetches.every((call) => !call.url.includes("/apps/"))).toBe(true);
    expect(storedGuest(window)).toEqual([
      expect.objectContaining({
        p: "11",
        v: "111",
        t: "2026-12-22T10:00:00.000Z",
        pr: { amount: "20.00", currency: "GBP" },
      }),
    ]);
  });

  it("AC-2 asks for a size and adds nothing when none is confirmed", async () => {
    const item = {
      p: "11",
      v: null,
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("cart should not be called");
      }
      if (call.url.includes("/size")) {
        return { items: [{ p: "11", v: "112" }], count: 1 };
      }
      return catalogue(call) || { data: { nodes: [] } };
    });
    startSavedPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-size]")).toBeTruthy(),
    );
    click(window, "[data-saved-items-page-bag]");
    expect(window.document.body.textContent).toContain(
      "Choose a size before moving this item to the bag.",
    );
    expect(fetches.every((call) => !call.url.includes("cart/add.js"))).toBe(true);

    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as { value: string; dispatchEvent: (event: unknown) => void };
    select.value = "112";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    await vi.waitFor(() =>
      expect(
        fetches.some((call) => call.url.includes("/size")),
      ).toBe(true),
    );
    const sizeWrite = fetches.find((call) => call.url.includes("/size"));
    expect(JSON.parse(sizeWrite!.body)).toMatchObject({
      productId: "11",
      variantId: "112",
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
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 112, quantity: 1, variant_id: 112 };
      }
      if (call.url.includes("/size")) {
        return { items: [{ p: "11", v: "112" }], count: 1 };
      }
      return catalogue(call) || { data: { nodes: [] } };
    });
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(fetches.some((call) => call.url.includes("cart/add.js"))).toBe(true),
    );
    const add = fetches.find((call) => call.url.includes("cart/add.js"));
    expect(JSON.parse(add!.body)).toEqual({
      id: "112",
      quantity: 1,
      properties: { _saved_items: "1" },
    });
  });

  it("AC-2 guest asks for a size and writes the chosen size before the add", async () => {
    const item = {
      p: "11",
      v: null,
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: false, items: [item] }), [
      item,
    ]);
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 112, quantity: 1, variant_id: 112 };
      }
      return catalogue(call) || { data: { nodes: [] } };
    });
    startSavedPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-size]")).toBeTruthy(),
    );
    click(window, "[data-saved-items-page-bag]");
    expect(window.document.body.textContent).toContain(
      "Choose a size before moving this item to the bag.",
    );
    expect(fetches.every((call) => !call.url.includes("cart/add.js"))).toBe(true);
    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as { value: string; dispatchEvent: (event: unknown) => void };
    select.value = "112";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(storedGuest(window)[0]?.v).toBe("112"));
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(fetches.some((call) => call.url.includes("cart/add.js"))).toBe(true),
    );
    expect(JSON.parse(fetches.find((call) => call.url.includes("cart/add.js"))!.body)).toEqual({
      id: "112",
      quantity: 1,
      properties: { _saved_items: "1" },
    });
  });

  it("does not add from a loading, failed, or unavailable row", async () => {
    const item = {
      p: "11",
      v: "999",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const loading = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(loading, () => new Promise(() => {}));
    startSavedPage(loading);
    await vi.waitFor(() =>
      expect(loading.document.querySelector("[data-saved-items-entry]")).toBeTruthy(),
    );
    expect(loading.document.querySelector("[data-saved-items-page-bag]")).toBeNull();
    expect(loading.document.querySelector("[data-saved-items-page-remove]")).toBeTruthy();

    const failed = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(failed, () => {
      throw new Error("catalogue down");
    });
    startSavedPage(failed);
    await vi.waitFor(() =>
      expect(failed.document.body.textContent).toContain("This item could not be loaded."),
    );
    expect(failed.document.querySelector("[data-saved-items-page-bag]")).toBeNull();
    expect(failed.document.querySelector("[data-saved-items-page-retry]")).toBeTruthy();
    expect(failed.document.querySelector("[data-saved-items-page-remove]")).toBeTruthy();

    const missing = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(missing, (call) => {
      if (call.body.includes("SavedVariant")) return { data: { node: null } };
      return catalogue(call, productFixture({ id: "11", title: "Coat" })) || {};
    });
    startSavedPage(missing);
    await vi.waitFor(() =>
      expect(missing.document.body.textContent).toContain("No longer available"),
    );
    expect(missing.document.querySelector("[data-saved-items-page-bag]")).toBeNull();
    expect(missing.document.querySelector("[data-saved-items-page-remove]")).toBeTruthy();
  });

  it("does not add a selector-less product whose saved variant is not on that product", async () => {
    const item = {
      p: "11",
      v: "999",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("cart should not be called");
      }
      if (call.body.includes("SavedVariant")) return { data: { node: null } };
      return (
        catalogue(call, productFixture({ id: "11", title: "Pin", sized: false })) || {}
      );
    });
    startSavedPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("No longer available"),
    );
    expect(window.document.querySelector("[data-saved-items-page-bag]")).toBeNull();
    expect(fetches.every((call) => !call.url.includes("cart/add.js"))).toBe(true);
  });

  it("AC-5 moves a product-only save of a single-variant product with no prompt", async () => {
    const item = {
      p: "11",
      v: null,
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, quantity: 1, variant_id: 111, product_id: 11 };
      }
      if (call.url.includes("/moved-to-bag")) {
        return { ok: true };
      }
      return (
        catalogue(call, productFixture({ id: "11", title: "Pin", sized: false })) ||
        {}
      );
    });
    startSavedPage(window);
    await readyMove(window);
    expect(window.document.querySelector("[data-saved-items-size]")).toBeNull();
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Added to bag"),
    );
    expect(window.document.body.textContent).not.toContain(
      "Choose a size before moving this item to the bag.",
    );
    const add = fetches.find((call) => call.url.includes("cart/add.js"));
    expect(JSON.parse(add!.body)).toEqual({
      id: "111",
      quantity: 1,
      properties: { _saved_items: "1" },
    });
    const moved = fetches.find((call) => call.url.includes("/moved-to-bag"));
    expect(moved).toBeTruthy();
    expect(JSON.parse(moved!.body)).toMatchObject({
      productId: "11",
      variantId: "111",
      surface: "saved-page",
    });
    expect(window.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
  });

  it("AC-6 shows the sold-out refusal for an out-of-stock single-variant product", async () => {
    const item = {
      p: "11",
      v: null,
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("cart should not be called");
      }
      return (
        catalogue(
          call,
          productFixture({
            id: "11",
            title: "Pin",
            sized: false,
            available: false,
          }),
        ) || {}
      );
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("That size sold out."),
    );
    expect(window.document.body.textContent).not.toContain(
      "Choose a size before moving this item to the bag.",
    );
    expect(window.document.body.textContent).not.toContain(
      "Could not add this item to the bag. Please try again.",
    );
    expect(fetches.every((call) => !call.url.includes("cart/add.js"))).toBe(true);
  });

  it("does not move a single returned variant when pagination metadata is missing", async () => {
    const item = {
      p: "11",
      v: null,
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const product = productFixture({ id: "11", title: "Pin", sized: false });
    delete (product.variants as { pageInfo?: unknown }).pageInfo;
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("cart should not be called");
      }
      return catalogue(call, product) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    expect(window.document.body.textContent).toContain(
      "Choose a size before moving this item to the bag.",
    );
    expect(fetches.every((call) => !call.url.includes("cart/add.js"))).toBe(true);
  });

  it("AC-6 shows the market refusal when cart add cannot find the variant", async () => {
    const item = {
      p: "11",
      v: null,
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return {
          status: 422,
          body: {
            status: 422,
            message: "Cart Error",
            description: "Cannot find variant",
          },
        };
      }
      return (
        catalogue(call, productFixture({ id: "11", title: "Pin", sized: false })) ||
        {}
      );
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "This item isn't available in this market.",
      ),
    );
    expect(window.document.body.textContent).not.toContain(
      "Could not add this item to the bag. Please try again.",
    );
    expect(window.document.body.textContent).not.toContain(
      "Choose a size before moving this item to the bag.",
    );
  });

  it("AC-3 shows the sold-out refusal and refreshes availability", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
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
      return (
        catalogue(
          call,
          productFixture({ id: "11", title: "Coat", available: !soldOut }),
        ) || {}
      );
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("That size sold out."),
    );
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Out of stock"),
    );
    expect(window.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
    expect(fetches.every((call) => !call.url.includes("/remove"))).toBe(true);
    expect(fetches.filter((call) => call.url.includes("cart/add.js"))).toHaveLength(1);
  });

  it("AC-4 shows the maximum-quantity refusal", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return {
          status: 422,
          body: {
            description: "The maximum quantity of this item is already in your cart.",
          },
        };
      }
      return catalogue(call) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "The maximum quantity of this item is already in the bag.",
      ),
    );
  });

  it("shows the bag-limit refusal", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return {
          status: 422,
          body: { description: "Cart lines must be less than or equal to 500" },
        };
      }
      return catalogue(call) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("The bag is full."),
    );
  });

  it("AC-5 uses the general message when the add request gets no answer", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("network");
      }
      return catalogue(call) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(window.document.body.textContent).not.toContain("That size sold out.");
    expect(window.document.body.textContent).not.toContain(
      "The maximum quantity of this item is already in the bag.",
    );
    expect(fetches.filter((call) => call.url.includes("cart/add.js"))).toHaveLength(1);
  });

  it("AC-5 guest uses the general message when the add request gets no answer", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: { amount: "20.00", currency: "GBP" },
    };
    const window = prepareSavedPage(pageHtml({ signedIn: false, items: [item] }), [
      item,
    ]);
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("network");
      }
      return catalogue(call) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(storedGuest(window)[0]).toMatchObject({
      p: "11",
      v: "111",
      pr: { amount: "20.00", currency: "GBP" },
    });
  });

  it("treats a stalled add body, invalid JSON, and a 500 sold-out body as a general failure", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };

    const stalled = prepareSavedPage(
      pageHtml({ signedIn: true, items: [item], timeout: "40" }),
    );
    mockFetch(stalled, (call) => {
      if (call.url.includes("cart/add.js")) return { hangBody: true };
      return catalogue(call) || {};
    });
    startSavedPage(stalled);
    await readyMove(stalled);
    click(stalled, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(stalled.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(stalled.document.body.textContent).not.toContain("That size sold out.");

    const invalid = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(invalid, (call) => {
      if (call.url.includes("cart/add.js")) return { raw: "{not-json" };
      return catalogue(call) || {};
    });
    startSavedPage(invalid);
    await readyMove(invalid);
    click(invalid, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(invalid.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );

    const server = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(server, (call) => {
      if (call.url.includes("cart/add.js")) {
        return {
          status: 500,
          body: { description: "The product 'Coat - M' is already sold out." },
        };
      }
      return catalogue(call) || {};
    });
    startSavedPage(server);
    await readyMove(server);
    click(server, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(server.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(server.document.body.textContent).not.toContain("That size sold out.");
    expect(fetches.filter((call) => call.url.includes("cart/add.js"))).toHaveLength(3);
  });

  it("does not treat a 200 add as success unless the body names the requested variant", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) return { id: 112, variant_id: 112 };
      return catalogue(call) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(window.document.body.textContent).not.toContain("Added to bag");
  });

  it("does not treat malformed add identifiers as success", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };

    const arrayId = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(arrayId, (call) => {
      if (call.url.includes("cart/add.js")) return { variant_id: [111] };
      return catalogue(call) || {};
    });
    startSavedPage(arrayId);
    await readyMove(arrayId);
    click(arrayId, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(arrayId.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(arrayId.document.body.textContent).not.toContain("Added to bag");

    const blankNamed = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(blankNamed, (call) => {
      if (call.url.includes("cart/add.js")) return { id: 111, variant_id: "" };
      return catalogue(call) || {};
    });
    startSavedPage(blankNamed);
    await readyMove(blankNamed);
    click(blankNamed, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(blankNamed.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(blankNamed.document.body.textContent).not.toContain("Added to bag");

    const wrongProduct = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(wrongProduct, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, variant_id: 111, product_id: 22 };
      }
      return catalogue(call) || {};
    });
    startSavedPage(wrongProduct);
    await readyMove(wrongProduct);
    click(wrongProduct, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(wrongProduct.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(wrongProduct.document.body.textContent).not.toContain("Added to bag");
    expect(
      fetches.filter((call) => call.url.includes("cart/add.js")),
    ).toHaveLength(3);

    const arrayProduct = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(arrayProduct, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, variant_id: 111, product_id: [11] };
      }
      return catalogue(call) || {};
    });
    startSavedPage(arrayProduct);
    await readyMove(arrayProduct);
    click(arrayProduct, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(arrayProduct.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(arrayProduct.document.body.textContent).not.toContain("Added to bag");
  });

  it("does not treat HTTP 202 or conflicting add identifiers as success", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };

    const accepted = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(accepted, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { status: 202, body: { id: 111, variant_id: 111 } };
      }
      return catalogue(call) || {};
    });
    startSavedPage(accepted);
    await readyMove(accepted);
    click(accepted, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(accepted.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(accepted.document.body.textContent).not.toContain("Added to bag");
    expect(fetches.filter((call) => call.url.includes("cart/add.js"))).toHaveLength(1);

    const conflict = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
    mockFetch(conflict, (call) => {
      if (call.url.includes("cart/add.js")) return { id: 112, variant_id: 111 };
      return catalogue(call) || {};
    });
    startSavedPage(conflict);
    await readyMove(conflict);
    click(conflict, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(conflict.document.body.textContent).toContain(
        "Could not add this item to the bag. Please try again.",
      ),
    );
    expect(conflict.document.body.textContent).not.toContain("Added to bag");
  });

  const mainLine = `
    <div id="main-cart-items">
      <div class="cart-item" id="one">
        <input data-quantity-line-key="111:aaa" value="1" />
      </div>
    </div>
  `;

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
          <div id="main-cart-items">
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
          </div>
          <cart-drawer>
            <div class="cart-item" id="drawer-one">
              <input data-quantity-line-key="111:aaa" value="1" />
            </div>
          </cart-drawer>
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
    expect(
      window.document.querySelector("#drawer-one [data-saved-items-cart-move]"),
    ).toBeNull();
  });

  it("does not add a size the resolved catalogue marks unavailable", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: { amount: "20.00", currency: "GBP" },
    };
    const window = prepareSavedPage(pageHtml({ signedIn: false, items: [item] }), [
      item,
    ]);
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        throw new Error("cart should not be called");
      }
      return (
        catalogue(
          call,
          productFixture({ id: "11", title: "Hoodie", available: false }),
        ) || {}
      );
    });
    startSavedPage(window);
    await readyMove(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Out of stock"),
    );
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("That size sold out."),
    );
    expect(fetches.every((call) => !call.url.includes("cart/add.js"))).toBe(true);
    expect(storedGuest(window)).toEqual([
      expect.objectContaining({ p: "11", v: "111" }),
    ]);
  });

  it("does not add when availability is missing or null", async () => {
    async function attempt(available: unknown) {
      const item = {
        p: "11",
        v: "111",
        t: "2026-12-22T10:00:00.000Z",
        pr: null,
      };
      const product = productFixture({ id: "11", title: "Coat" });
      product.variants.nodes[0]!.availableForSale = available as boolean;
      const window = prepareSavedPage(pageHtml({ signedIn: true, items: [item] }));
      mockFetch(window, (call) => {
        if (call.url.includes("cart/add.js")) {
          throw new Error("cart should not be called");
        }
        return catalogue(call, product) || {};
      });
      startSavedPage(window);
      await readyMove(window);
      click(window, "[data-saved-items-page-bag]");
      await vi.waitFor(() =>
        expect(window.document.body.textContent).toContain(
          "Could not add this item to the bag. Please try again.",
        ),
      );
      expect(window.document.body.textContent).not.toContain("That size sold out.");
      expect(fetches.every((call) => !call.url.includes("cart/add.js"))).toBe(true);
      expect(window.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
    }
    await attempt(undefined);
    await attempt(null);
  });

  it("refreshes the configured cart sections after a confirmed add", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(
      `${pageHtml({ signedIn: true, items: [item] })}
       <cart-drawer class="is-empty"><div id="CartDrawer">empty drawer</div></cart-drawer>
       <a id="cart-icon-bubble">0</a>`,
    );
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, quantity: 1, variant_id: 111, product_id: 11 };
      }
      if (call.url.includes("sections=")) {
        return {
          "cart-drawer":
            '<div class="shopify-section"><div id="CartDrawer">drawer holds M</div></div>',
          "cart-icon-bubble":
            '<div class="shopify-section"><a id="cart-icon-bubble">1</a></div>',
        };
      }
      return catalogue(call) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Added to bag"),
    );
    await vi.waitFor(() =>
      expect(window.document.querySelector("#cart-icon-bubble")?.textContent).toBe(
        "1",
      ),
    );
    expect(window.document.querySelector("#CartDrawer")?.textContent).toContain(
      "drawer holds M",
    );
    const sections = fetches.find((call) => call.url.includes("sections="));
    expect(sections?.url).toContain("cart-drawer,cart-icon-bubble");
    expect(fetches.filter((call) => call.url.includes("cart/add.js"))).toHaveLength(
      1,
    );
  });

  it("discards a superseded section refresh and keeps one add per click", async () => {
    const items = [
      {
        p: "11",
        v: "111",
        t: "2026-12-22T10:00:00.000Z",
        pr: null,
      },
      {
        p: "22",
        v: "222",
        t: "2026-12-22T10:01:00.000Z",
        pr: null,
      },
    ];
    const window = prepareSavedPage(
      `${pageHtml({ signedIn: true, items })}
       <div id="CartDrawer">empty drawer</div>
       <a id="cart-icon-bubble">0</a>`,
    );
    let releaseFirst: ((value: unknown) => void) | undefined;
    let sectionCalls = 0;
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        const id = JSON.parse(call.body).id === "111" ? 111 : 222;
        return { id, quantity: 1, variant_id: id, key: `${id}:k` };
      }
      if (call.url.includes("sections=")) {
        sectionCalls += 1;
        const count = String(sectionCalls);
        const body = {
          "cart-drawer": `<div class="shopify-section"><div id="CartDrawer">count ${count}</div></div>`,
          "cart-icon-bubble": `<div class="shopify-section"><a id="cart-icon-bubble">${count}</a></div>`,
        };
        if (sectionCalls === 1) {
          return new Promise((resolve) => {
            releaseFirst = resolve;
          }).then(() => body);
        }
        return body;
      }
      if (call.url.includes("graphql")) {
        const second = call.body.includes("22");
        return {
          data: {
            nodes: [
              productFixture({
                id: second ? "22" : "11",
                title: second ? "Scarf" : "Coat",
                variant: second ? "222" : "111",
              }),
            ],
          },
        };
      }
      return {};
    });
    startSavedPage(window);
    const refreshApi = (
      window as unknown as {
        SavedItemsPageBagRefresh: {
          refresh: (page: unknown, added: unknown) => Promise<unknown>;
        };
      }
    ).SavedItemsPageBagRefresh;
    const originalRefresh = refreshApi.refresh.bind(refreshApi);
    let firstRefresh: Promise<unknown> | undefined;
    refreshApi.refresh = (page, added) => {
      const pending = originalRefresh(page, added);
      if (!firstRefresh) firstRefresh = pending;
      return pending;
    };
    await vi.waitFor(() =>
      expect(window.document.querySelectorAll("[data-saved-items-page-bag]")).toHaveLength(2),
    );
    click(window, "[data-product-id='11'][data-saved-items-page-bag]");
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf("function"));
    click(window, "[data-product-id='22'][data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.querySelector("#cart-icon-bubble")?.textContent).toBe("2"),
    );
    releaseFirst?.({});
    expect(firstRefresh).toBeTruthy();
    await firstRefresh;
    expect(window.document.querySelector("#cart-icon-bubble")?.textContent).toBe("2");
    expect(window.document.querySelector("#CartDrawer")?.textContent).toContain("count 2");
    expect(fetches.filter((call) => call.url.includes("cart/add.js"))).toHaveLength(2);

    fetches.length = 0;
    const rejected = prepareSavedPage(
      `${pageHtml({ signedIn: true, items: [items[0]!] })}
       <a id="cart-icon-bubble">0</a>`,
    );
    mockFetch(rejected, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, quantity: 1, variant_id: 111 };
      }
      if (call.url.includes("sections=")) throw new Error("refresh failed");
      return catalogue(call) || {};
    });
    startSavedPage(rejected);
    await readyMove(rejected);
    click(rejected, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(rejected.document.body.textContent).toContain("Added to bag"),
    );
    expect(fetches.filter((call) => call.url.includes("cart/add.js"))).toHaveLength(1);
  });

  it("renders a confirmed add through the theme drawer and notification", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(
      `${pageHtml({ signedIn: true, items: [item] })}
       <style>
         cart-drawer.is-empty .drawer__header { display: none; }
       </style>
       <cart-drawer class="is-empty">
         <div id="CartDrawer-Overlay"></div>
         <div class="drawer__inner-empty">Your bag is empty</div>
         <div class="drawer__header">
           <button type="button" class="drawer__close">Close</button>
         </div>
         <div id="CartDrawer">empty drawer</div>
       </cart-drawer>
       <a id="cart-icon-bubble">0</a>`,
    );
    const drawer = window.document.querySelector("cart-drawer") as unknown as {
      renderContents: (state: {
        id?: number;
        key?: string;
        sections: Record<string, string>;
      }) => void;
      close: () => void;
      open: () => void;
      classList: { contains: (name: string) => boolean };
    };
    const drawerRenders: Array<{ id?: number; key?: string }> = [];
    drawer.close = () => {
      window.document.querySelector("cart-drawer")?.setAttribute("data-closed", "1");
    };
    drawer.open = () => {
      const host = window.document.querySelector("cart-drawer");
      const focusRoot = host?.classList.contains("is-empty")
        ? host.querySelector(".drawer__inner-empty")
        : window.document.getElementById("CartDrawer");
      focusRoot!.querySelectorAll("button");
      host?.setAttribute("data-opened", "1");
    };
    drawer.renderContents = (state) => {
      drawerRenders.push({ id: state.id, key: state.key });
      const next = new window.DOMParser()
        .parseFromString(state.sections["cart-drawer"] || "", "text/html")
        .querySelector("#CartDrawer");
      const host = window.document.querySelector("#CartDrawer");
      if (host && next) host.innerHTML = next.innerHTML;
      window.document.querySelector(".drawer__inner-empty")?.remove();
      setTimeout(() => {
        window.document
          .querySelector("#CartDrawer-Overlay")
          ?.addEventListener("click", () => drawer.close());
        drawer.open();
      });
    };
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, key: "111:aaa", variant_id: 111, product_id: 11 };
      }
      if (call.url.includes("sections=")) {
        return {
          "cart-drawer":
            '<div class="shopify-section"><div id="CartDrawer"><button type="button">Qty</button>drawer holds M</div></div>',
          "cart-icon-bubble":
            '<div class="shopify-section"><a id="cart-icon-bubble">1</a></div>',
        };
      }
      return catalogue(call) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.querySelector("#CartDrawer")?.textContent).toContain(
        "drawer holds M",
      ),
    );
    expect(drawerRenders).toEqual([{ id: 111, key: "111:aaa" }]);
    expect(
      window.document.querySelector("cart-drawer")?.classList.contains("is-empty"),
    ).toBe(false);
    const header = window.document.querySelector(".drawer__header");
    expect(header).toBeTruthy();
    expect(window.getComputedStyle(header!).display).not.toBe("none");
    await vi.waitFor(() =>
      expect(
        window.document.querySelector("cart-drawer")?.getAttribute("data-opened"),
      ).toBe("1"),
    );
    expect(() => drawer.open()).not.toThrow();
    (window.document.querySelector("#CartDrawer-Overlay") as unknown as { click: () => void }).click();
    expect(window.document.querySelector("cart-drawer")?.getAttribute("data-closed")).toBe(
      "1",
    );

    const noteWindow = prepareSavedPage(
      `${pageHtml({ signedIn: true, items: [item] }).replace(
        'data-cart-sections="cart-drawer,cart-icon-bubble"',
        'data-cart-sections="cart-notification-product,cart-notification-button,cart-icon-bubble"',
      )}
       <cart-notification>
         <div id="cart-notification-product">old</div>
         <div id="cart-notification-button">View bag</div>
       </cart-notification>
       <a id="cart-icon-bubble">0</a>`,
    );
    const note = noteWindow.document.querySelector("cart-notification") as unknown as {
      renderContents: (state: { key?: string; sections: Record<string, string> }) => void;
    };
    const noteRenders: Array<string | undefined> = [];
    note.renderContents = (state) => {
      noteRenders.push(state.key);
      const parsed = new noteWindow.DOMParser().parseFromString(
        state.sections["cart-notification-product"] || "",
        "text/html",
      );
      const line = parsed.querySelector(
        `[id="cart-notification-product-${state.key}"]`,
      );
      const host = noteWindow.document.querySelector("#cart-notification-product");
      if (host && line) host.innerHTML = line.innerHTML;
    };
    mockFetch(noteWindow, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, key: "111:aaa", variant_id: 111, product_id: 11 };
      }
      if (call.url.includes("sections=")) {
        return {
          "cart-notification-product":
            '<div class="shopify-section"><div id="cart-notification-product-111:aaa">Hoodie</div><div id="cart-notification-product-222:bbb">Scarf</div></div>',
          "cart-notification-button":
            '<div class="shopify-section"><div id="cart-notification-button">View bag</div></div>',
          "cart-icon-bubble":
            '<div class="shopify-section"><a id="cart-icon-bubble">2</a></div>',
        };
      }
      return catalogue(call) || {};
    });
    startSavedPage(noteWindow);
    await readyMove(noteWindow);
    click(noteWindow, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(
        noteWindow.document.querySelector("#cart-notification-product")?.textContent,
      ).toContain("Hoodie"),
    );
    expect(
      noteWindow.document.querySelector("#cart-notification-product")?.textContent,
    ).not.toContain("Scarf");
    expect(noteRenders).toEqual(["111:aaa"]);
  });

  it("rebinds drawer overlay dismissal when the theme has no renderer", async () => {
    const item = {
      p: "11",
      v: "111",
      t: "2026-12-22T10:00:00.000Z",
      pr: null,
    };
    const window = prepareSavedPage(
      `${pageHtml({ signedIn: true, items: [item] })}
       <cart-drawer class="is-empty">
         <div id="CartDrawer-Overlay"></div>
         <div id="CartDrawer">empty drawer</div>
       </cart-drawer>
       <a id="cart-icon-bubble">0</a>`,
    );
    const drawer = window.document.querySelector("cart-drawer") as unknown as {
      close: () => void;
      open: () => void;
    };
    drawer.close = () => {
      window.document.querySelector("cart-drawer")?.setAttribute("data-closed", "1");
    };
    drawer.open = () => {};
    mockFetch(window, (call) => {
      if (call.url.includes("cart/add.js")) {
        return { id: 111, key: "111:aaa", variant_id: 111, product_id: 11 };
      }
      if (call.url.includes("sections=")) {
        return {
          "cart-drawer":
            '<div class="shopify-section"><div id="CartDrawer">drawer holds M</div></div>',
          "cart-icon-bubble":
            '<div class="shopify-section"><a id="cart-icon-bubble">1</a></div>',
        };
      }
      return catalogue(call) || {};
    });
    startSavedPage(window);
    await readyMove(window);
    click(window, "[data-saved-items-page-bag]");
    await vi.waitFor(() =>
      expect(window.document.querySelector("#CartDrawer")?.textContent).toContain(
        "drawer holds M",
      ),
    );
    expect(
      window.document.querySelector("cart-drawer")?.classList.contains("is-empty"),
    ).toBe(false);
    (window.document.querySelector("#CartDrawer-Overlay") as unknown as { click: () => void }).click();
    expect(window.document.querySelector("cart-drawer")?.getAttribute("data-closed")).toBe(
      "1",
    );
  });

  it("associates Dawn cart rows from the remove-link key and shows the control in the row", async () => {
    const window = loadCart(
      cartHtml({
        signedIn: false,
        lineSelector: "#main-cart-items .cart-item",
        keySelector: "[data-quantity-line-key], a[href*='/cart/change']",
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
          <div id="main-cart-items">
            <table class="cart-items">
              <tbody>
                <tr class="cart-item" id="CartItem-1">
                  <td class="cart-item__details">Tee</td>
                  <td class="cart-item__quantity">
                    <input class="quantity__input" data-quantity-variant-id="111" data-index="1" />
                    <cart-remove-button id="Remove-1">
                      <a href="/cart/change?id=111:aaa&quantity=0">Remove</a>
                    </cart-remove-button>
                  </td>
                </tr>
                <tr class="cart-item" id="CartItem-2">
                  <td class="cart-item__details">Scarf</td>
                  <td class="cart-item__quantity">
                    <input class="quantity__input" data-quantity-variant-id="222" data-quantity-line-key="222:bbb" data-index="2" />
                    <cart-remove-button id="Remove-2">
                      <a href="/cart/change?id=222:bbb&quantity=0">Remove</a>
                    </cart-remove-button>
                  </td>
                </tr>
                <tr class="cart-item" id="CartItem-3">
                  <td class="cart-item__details">Unknown</td>
                  <td class="cart-item__quantity">
                    <input class="quantity__input" data-quantity-variant-id="333" data-index="3" />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <cart-drawer>
            <div id="CartDrawer">
              <table>
                <tr class="cart-item" id="CartDrawer-Item-1">
                  <td class="cart-item__quantity">
                    <a href="/cart/change?id=111:aaa&quantity=0">Remove</a>
                  </td>
                </tr>
              </table>
            </div>
          </cart-drawer>
        `,
      }),
    );
    const tee = window.document.querySelector(
      "#CartItem-1 [data-saved-items-cart-move]",
    );
    const scarf = window.document.querySelector(
      "#CartItem-2 [data-saved-items-cart-move]",
    );
    expect(tee).toBeTruthy();
    expect(tee?.parentElement?.classList.contains("cart-item__quantity")).toBe(
      true,
    );
    expect(scarf).toBeTruthy();
    expect(
      window.document.querySelector("#CartItem-3 [data-saved-items-cart-move]"),
    ).toBeNull();
    expect(
      window.document.querySelector(
        "#CartDrawer-Item-1 [data-saved-items-cart-move]",
      ),
    ).toBeNull();
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    let cartItems = [
      { key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 },
      { key: "222:bbb", variant_id: 222, product_id: 22, final_price: 1500 },
    ];
    mockFetch(window, (call) => {
      if (call.url.includes("cart.js") && !call.url.includes("change.js")) {
        return { items: cartItems };
      }
      if (call.url.includes("cart/change.js")) {
        const body = JSON.parse(call.body) as { id: string };
        cartItems = cartItems.filter((line) => line.key !== body.id);
        return { items: cartItems };
      }
      throw new Error("unexpected " + call.url);
    });
    click(window, "#CartItem-1 [data-saved-items-cart-move]");
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(storedGuest(window)[0]).toMatchObject({
      p: "11",
      v: "111",
      w: "bag",
    });
    const change = fetches.find((call) => call.url.includes("cart/change.js"));
    expect(JSON.parse(change!.body)).toEqual({ id: "111:aaa", quantity: 0 });
  });

  it("gives no control when a row's markers disagree", async () => {
    async function attempt(keySelector: string, href: string) {
      const window = loadCart(
        cartHtml({
          signedIn: false,
          keySelector,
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
            <div id="main-cart-items">
              <table>
                <tr class="cart-item" id="CartItem-1">
                  <td class="cart-item__quantity">
                    <input data-quantity-line-key="111:aaa" />
                    <a href="${href}">Remove</a>
                  </td>
                </tr>
              </table>
            </div>
          `,
        }),
      );
      mockFetch(window, () => {
        throw new Error("cart should not be called");
      });
      expect(
        window.document.querySelector("[data-saved-items-cart-move]"),
      ).toBeNull();
      expect(fetches).toHaveLength(0);
    }
    await attempt(
      "[data-quantity-line-key], a[href*='/cart/change']",
      "/cart/change?id=222:bbb&quantity=0",
    );
    await attempt(
      "[data-quantity-line-key]",
      "/cart/change?id=222:bbb&quantity=0",
    );
    await attempt(
      "[data-quantity-line-key], a[href*='/cart/change']",
      "/cart/change?id=111:aaa&id=222:bbb&quantity=0",
    );
  });

  it("reads quantity and remove-link keys independently on one element", async () => {
    const lines = [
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
    ];
    function dualHtml(href: string) {
      return cartHtml({
        signedIn: false,
        keySelector: "[data-quantity-line-key], a[href*='/cart/change']",
        lines,
        containers: `
          <div id="main-cart-items">
            <table>
              <tr class="cart-item" id="CartItem-1">
                <td class="cart-item__quantity">
                  <a data-quantity-line-key="111:aaa" href="${href}">Remove</a>
                </td>
              </tr>
            </table>
          </div>
        `,
      });
    }

    const conflict = loadCart(
      dualHtml("/en/cart/change?id=222%3Abbb&quantity=0"),
    );
    mockFetch(conflict, () => {
      throw new Error("cart should not be called");
    });
    expect(
      conflict.document.querySelector("[data-saved-items-cart-move]"),
    ).toBeNull();
    expect(fetches).toHaveLength(0);

    const agreed = loadCart(dualHtml("/en/cart/change?id=111%3Aaaa&quantity=0"));
    expect(
      agreed.document.querySelector("#CartItem-1 [data-saved-items-cart-move]"),
    ).toBeTruthy();

    const late = loadCart(dualHtml("/en/cart/change?id=111%3Aaaa&quantity=0"));
    mockFetch(late, (call) => {
      if (call.url.includes("cart.js")) {
        late.document
          .querySelector("#CartItem-1 a")
          ?.setAttribute("href", "/en/cart/change?id=222%3Abbb&quantity=0");
        return {
          items: [
            { key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 },
            { key: "222:bbb", variant_id: 222, product_id: 22, final_price: 1500 },
          ],
        };
      }
      throw new Error("unexpected " + call.url);
    });
    click(late, "#CartItem-1 [data-saved-items-cart-move]");
    await vi.waitFor(() =>
      expect(
        late.document.querySelector(
          "#CartItem-1 [data-saved-items-cart-status]",
        )?.textContent,
      ).toBe("Could not move this item to saved items. Please try again."),
    );
    expect(storedGuest(late)).toEqual([]);
    expect(fetches.every((call) => !call.url.includes("/save"))).toBe(true);
    expect(fetches.every((call) => !call.url.includes("cart/change.js"))).toBe(
      true,
    );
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
        containers: mainLine,
      }),
    );
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    let cartItems = [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }];
    mockFetch(window, (call) => {
      if (call.url.includes("cart.js") && !call.url.includes("change.js")) {
        return { items: cartItems };
      }
      if (call.url.includes("cart/change.js")) {
        cartItems = [];
        return { items: [] };
      }
      throw new Error("unexpected " + call.url);
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(storedGuest(window)).toHaveLength(1);
    expect(storedGuest(window)[0]).toMatchObject({
      p: "11",
      v: "111",
      w: "bag",
      pr: { amount: "20", currency: "GBP" },
    });
    const change = fetches.find((call) => call.url.includes("cart/change.js"));
    expect(change).toBeTruthy();
    expect(JSON.parse(change!.body)).toEqual({ id: "111:aaa", quantity: 0 });
    expect(fetches.every((call) => !call.url.includes("/apps/"))).toBe(true);
    expect(
      fetches.findIndex((call) => call.url.includes("cart/change.js")),
    ).toBeGreaterThan(-1);
  });

  it("refuses a guest cart move when the limit is damaged and leaves the cart line", async () => {
    const window = loadCart(
      cartHtml({
        signedIn: false,
        limit: "1",
        lines: [
          {
            key: "111:aaa",
            variantId: 111,
            productId: 11,
            price: { amount: 20, currency: "GBP" },
          },
        ],
        containers: mainLine,
      }),
    );
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "99",
          v: null,
          t: "2026-12-21T10:00:00.000Z",
          i: null,
          s: "storefront",
          w: "pdp",
          pr: null,
        },
      ]),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("cart.js") && !call.url.includes("change.js")) {
        return {
          items: [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }],
        };
      }
      throw new Error("cart should not change");
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() =>
      expect(
        window.document.querySelector("[data-saved-items-cart-status]")?.textContent,
      ).toBeTruthy(),
    );
    expect(storedGuest(window).map((item) => item.p)).toEqual(["99"]);
    expect(fetches.some((call) => call.url.includes("cart/change.js"))).toBe(false);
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
        containers: mainLine,
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/save")) {
        return { status: 503, body: { error: "unavailable" } };
      }
      if (call.url.includes("cart.js")) {
        return {
          items: [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }],
        };
      }
      throw new Error("cart should not change");
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Could not move this item to saved items. Please try again.",
      ),
    );
    expect(fetches.some((call) => call.url.includes("cart/change.js"))).toBe(false);
    expect(window.document.querySelector("#one")).toBeTruthy();
  });

  it("does not remove the bag line while the save is pending, mismatched, or incomplete", async () => {
    async function attempt(saveBody: unknown) {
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
          containers: mainLine,
        }),
      );
      mockFetch(window, (call) => {
        if (call.url.includes("/save")) {
          if (saveBody === "pending") return new Promise(() => {});
          return saveBody;
        }
        if (call.url.includes("cart.js")) {
          return {
            items: [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }],
          };
        }
        throw new Error("cart should not change");
      });
      click(window, "[data-saved-items-cart-move]");
      if (saveBody === "pending") {
        await vi.waitFor(() =>
          expect(fetches.some((call) => call.url.includes("/save"))).toBe(true),
        );
        expect(fetches.some((call) => call.url.includes("cart/change.js"))).toBe(false);
        return;
      }
      await vi.waitFor(() =>
        expect(window.document.body.textContent).toContain(
          "Could not move this item to saved items. Please try again.",
        ),
      );
      expect(fetches.some((call) => call.url.includes("cart/change.js"))).toBe(false);
    }

    await attempt("pending");
    await attempt({});
    await attempt({ items: [{ p: "11", v: "112" }], count: 1 });
    await attempt({ count: 1, removed: null });
    await attempt({ items: [{ p: [11], v: [111] }], count: 1, removed: null });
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
        containers: mainLine,
      }),
    );
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    let cartItems = [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }];
    mockFetch(window, (call) => {
      if (call.url.includes("/save")) {
        return { items: [{ p: "11", v: "111" }], count: 1, removed: null };
      }
      if (call.url.includes("cart/change.js")) {
        cartItems = [];
        return { items: [] };
      }
      if (call.url.includes("cart.js")) return { items: cartItems };
      throw new Error("unexpected " + call.url);
    });
    click(window, "[data-saved-items-cart-move]");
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

  it("does not claim completion if the cart still holds the line key", async () => {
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
        containers: mainLine,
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
      if (call.url.includes("cart/change.js")) {
        return { items: [{ key: "111:aaa" }] };
      }
      if (call.url.includes("cart.js")) {
        return {
          items: [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }],
        };
      }
      throw new Error("unexpected " + call.url);
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Saved, but this item could not be confirmed as removed from the bag.",
      ),
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not remove a line whose key changed after the save", async () => {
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
        containers: mainLine,
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/save")) {
        window.document
          .querySelector("[data-quantity-line-key]")
          ?.setAttribute("data-quantity-line-key", "111:changed");
        return { items: [{ p: "11", v: "111" }], count: 1, removed: null };
      }
      if (call.url.includes("cart.js")) {
        return {
          items: [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }],
        };
      }
      throw new Error("cart should not change");
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Saved, but this item could not be confirmed as removed from the bag.",
      ),
    );
    expect(fetches.some((call) => call.url.includes("cart/change.js"))).toBe(false);
  });

  it("reconciles controls after a cart redraw with a new line key", async () => {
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
        containers: mainLine,
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("cart.js")) {
        return {
          items: [{ key: "111:new", variant_id: 111, product_id: 11, final_price: 2000 }],
        };
      }
      throw new Error("unexpected " + call.url);
    });
    const main = window.document.querySelector("#main-cart-items");
    main!.innerHTML = `
      <div class="cart-item" id="one">
        <input data-quantity-line-key="111:new" value="1" />
      </div>
    `;
    await vi.waitFor(() =>
      expect(
        window.document
          .querySelector("#one [data-saved-items-cart-move]")
          ?.getAttribute("data-line-key"),
      ).toBe("111:new"),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(fetches.filter((call) => call.url.includes("cart.js"))).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(fetches.filter((call) => call.url.includes("cart.js"))).toHaveLength(1);
  });

  it("hides move controls when a cart refresh fails", async () => {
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
        containers: mainLine,
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("cart.js")) throw new Error("cart unread");
      throw new Error("unexpected " + call.url);
    });
    const main = window.document.querySelector("#main-cart-items");
    main!.innerHTML = `
      <div class="cart-item" id="one">
        <input data-quantity-line-key="111:aaa" value="1" />
      </div>
    `;
    await vi.waitFor(() =>
      expect(fetches.some((call) => call.url.includes("cart.js"))).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(window.document.querySelector("[data-saved-items-cart-move]")).toBeNull();
    expect(fetches.some((call) => call.url.includes("/save"))).toBe(false);
    expect(fetches.some((call) => call.url.includes("cart/change.js"))).toBe(false);
  });

  it("does not remove a line that changed while the save was pending", async () => {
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
        containers: mainLine,
      }),
    );
    let release: ((value: unknown) => void) | undefined;
    let cartItems = [
      { key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 },
    ];
    mockFetch(window, (call) => {
      if (call.url.includes("/save")) {
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      if (call.url.includes("cart.js")) return { items: cartItems };
      throw new Error("cart should not change");
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() =>
      expect(fetches.some((call) => call.url.includes("/save"))).toBe(true),
    );
    cartItems = [
      { key: "111:aaa", variant_id: 112, product_id: 11, final_price: 2500 },
    ];
    release?.({ items: [{ p: "11", v: "111" }], count: 1, removed: null });
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Saved, but this item could not be confirmed as removed from the bag.",
      ),
    );
    expect(fetches.some((call) => call.url.includes("cart/change.js"))).toBe(false);
  });

  it("does not claim completion when the verification cart is unreadable", async () => {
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
        containers: mainLine,
      }),
    );
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    let changed = false;
    mockFetch(window, (call) => {
      if (call.url.includes("/save")) {
        return { items: [{ p: "11", v: "111" }], count: 1, removed: null };
      }
      if (call.url.includes("cart/change.js")) {
        changed = true;
        return { items: [] };
      }
      if (call.url.includes("cart.js")) {
        return changed
          ? {}
          : {
              items: [
                { key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 },
              ],
            };
      }
      throw new Error("unexpected " + call.url);
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Saved, but this item could not be confirmed as removed from the bag.",
      ),
    );
    expect(reload).not.toHaveBeenCalled();
    expect(fetches.filter((call) => call.url.includes("cart/change.js"))).toHaveLength(
      1,
    );
  });

  it("does not write from a whitespace-only cart key", async () => {
    const window = loadCart(
      cartHtml({
        signedIn: true,
        lines: [
          {
            key: "   ",
            variantId: 111,
            productId: 11,
            price: { amount: 20, currency: "GBP" },
          },
        ],
        containers: `
          <div id="main-cart-items">
            <div class="cart-item" id="one">
              <input data-quantity-line-key="   " value="1" />
            </div>
          </div>
        `,
      }),
    );
    mockFetch(window, (call) => {
      throw new Error("unexpected " + call.url);
    });
    expect(window.document.querySelector("[data-saved-items-cart-move]")).toBeNull();
    expect(fetches).toHaveLength(0);
  });

  it("does not claim completion when a verification line key is unidentifiable", async () => {
    async function attempt(badKey: unknown) {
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
          containers: mainLine,
        }),
      );
      const reload = vi.fn();
      Object.defineProperty(window, "location", {
        value: { reload },
        configurable: true,
      });
      let changed = false;
      mockFetch(window, (call) => {
        if (call.url.includes("/save")) {
          return { items: [{ p: "11", v: "111" }], count: 1, removed: null };
        }
        if (call.url.includes("cart/change.js")) {
          changed = true;
          return { items: [] };
        }
        if (call.url.includes("cart.js")) {
          return changed
            ? {
                items: [
                  {
                    key: badKey,
                    variant_id: 111,
                    product_id: 11,
                    final_price: 2000,
                  },
                ],
              }
            : {
                items: [
                  { key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 },
                ],
              };
        }
        throw new Error("unexpected " + call.url);
      });
      click(window, "[data-saved-items-cart-move]");
      await vi.waitFor(() =>
        expect(window.document.body.textContent).toContain(
          "Saved, but this item could not be confirmed as removed from the bag.",
        ),
      );
      expect(reload).not.toHaveBeenCalled();
      expect(fetches.filter((call) => call.url.includes("cart/change.js"))).toHaveLength(
        1,
      );
    }

    await attempt({});
    fetches.length = 0;
    await attempt("");
    fetches.length = 0;
    await attempt("   ");
  });

  it("settles cart reads after a failed save", async () => {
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
        containers: mainLine,
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/save")) {
        return { status: 503, body: { error: "unavailable" } };
      }
      if (call.url.includes("cart.js")) {
        return {
          items: [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }],
        };
      }
      throw new Error("cart should not change");
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain(
        "Could not move this item to saved items. Please try again.",
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(fetches.filter((call) => call.url.includes("cart.js"))).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(fetches.filter((call) => call.url.includes("cart.js"))).toHaveLength(1);
  });

  it("keeps controls unavailable after a failed pre-write cart read", async () => {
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
        containers: mainLine,
      }),
    );
    let reads = 0;
    let releaseFollowUp: ((value: unknown) => void) | undefined;
    mockFetch(window, (call) => {
      if (call.url.includes("cart.js")) {
        reads += 1;
        if (reads === 1) throw new Error("cart unread");
        return new Promise((resolve) => {
          releaseFollowUp = resolve;
        });
      }
      throw new Error("unexpected " + call.url);
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(window.document.querySelector("[data-saved-items-cart-move]")).toBeNull();
    expect(fetches.some((call) => call.url.includes("/save"))).toBe(false);
    releaseFollowUp?.({
      items: [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }],
    });
  });

  it("ignores a superseded cart read after a newer read has failed", async () => {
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
        containers: mainLine,
      }),
    );
    const pendingReads: Array<(value: unknown) => void> = [];
    mockFetch(window, (call) => {
      if (call.url.includes("cart.js")) {
        return new Promise((resolve, reject) => {
          pendingReads.push((value) => {
            if (value instanceof Error) reject(value);
            else resolve(value);
          });
        });
      }
      throw new Error("unexpected " + call.url);
    });
    const main = window.document.querySelector("#main-cart-items");
    main!.innerHTML = `
      <div class="cart-item" id="one">
        <input data-quantity-line-key="111:aaa" value="1" />
      </div>
    `;
    await vi.waitFor(() => expect(pendingReads.length).toBe(1));
    main!.innerHTML = `
      <div class="cart-item" id="one">
        <input data-quantity-line-key="111:aaa" value="1" />
      </div>
    `;
    await vi.waitFor(() => expect(pendingReads.length).toBe(2));
    pendingReads[1](new Error("newer read failed"));
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-cart-move]")).toBeNull(),
    );
    pendingReads[0]({
      items: [{ key: "111:aaa", variant_id: 111, product_id: 11, final_price: 2000 }],
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(window.document.querySelector("[data-saved-items-cart-move]")).toBeNull();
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
          <div id="main-cart-items">
            <div class="cart-item" id="one">
              <input data-quantity-line-key="112:ccc" value="1" />
            </div>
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
    let cartItems = [{ key: "112:ccc", variant_id: 112, product_id: 11, final_price: 2000 }];
    mockFetch(window, (call) => {
      if (call.url.includes("cart/change.js")) {
        cartItems = [];
        return { items: [] };
      }
      if (call.url.includes("cart.js")) return { items: cartItems };
      throw new Error("unexpected " + call.url);
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(storedGuest(window)).toHaveLength(1);
    expect(storedGuest(window)[0]).toMatchObject({ p: "11", v: "112", w: "bag" });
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
        containers: mainLine,
      }),
    );
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      configurable: true,
    });
    let cartItems = [{ key: "111:aaa", variant_id: 111, product_id: 11 }];
    mockFetch(window, (call) => {
      if (call.url.includes("cart/change.js")) {
        cartItems = [];
        return { items: [] };
      }
      if (call.url.includes("cart.js")) return { items: cartItems };
      throw new Error("unexpected " + call.url);
    });
    click(window, "[data-saved-items-cart-move]");
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(storedGuest(window)[0]?.pr).toBeNull();
  });
});

describe("cart Liquid", () => {
  async function renderCart(items: Array<Record<string, unknown>>) {
    const locales = JSON.parse(
      readFileSync(
        join(root, "extensions/saved-items/locales/en.default.json"),
        "utf8",
      ),
    ) as Record<string, string>;
    const engine = new Liquid({ strictFilters: true, strictVariables: false });
    engine.registerFilter("t", (key: string) => locales[key] ?? key);
    engine.registerFilter("asset_url", (file: string) => `/assets/${file}`);
    const source = readFileSync(
      join(root, "extensions/saved-items/blocks/saved-items-cart.liquid"),
      "utf8",
    ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, "");
    const html = await engine.parseAndRender(source, {
      cart: {
        currency: { iso_code: "GBP" },
        items,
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
    return { html, lines: JSON.parse(jsonMatch![1]) as Array<Record<string, unknown>> };
  }

  it("emits cart line keys, variants, and rendered prices", async () => {
    const { html, lines } = await renderCart([
      {
        key: "111:aaa",
        variant_id: 111,
        product_id: 11,
        final_price: 1999,
      },
    ]);
    expect(lines).toEqual([
      {
        key: "111:aaa",
        variantId: 111,
        productId: 11,
        price: { amount: 19.99, currency: "GBP" },
      },
    ]);
    expect(html).toContain('data-line-selector="#main-cart-items .cart-item"');
    expect(html).toContain("data-quantity-line-key");
    expect(html).toContain("/cart/change");
  });

  it("keeps a free line at zero and stores malformed or absent prices as null", async () => {
    const { lines } = await renderCart([
      { key: "1:a", variant_id: 1, product_id: 1, final_price: 0 },
      { key: "2:b", variant_id: 2, product_id: 2, final_price: "bad" },
      { key: "3:c", variant_id: 3, product_id: 3, final_price: "12oops" },
      { key: "4:d", variant_id: 4, product_id: 4 },
    ]);
    expect(lines[0]?.price).toEqual({ amount: 0, currency: "GBP" });
    expect(lines[1]?.price).toBeNull();
    expect(lines[2]?.price).toBeNull();
    expect(lines[3]?.price).toBeNull();
  });
});
