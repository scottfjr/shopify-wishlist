import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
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
  available?: boolean;
  price?: string;
  compare?: string | null;
  size?: string;
  colour?: string;
}) {
  const variantId = `${options.id}1`;
  return {
    id: `gid://shopify/Product/${options.id}`,
    title: options.title,
    handle: options.title.toLowerCase(),
    availableForSale: options.available !== false,
    featuredImage: { url: "https://cdn.example/p.jpg", altText: options.title },
    options: [
      { name: "Colour", optionValues: [{ name: options.colour || "Navy" }] },
      { name: "Size", optionValues: [{ name: options.size || "M" }] },
    ],
    variants: {
      pageInfo: { hasNextPage: false, endCursor: null as string | null },
      nodes: [
        {
          id: `gid://shopify/ProductVariant/${variantId}`,
          availableForSale: options.available !== false,
          price: { amount: options.price || "20.0", currencyCode: "GBP" },
          compareAtPrice: options.compare
            ? { amount: options.compare, currencyCode: "GBP" }
            : null,
          selectedOptions: [
            { name: "Colour", value: options.colour || "Navy" },
            { name: "Size", value: options.size || "M" },
          ],
          image: { url: "https://cdn.example/p.jpg", altText: options.title },
        },
        {
          id: `gid://shopify/ProductVariant/${options.id}2`,
          availableForSale: options.available !== false,
          price: { amount: options.price || "20.0", currencyCode: "GBP" },
          compareAtPrice: null,
          selectedOptions: [
            { name: "Colour", value: options.colour || "Navy" },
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
  unavailable?: string;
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
      data-unavailable-items="${options.unavailable || "show"}"
      ${options.timeout ? `data-timeout="${options.timeout}"` : ""}
      data-empty-link="/"
    >
      <p data-saved-items-page-status hidden></p>
      <div data-saved-items-manage-live aria-live="polite"></div>
      <div data-saved-items-selection hidden>
        <span data-saved-items-selection-count>0</span>
        <button type="button" data-saved-items-remove-selected>Remove selected</button>
        <button type="button" data-saved-items-clear-selection>Clear selection</button>
      </div>
      <button type="button" data-saved-items-remove-unavailable hidden>
        Remove unavailable (<span data-saved-items-unavailable-count>0</span>)
      </button>
      <div data-saved-items-undo-bar hidden>
        <button type="button" data-saved-items-undo>Undo</button>
      </div>
      <dialog data-saved-items-dialog hidden>
        <p data-saved-items-dialog-copy></p>
        <button type="button" data-saved-items-dialog-remove></button>
        <button type="button" data-saved-items-dialog-keep>Keep them</button>
      </dialog>
      <div data-saved-items-page-list></div>
      <div data-saved-items-page-empty hidden>
        <p>You have no saved items.</p>
        <a href="/">Continue shopping</a>
      </div>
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
      </template>
    </section>
  `;
}

function loadPage(html: string) {
  const window = new Window({ url: "https://shop.example/pages/saved" });
  window.document.body.innerHTML = html;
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

function startPage(window: Window) {
  window.eval(readAsset("saved-items-stage.js"));
  window.eval(readAsset("saved-items-page-ui.js"));
  window.eval(readAsset("saved-items-page-undo.js"));
  window.eval(readAsset("saved-items-page-manage.js"));
}

async function commitPage(window: Window) {
  const undo = (
    window as unknown as {
      SavedItemsPageUndo?: { commit: (silent: boolean) => Promise<unknown> };
    }
  ).SavedItemsPageUndo;
  if (undo) await undo.commit(false);
}

describe("saved items page", () => {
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
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof window.fetch;
  }

  it("AC-9 shows the empty state for a signed-in shopper", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: [] }));
    mockFetch(window, () => {
      throw new Error("no catalogue fetch on an empty list");
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(
        (
          window.document.querySelector(
            "[data-saved-items-page-empty]",
          ) as unknown as { hidden: boolean }
        ).hidden,
      ).toBe(false),
    );
    expect(
      window.document.querySelector("[data-saved-items-page-empty] a")?.getAttribute(
        "href",
      ),
    ).toBe("/");
    expect(fetches).toHaveLength(0);
  });

  it("AC-4 renders the guest list without sending it to the app", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: [] }));
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "11",
          v: "111",
          t: "2026-12-22T10:00:00.000Z",
          pr: { amount: "25.00", currency: "GBP" },
        },
      ]),
    );
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    expect(fetches.length).toBeGreaterThan(0);
    expect(fetches.every((call) => call.url.includes("/api/2026-07/graphql.json"))).toBe(
      true,
    );
    expect(fetches.every((call) => !call.body.includes("saved_items"))).toBe(true);
    expect(fetches.every((call) => !call.url.includes("/apps/saved-items"))).toBe(
      true,
    );
    expect(window.document.body.textContent).toContain("Navy");
    expect(window.document.body.textContent).toContain("Now cheaper");
  });

  it("AC-2/10 shows live price, sale strike-through, and now cheaper", async () => {
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [
          {
            p: "11",
            v: "111",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "25.00", currency: "GBP" },
          },
        ],
      }),
    );
    mockFetch(window, () => ({
      data: {
        nodes: [
          productFixture({
            id: "11",
            title: "Coat",
            price: "18.0",
            compare: "22.0",
          }),
        ],
      },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-price]")).toBeTruthy(),
    );
    expect(
      window.document.querySelector("[data-saved-items-compare]")?.textContent,
    ).toContain("22.0");
    expect(window.document.body.textContent).toContain("Now cheaper");
  });

  it("AC-3 degrades a single failed product and keeps the rest", async () => {
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [
          { p: "11", v: "111", t: "2026-12-22T11:00:00.000Z", pr: null },
          { p: "22", v: "221", t: "2026-12-22T10:00:00.000Z", pr: null },
        ],
      }),
    );
    mockFetch(window, () => ({
      data: {
        nodes: [productFixture({ id: "11", title: "Coat" }), null],
      },
      errors: [{ message: "slot failed", path: ["nodes", 1] }],
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    expect(window.document.body.textContent).toContain(
      "This item could not be loaded.",
    );
  });

  it("AC-7/8 distinguishes unavailable from out of stock and can hide unavailable", async () => {
    const shown = loadPage(
      pageHtml({
        signedIn: true,
        items: [
          { p: "11", v: "111", t: "2026-12-22T11:00:00.000Z", pr: null },
          { p: "22", v: "221", t: "2026-12-22T10:00:00.000Z", pr: null },
        ],
      }),
    );
    mockFetch(shown, () => ({
      data: {
        nodes: [
          null,
          productFixture({ id: "22", title: "Boots", available: false }),
        ],
      },
    }));
    startPage(shown);
    await vi.waitFor(() =>
      expect(shown.document.body.textContent).toContain("No longer available"),
    );
    expect(shown.document.body.textContent).toContain("Out of stock");
    expect(
      shown.document.querySelector("[data-product-id='22']")?.className,
    ).not.toContain("unavailable");

    const hidden = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [{ p: "11", v: "111", t: "2026-12-22T11:00:00.000Z", pr: null }],
      }),
    );
    mockFetch(hidden, () => ({ data: { nodes: [null] } }));
    startPage(hidden);
    await vi.waitFor(() =>
      expect(hidden.document.querySelector("[data-saved-items-entry]")).toBeNull(),
    );
  });

  it("AC-5/6 guest size change and remove stay local", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: [] }));
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        { p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null },
      ]),
    );
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-size]")).toBeTruthy(),
    );
    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as { value: string; dispatchEvent: (event: unknown) => void };
    select.value = "112";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"v":"112"',
    );
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      "2026-12-22T10:00:00.000Z",
    );
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"amount":"20.0"',
    );
    (
      window.document.querySelector(
        "[data-saved-items-page-remove]",
      ) as unknown as { click: () => void }
    ).click();
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"p":"11"',
    );
    await commitPage(window);
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBe("[]");
    expect(fetches.every((call) => !call.url.includes("/apps/"))).toBe(true);
  });

  it("stores a null price when the chosen size has no price", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: [] }));
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "11",
          v: "111",
          t: "2026-12-22T10:00:00.000Z",
          pr: { amount: "20.0", currency: "GBP" },
        },
      ]),
    );
    const product = productFixture({ id: "11", title: "Coat" });
    product.variants.nodes[1]!.price = null as unknown as {
      amount: string;
      currencyCode: string;
    };
    mockFetch(window, () => ({ data: { nodes: [product] } }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-size]")).toBeTruthy(),
    );
    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as { value: string; dispatchEvent: (event: unknown) => void };
    select.value = "112";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"pr":null',
    );
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      "2026-12-22T10:00:00.000Z",
    );
  });

  it("AC-12 shows the saved size stock and marks unavailable sizes", async () => {
    const product = productFixture({ id: "11", title: "Coat" });
    product.availableForSale = true;
    product.variants.nodes[0]!.availableForSale = false;
    product.variants.nodes[1]!.availableForSale = true;
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    mockFetch(window, () => ({ data: { nodes: [product] } }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Out of stock"),
    );
    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as {
      value: string;
      options: Array<{ textContent: string | null }>;
      dispatchEvent: (event: unknown) => void;
    };
    expect(select.options[0]?.textContent).toContain("Out of stock");
    expect(select.options[1]?.textContent).not.toContain("Out of stock");
    select.value = "112";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    await vi.waitFor(() =>
      expect(
        window.document.querySelector("[data-saved-items-availability]"),
      ).toBeNull(),
    );
  });

  it("AC-2/5/10 does not substitute the first variant for a missing saved ID", async () => {
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [
          {
            p: "11",
            v: "999",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "25.00", currency: "GBP" },
          },
        ],
      }),
    );
    mockFetch(window, (call) => {
      if (call.body.includes("SavedVariant")) {
        return { data: { node: null } };
      }
      return {
        data: {
          nodes: [
            productFixture({
              id: "11",
              title: "Coat",
              price: "18.0",
            }),
          ],
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    expect(window.document.querySelector("[data-saved-items-price]")).toBeNull();
    expect(window.document.body.textContent).not.toContain("Now cheaper");
    expect(window.document.body.textContent).toContain("No longer available");
    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as {
      value: string;
      selectedIndex: number;
      options: Array<{ textContent: string | null }>;
    };
    expect(select.value).toBe("");
    expect(select.selectedIndex).toBe(0);
    expect(select.options[0]?.textContent).toContain("No longer available");

    const hidden = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [
          {
            p: "11",
            v: "999",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "25.00", currency: "GBP" },
          },
        ],
      }),
    );
    mockFetch(hidden, (call) => {
      if (call.body.includes("SavedVariant")) return { data: { node: null } };
      return {
        data: { nodes: [productFixture({ id: "11", title: "Coat", price: "18.0" })] },
      };
    });
    startPage(hidden);
    await vi.waitFor(() =>
      expect(hidden.document.querySelector("[data-saved-items-entry]")).toBeNull(),
    );
  });

  it("keeps a null saved variant unselected until the shopper chooses", async () => {
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [{ p: "11", v: null, t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/apps/saved-items/size")) {
        return { items: [{ p: "11", v: "111" }], count: 1 };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as {
      value: string;
      selectedIndex: number;
      dispatchEvent: (event: unknown) => void;
    };
    expect(select.selectedIndex).toBe(0);
    expect(select.value).toBe("");
    select.value = "111";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    await vi.waitFor(() =>
      expect(fetches.some((call) => call.url.includes("/size"))).toBe(true),
    );
    const sizeCall = fetches.find((call) => call.url.includes("/size"));
    expect(JSON.parse(sizeCall!.body)).toMatchObject({
      variantId: "111",
      priceWhenSaved: { amount: "20.0", currency: "GBP" },
    });
  });

  it("treats a failed catalogue slot and variant lookup as errors", async () => {
    const partial = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [
          { p: "11", v: "111", t: "2026-12-22T11:00:00.000Z", pr: null },
          { p: "22", v: "221", t: "2026-12-22T10:00:00.000Z", pr: null },
        ],
      }),
    );
    mockFetch(partial, () => ({
      data: {
        nodes: [null, productFixture({ id: "22", title: "Boots" })],
      },
      errors: [{ message: "slot failed", path: ["nodes", 0] }],
    }));
    startPage(partial);
    await vi.waitFor(() =>
      expect(partial.document.body.textContent).toContain("Boots"),
    );
    expect(partial.document.body.textContent).toContain(
      "This item could not be loaded.",
    );
    expect(partial.document.querySelector("[data-product-id='11']")).toBeTruthy();

    const lookup = loadPage(
      pageHtml({
        signedIn: true,
        items: [{ p: "11", v: "999", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    mockFetch(lookup, (call) => {
      if (call.body.includes("SavedVariant")) {
        throw new Error("variant lookup failed");
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(lookup);
    await vi.waitFor(() =>
      expect(lookup.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(
      lookup.document.querySelector("[data-saved-items-entry] h2")?.textContent,
    ).toBe("Coat");
    expect(
      lookup.document.querySelector("[data-saved-items-availability]")?.textContent,
    ).toBe("This item could not be loaded.");
    expect(lookup.document.querySelector("[data-saved-items-size]")).toBeNull();
    expect(
      lookup.document.querySelector("[data-saved-items-entry]")?.className,
    ).not.toContain("saved-items-page__item--unavailable");

    const hiddenLookup = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [{ p: "11", v: "999", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    mockFetch(hiddenLookup, (call) => {
      if (call.body.includes("SavedVariant")) {
        throw new Error("variant lookup failed");
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(hiddenLookup);
    await vi.waitFor(() =>
      expect(hiddenLookup.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(hiddenLookup.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
    expect(
      hiddenLookup.document.querySelector("[data-saved-items-page-remove]"),
    ).toBeTruthy();
    expect(
      hiddenLookup.document.querySelector("[data-saved-items-entry]")?.className,
    ).not.toContain("saved-items-page__item--unavailable");

    const hiddenPage = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [{ p: "11", v: "51", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    mockFetch(hiddenPage, (call) => {
      if (call.body.includes("MoreVariants")) {
        throw new Error("variant page failed");
      }
      const product = productFixture({ id: "11", title: "Coat" });
      product.variants.pageInfo = { hasNextPage: true, endCursor: "cursor-1" };
      return { data: { nodes: [product] } };
    });
    startPage(hiddenPage);
    await vi.waitFor(() =>
      expect(hiddenPage.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(hiddenPage.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
    expect(
      hiddenPage.document.querySelector("[data-saved-items-page-remove]"),
    ).toBeTruthy();
    expect(
      hiddenPage.document.querySelector("[data-saved-items-entry]")?.className,
    ).not.toContain("saved-items-page__item--unavailable");

    const foreign = loadPage(
      pageHtml({
        signedIn: true,
        items: [
          {
            p: "11",
            v: "999",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "40.00", currency: "GBP" },
          },
        ],
      }),
    );
    mockFetch(foreign, (call) => {
      if (call.body.includes("SavedVariant")) {
        return {
          data: {
            node: {
              id: "gid://shopify/ProductVariant/999",
              availableForSale: true,
              price: { amount: "10.0", currencyCode: "GBP" },
              compareAtPrice: null,
              selectedOptions: [{ name: "Size", value: "Foreign" }],
              image: null,
              product: { id: "gid://shopify/Product/22" },
            },
          },
        };
      }
      return {
        data: { nodes: [productFixture({ id: "11", title: "Coat", price: "18.0" })] },
      };
    });
    startPage(foreign);
    await vi.waitFor(() =>
      expect(foreign.document.body.textContent).toContain("Coat"),
    );
    expect(foreign.document.querySelector("[data-saved-items-price]")).toBeNull();
    expect(foreign.document.body.textContent).not.toContain("Now cheaper");
    expect(foreign.document.body.textContent).not.toContain("Foreign");
  });

  it("AC-16 retries a failed lookup once and keeps a twice-failed item visible", async () => {
    const items = [
      { p: "11", v: "999", t: "2026-12-22T11:00:00.000Z", pr: null },
      { p: "22", v: "221", t: "2026-12-22T10:00:00.000Z", pr: null },
    ];

    const variantRetry = loadPage(pageHtml({ signedIn: true, items }));
    let variantCalls = 0;
    mockFetch(variantRetry, (call) => {
      if (call.body.includes("SavedVariant")) {
        variantCalls += 1;
        if (variantCalls === 1) throw new Error("variant lookup failed");
        return {
          data: {
            node: {
              id: "gid://shopify/ProductVariant/999",
              availableForSale: true,
              price: { amount: "18.0", currencyCode: "GBP" },
              compareAtPrice: null,
              selectedOptions: [{ name: "Size", value: "XL" }],
              image: null,
              product: { id: "gid://shopify/Product/11" },
            },
          },
        };
      }
      const ids = (JSON.parse(call.body) as { variables: { ids: string[] } })
        .variables.ids;
      return {
        data: {
          nodes: ids.map((id) =>
            productFixture({
              id: id.split("/").pop() || "",
              title: id.includes("/11") ? "Coat" : "Boots",
            }),
          ),
        },
      };
    });
    startPage(variantRetry);
    await vi.waitFor(() =>
      expect(variantRetry.document.body.textContent).toContain("XL"),
    );
    expect(variantRetry.document.body.textContent).not.toContain(
      "This item could not be loaded.",
    );

    const productRetry = loadPage(pageHtml({ signedIn: true, items }));
    let productCalls = 0;
    mockFetch(productRetry, (call) => {
      if (call.body.includes("SavedProducts")) {
        productCalls += 1;
        if (productCalls === 1) throw new Error("product lookup failed");
      }
      if (call.body.includes("SavedVariant")) {
        return { data: { node: null } };
      }
      const ids = (JSON.parse(call.body) as { variables: { ids: string[] } })
        .variables.ids;
      return {
        data: {
          nodes: ids.map((id) =>
            productFixture({
              id: id.split("/").pop() || "",
              title: id.includes("/11") ? "Coat" : "Boots",
            }),
          ),
        },
      };
    });
    startPage(productRetry);
    await vi.waitFor(() =>
      expect(productRetry.document.body.textContent).toContain("Boots"),
    );
    expect(productRetry.document.body.textContent).toContain("Coat");

    for (const mode of ["show", "hide"] as const) {
      for (const kind of ["variant", "product"] as const) {
        const window = loadPage(
          pageHtml({ signedIn: true, unavailable: mode, items }),
        );
        mockFetch(window, (call) => {
          if (kind === "variant" && call.body.includes("SavedVariant")) {
            throw new Error("variant lookup failed");
          }
          if (kind === "product" && call.body.includes("SavedProducts")) {
            const ids = (
              JSON.parse(call.body) as { variables: { ids: string[] } }
            ).variables.ids;
            return {
              data: {
                nodes: ids.map((id) =>
                  id.includes("/11")
                    ? null
                    : productFixture({ id: "22", title: "Boots" }),
                ),
              },
              errors: ids.some((id) => id.includes("/11"))
                ? [{ message: "product lookup failed", path: ["nodes", 0] }]
                : [],
            };
          }
          if (call.body.includes("SavedVariant")) {
            return { data: { node: null } };
          }
          const ids = (JSON.parse(call.body) as { variables: { ids: string[] } })
            .variables.ids;
          return {
            data: {
              nodes: ids.map((id) =>
                productFixture({
                  id: id.split("/").pop() || "",
                  title: id.includes("/11") ? "Coat" : "Boots",
                }),
              ),
            },
          };
        });
        startPage(window);
        await vi.waitFor(() =>
          expect(window.document.body.textContent).toContain("Boots"),
        );
        await vi.waitFor(() =>
          expect(window.document.body.textContent).toContain(
            "This item could not be loaded.",
          ),
        );
        const failed = window.document.querySelector(
          "[data-product-id='11']",
        );
        expect(failed).toBeTruthy();
        expect(
          failed?.querySelector("[data-saved-items-page-remove]"),
        ).toBeTruthy();
        expect(
          failed?.querySelector("[data-saved-items-page-retry]"),
        ).toBeTruthy();
        expect(failed?.className).not.toContain(
          "saved-items-page__item--unavailable",
        );
        expect(
          window.document.querySelectorAll("[data-saved-items-entry]"),
        ).toHaveLength(2);
        expect(
          JSON.parse(
            window.document.querySelector("[data-saved-items-state]")
              ?.textContent || "{}",
          ).count,
        ).toBe(2);
      }
    }
  });

  it("AC-16 bounds split recovery, stalled bodies, and GraphQL failures", async () => {
    const eight = Array.from({ length: 8 }, (_, index) => ({
      p: String(index + 1),
      v: `${index + 1}1`,
      t: `2026-12-22T10:0${index}:00.000Z`,
      pr: null,
    }));
    const outage = loadPage(pageHtml({ signedIn: true, items: eight }));
    mockFetch(outage, () => {
      throw new Error("catalogue down");
    });
    startPage(outage);
    await vi.waitFor(() =>
      expect(outage.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(
      fetches.filter((call) => call.body.includes("SavedProducts")),
    ).toHaveLength(2);
    expect(outage.document.querySelectorAll("[data-saved-items-entry]")).toHaveLength(8);

    const stall = (window: Window, match: string) => {
      window.fetch = (async (input: unknown, init?: RequestInit) => {
        const call = {
          url: String(input),
          method: init?.method || "GET",
          body: String(init?.body || ""),
        };
        fetches.push(call);
        if (!call.body.includes(match)) {
          const ids = (JSON.parse(call.body) as { variables: { ids?: string[] } })
            .variables.ids;
          if (ids) {
            return new Response(
              JSON.stringify({
                data: {
                  nodes: ids.map((id) =>
                    productFixture({ id: id.split("/").pop() || "", title: "Coat" }),
                  ),
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
        }
        return {
          ok: true,
          json: () =>
            new Promise((_, reject) => {
              init?.signal?.addEventListener("abort", () => {
                reject(new Error("stalled"));
              });
            }),
        } as unknown as Response;
      }) as unknown as typeof window.fetch;
    };

    for (const step of ["SavedProducts", "SavedVariant", "MoreVariants"] as const) {
      fetches.length = 0;
      const window = loadPage(
        pageHtml({
          signedIn: true,
          timeout: "40",
          items: [
            {
              p: "11",
              v: step === "SavedVariant" ? "999" : "51",
              t: "2026-12-22T10:00:00.000Z",
              pr: null,
            },
          ],
        }),
      );
      if (step === "MoreVariants") {
        window.fetch = (async (input: unknown, init?: RequestInit) => {
          const call = {
            url: String(input),
            method: init?.method || "GET",
            body: String(init?.body || ""),
          };
          fetches.push(call);
          if (call.body.includes("MoreVariants")) {
            return {
              ok: true,
              json: () =>
                new Promise((_, reject) => {
                  init?.signal?.addEventListener("abort", () => {
                    reject(new Error("stalled"));
                  });
                }),
            } as unknown as Response;
          }
          const product = productFixture({ id: "11", title: "Coat" });
          product.variants.pageInfo = { hasNextPage: true, endCursor: "cursor-1" };
          return new Response(JSON.stringify({ data: { nodes: [product] } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as unknown as typeof window.fetch;
      } else {
        stall(window, step);
      }
      startPage(window);
      await vi.waitFor(() =>
        expect(window.document.body.textContent).toContain(
          "This item could not be loaded.",
        ),
      );
      expect(
        window.document.querySelector("[data-saved-items-page-retry]"),
      ).toBeTruthy();
      expect(
        fetches.filter((call) => call.body.includes(step)).length,
      ).toBe(2);
    }

    const slot = loadPage(
      pageHtml({
        signedIn: true,
        items: [
          { p: "11", v: "111", t: "2026-12-22T11:00:00.000Z", pr: null },
          { p: "22", v: "221", t: "2026-12-22T10:00:00.000Z", pr: null },
        ],
      }),
    );
    let slotCalls = 0;
    mockFetch(slot, (call) => {
      const ids = (JSON.parse(call.body) as { variables: { ids: string[] } }).variables
        .ids;
      slotCalls += 1;
      if (slotCalls === 1) {
        return {
          data: {
            nodes: [
              null,
              productFixture({ id: "22", title: "Boots" }),
            ],
          },
          errors: [{ message: "slot failed", path: ["nodes", 0] }],
        };
      }
      return {
        data: {
          nodes: ids.map((id) =>
            productFixture({ id: id.split("/").pop() || "", title: "Coat" }),
          ),
        },
      };
    });
    startPage(slot);
    await vi.waitFor(() => expect(slot.document.body.textContent).toContain("Coat"));
    expect(slot.document.body.textContent).toContain("Boots");
    expect(slotCalls).toBe(2);

    const missing = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    let missingCalls = 0;
    mockFetch(missing, () => {
      missingCalls += 1;
      return {};
    });
    startPage(missing);
    await vi.waitFor(() =>
      expect(missing.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(missingCalls).toBe(2);
    expect(missing.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
    expect(missing.document.body.textContent).not.toContain("No longer available");

    for (const kind of ["SavedVariant", "MoreVariants"] as const) {
      fetches.length = 0;
      const window = loadPage(
        pageHtml({
          signedIn: true,
          items: [
            {
              p: "11",
              v: kind === "SavedVariant" ? "999" : "51",
              t: "2026-12-22T10:00:00.000Z",
              pr: null,
            },
          ],
        }),
      );
      let calls = 0;
      mockFetch(window, (call) => {
        if (call.body.includes(kind)) {
          calls += 1;
          return { data: { node: null }, errors: [{ message: "failed" }] };
        }
        const product = productFixture({ id: "11", title: "Coat" });
        if (kind === "MoreVariants") {
          product.variants.pageInfo = { hasNextPage: true, endCursor: "cursor-1" };
        }
        return { data: { nodes: [product] } };
      });
      startPage(window);
      await vi.waitFor(() =>
        expect(window.document.body.textContent).toContain(
          "This item could not be loaded.",
        ),
      );
      expect(calls).toBe(2);
    }

    const partialProduct = loadPage(
      pageHtml({
        signedIn: true,
        items: [
          { p: "11", v: "111", t: "2026-12-22T11:00:00.000Z", pr: null },
          { p: "22", v: "221", t: "2026-12-22T10:00:00.000Z", pr: null },
        ],
      }),
    );
    let productCalls = 0;
    mockFetch(partialProduct, (call) => {
      const ids = (JSON.parse(call.body) as { variables: { ids: string[] } }).variables.ids;
      productCalls += 1;
      if (productCalls === 1) {
        return {
          data: {
            nodes: [
              productFixture({ id: "11", title: "Coat" }),
              productFixture({ id: "22", title: "Boots" }),
            ],
          },
          errors: [{ message: "image failed", path: ["nodes", 0, "featuredImage"] }],
        };
      }
      return {
        data: {
          nodes: ids.map((id) =>
            productFixture({ id: id.split("/").pop() || "", title: "Coat" }),
          ),
        },
      };
    });
    startPage(partialProduct);
    await vi.waitFor(() =>
      expect(partialProduct.document.body.textContent).toContain("Boots"),
    );
    expect(partialProduct.document.body.textContent).toContain("Coat");
    expect(productCalls).toBe(2);

    const missingVariants = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [
          { p: "11", v: "111", t: "2026-12-22T11:00:00.000Z", pr: null },
          { p: "22", v: "221", t: "2026-12-22T10:00:00.000Z", pr: null },
        ],
      }),
    );
    mockFetch(missingVariants, (call) => {
      const ids = (JSON.parse(call.body) as { variables: { ids: string[] } }).variables.ids;
      return {
        data: {
          nodes: ids.map((id) =>
            id.includes("/11")
              ? { id: "gid://shopify/Product/11", title: "Coat" }
              : productFixture({ id: "22", title: "Boots" }),
          ),
        },
      };
    });
    startPage(missingVariants);
    await vi.waitFor(() =>
      expect(missingVariants.document.body.textContent).toContain("Boots"),
    );
    await vi.waitFor(() =>
      expect(missingVariants.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(
      missingVariants.document.querySelector("[data-product-id='11'] [data-saved-items-page-remove]"),
    ).toBeTruthy();
    expect(
      missingVariants.document.querySelector("[data-product-id='11'] [data-saved-items-page-retry]"),
    ).toBeTruthy();

    const missingParent = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [{ p: "11", v: "999", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    let parentCalls = 0;
    mockFetch(missingParent, (call) => {
      if (call.body.includes("SavedVariant")) {
        parentCalls += 1;
        return { data: { node: { id: "11" } } };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(missingParent);
    await vi.waitFor(() =>
      expect(missingParent.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(parentCalls).toBe(2);
    expect(missingParent.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
    expect(missingParent.document.body.textContent).not.toContain("No longer available");

    for (const unavailable of ["show", "hide"] as const) {
      fetches.length = 0;
      const missingId = loadPage(
        pageHtml({
          signedIn: true,
          unavailable,
          items: [{ p: "11", v: "999", t: "2026-12-22T10:00:00.000Z", pr: null }],
        }),
      );
      let missingIdCalls = 0;
      mockFetch(missingId, (call) => {
        if (call.body.includes("SavedVariant")) {
          missingIdCalls += 1;
          return {
            data: {
              node: {
                availableForSale: true,
                price: { amount: "10.0", currencyCode: "GBP" },
                compareAtPrice: null,
                selectedOptions: [{ name: "Size", value: "M" }],
                image: null,
                product: { id: "gid://shopify/Product/11" },
              },
            },
          };
        }
        return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
      });
      startPage(missingId);
      await vi.waitFor(() =>
        expect(missingId.document.body.textContent).toContain(
          "This item could not be loaded.",
        ),
      );
      expect(missingIdCalls).toBe(2);
      expect(missingId.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
      expect(
        missingId.document.querySelector("[data-saved-items-page-remove]"),
      ).toBeTruthy();
      expect(
        missingId.document.querySelector("[data-saved-items-page-retry]"),
      ).toBeTruthy();
      expect(missingId.document.body.textContent).not.toContain("No longer available");
    }

    const mismatchedId = loadPage(
      pageHtml({
        signedIn: true,
        unavailable: "hide",
        items: [{ p: "11", v: "999", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    let mismatchedCalls = 0;
    mockFetch(mismatchedId, (call) => {
      if (call.body.includes("SavedVariant")) {
        mismatchedCalls += 1;
        return {
          data: {
            node: {
              id: "gid://shopify/ProductVariant/111",
              availableForSale: true,
              price: { amount: "10.0", currencyCode: "GBP" },
              compareAtPrice: null,
              selectedOptions: [{ name: "Size", value: "M" }],
              image: null,
              product: { id: "gid://shopify/Product/11" },
            },
          },
        };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(mismatchedId);
    await vi.waitFor(() =>
      expect(mismatchedId.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(mismatchedCalls).toBe(2);
    expect(mismatchedId.document.querySelector("[data-saved-items-entry]")).toBeTruthy();
    expect(mismatchedId.document.body.textContent).not.toContain("No longer available");

    for (const kind of ["SavedVariant", "MoreVariants"] as const) {
      fetches.length = 0;
      const window = loadPage(
        pageHtml({
          signedIn: true,
          items: [
            {
              p: "11",
              v: kind === "SavedVariant" ? "999" : "51",
              t: "2026-12-22T10:00:00.000Z",
              pr: null,
            },
          ],
        }),
      );
      let calls = 0;
      mockFetch(window, (call) => {
        if (call.body.includes(kind)) {
          calls += 1;
          return {
            data: {
              node: {
                id: "gid://shopify/ProductVariant/999",
                product: { id: "gid://shopify/Product/11" },
                variants: { nodes: [], pageInfo: { hasNextPage: false } },
              },
            },
            errors: [{ message: "image failed", path: ["node", "image"] }],
          };
        }
        const product = productFixture({ id: "11", title: "Coat" });
        if (kind === "MoreVariants") {
          product.variants.pageInfo = { hasNextPage: true, endCursor: "cursor-1" };
        }
        return { data: { nodes: [product] } };
      });
      startPage(window);
      await vi.waitFor(() =>
        expect(window.document.body.textContent).toContain(
          "This item could not be loaded.",
        ),
      );
      expect(calls).toBe(2);
      expect(window.document.querySelector("[data-saved-items-page-retry]")).toBeTruthy();
    }
  });

  it("pages remaining sizes and shows a saved variant past the first 50", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      id: `gid://shopify/ProductVariant/${index + 1}`,
      availableForSale: true,
      price: { amount: "20.0", currencyCode: "GBP" },
      compareAtPrice: null,
      selectedOptions: [
        { name: "Colour", value: "Navy" },
        { name: "Size", value: `S${index + 1}` },
      ],
      image: null,
    }));
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [{ p: "11", v: "51", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );
    mockFetch(window, (call) => {
      if (call.body.includes("MoreVariants")) {
        return {
          data: {
            node: {
              variants: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: "gid://shopify/ProductVariant/51",
                    availableForSale: true,
                    price: { amount: "31.0", currencyCode: "GBP" },
                    compareAtPrice: null,
                    selectedOptions: [
                      { name: "Colour", value: "Navy" },
                      { name: "Size", value: "S51" },
                    ],
                    image: null,
                  },
                ],
              },
            },
          },
        };
      }
      const product = productFixture({ id: "11", title: "Coat" });
      product.variants = {
        pageInfo: { hasNextPage: true, endCursor: "c1" },
        nodes: firstPage,
      };
      return { data: { nodes: [product] } };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-price]")?.textContent).toContain(
        "31.0",
      ),
    );
    expect(window.document.body.textContent).toContain("S51");
  });

  it("AC-3 retries only the failed slice and keeps later batches", async () => {
    const items = Array.from({ length: 17 }, (_, index) => ({
      p: String(index + 1),
      v: `${index + 1}1`,
      t: `2026-12-22T10:${String(index).padStart(2, "0")}:00.000Z`,
      pr: null,
    }));
    const window = loadPage(pageHtml({ signedIn: true, items }));
    let failedOnce = false;
    mockFetch(window, (call) => {
      const body = JSON.parse(call.body) as { variables: { ids?: string[] } };
      const ids = body.variables.ids || [];
      if (ids.length === 8 && !failedOnce) {
        failedOnce = true;
        throw new Error("first batch failed");
      }
      return {
        data: {
          nodes: ids.map((id) => {
            const numeric = id.split("/").pop() || "";
            return productFixture({ id: numeric, title: `Item ${numeric}` });
          }),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 17"),
    );
    const nodeCalls = fetches.filter((call) => call.body.includes("SavedProducts"));
    expect(
      nodeCalls.some((call) => {
        const ids = (JSON.parse(call.body) as { variables: { ids: string[] } })
          .variables.ids;
        return ids.length === 8;
      }),
    ).toBe(true);
    expect(nodeCalls.length).toBeLessThan(17);
  });

  it("AC-3 keeps a partial GraphQL success and lets the first batch be used", async () => {
    const items = Array.from({ length: 9 }, (_, index) => ({
      p: String(index + 1),
      v: `${index + 1}1`,
      t: `2026-12-22T11:${String(index).padStart(2, "0")}:00.000Z`,
      pr: null,
    }));
    const window = loadPage(pageHtml({ signedIn: true, items }));
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let batch = 0;
    mockFetch(window, async (call) => {
      const body = JSON.parse(call.body) as { variables: { ids?: string[] } };
      const ids = body.variables.ids || [];
      batch += 1;
      if (batch === 1) {
        return {
          data: {
            nodes: ids.map((id) => {
              const numeric = id.split("/").pop() || "";
              return productFixture({ id: numeric, title: `Item ${numeric}` });
            }),
          },
        };
      }
      await gate;
      return {
        data: {
          nodes: [productFixture({ id: "1", title: "Item 1" })],
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 9"),
    );
    expect(window.document.body.textContent).not.toContain("Item 1");
    const select = window.document.querySelector(
      "[data-product-id='9'] [data-saved-items-size]",
    ) as unknown as { value: string; dispatchEvent: (event: unknown) => void };
    expect(select).toBeTruthy();
    select.value = "92";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    release?.();
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 1"),
    );
  });

  it("maps a regional language and translated colour-first options", async () => {
    const html = pageHtml({
      signedIn: true,
      items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
    }).replace('data-language="EN"', 'data-language="PT-BR"');
    const window = loadPage(html);
    const product = productFixture({ id: "11", title: "Casaco", colour: "Azul" });
    product.options = [
      { name: "Cor", optionValues: [{ name: "Azul" }] },
      { name: "Tamanho", optionValues: [{ name: "M" }, { name: "L" }] },
    ];
    product.variants.nodes[0]!.selectedOptions = [
      { name: "Cor", value: "Azul" },
      { name: "Tamanho", value: "M" },
    ];
    product.variants.nodes[1]!.selectedOptions = [
      { name: "Cor", value: "Azul" },
      { name: "Tamanho", value: "L" },
    ];
    mockFetch(window, () => ({ data: { nodes: [product] } }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Casaco"),
    );
    expect(fetches.some((call) => call.body.includes("language:PT_BR"))).toBe(true);
    expect(window.document.body.textContent).toContain("Azul");
    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as {
      options: Array<{ textContent: string | null }>;
    };
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "M",
      "L",
    ]);
  });

  it("AC-7 greys a missing product, keeps a hidden row, and shows it again", async () => {
    const shown = loadPage(
      pageHtml({
        signedIn: false,
        items: [],
      }),
    );
    shown.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        { p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null },
      ]),
    );
    mockFetch(shown, () => ({ data: { nodes: [null] } }));
    startPage(shown);
    await vi.waitFor(() =>
      expect(shown.document.body.textContent).toContain("No longer available"),
    );
    const missing = shown.document.querySelector("[data-saved-items-entry]");
    expect(missing?.className).toContain("saved-items-page__item--unavailable");
    expect(missing?.querySelector("h2")?.textContent).toBe("No longer available");
    expect(missing?.querySelector("[data-saved-items-page-remove]")).toBeTruthy();
    (
      missing?.querySelector("[data-saved-items-page-remove]") as unknown as {
        click: () => void;
      }
    ).click();
    expect(shown.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"p":"11"',
    );
    await commitPage(shown);
    expect(shown.localStorage.getItem("saved_items_640264ab53e5")).toBe("[]");

    const hidden = loadPage(
      pageHtml({
        signedIn: false,
        unavailable: "hide",
        items: [],
      }),
    );
    hidden.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        { p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null },
      ]),
    );
    mockFetch(hidden, () => ({ data: { nodes: [null] } }));
    startPage(hidden);
    await vi.waitFor(() =>
      expect(hidden.document.querySelector("[data-saved-items-entry]")).toBeNull(),
    );
    expect(hidden.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"p":"11"',
    );

    const capacity = [
      { p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null },
      { p: "22", v: "221", t: "2026-12-22T11:00:00.000Z", pr: null },
      { p: "33", v: "331", t: "2026-12-22T10:00:00.000Z", pr: null },
    ];
    const full = loadPage(
      pageHtml({
        signedIn: false,
        unavailable: "hide",
        items: [],
      }),
    );
    full.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify(capacity),
    );
    mockFetch(full, (call) => {
      const ids = (JSON.parse(call.body) as { variables: { ids: string[] } })
        .variables.ids;
      return {
        data: {
          nodes: ids.map((id) =>
            id.includes("/11")
              ? null
              : productFixture({
                  id: id.split("/").pop() || "",
                  title: `Item ${id.split("/").pop()}`,
                }),
          ),
        },
      };
    });
    startPage(full);
    await vi.waitFor(() =>
      expect(full.document.body.textContent).toContain("Item 22"),
    );
    expect(full.document.querySelector("[data-product-id='11']")).toBeNull();
    expect(
      JSON.parse(full.localStorage.getItem("saved_items_640264ab53e5") || "[]"),
    ).toHaveLength(3);

    const again = loadPage(
      pageHtml({
        signedIn: false,
        items: [],
      }),
    );
    again.localStorage.setItem(
      "saved_items_640264ab53e5",
      full.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    );
    mockFetch(again, (call) => {
      const ids = (JSON.parse(call.body) as { variables: { ids: string[] } })
        .variables.ids;
      return {
        data: {
          nodes: ids.map((id) =>
            productFixture({
              id: id.split("/").pop() || "",
              title: `Item ${id.split("/").pop()}`,
            }),
          ),
        },
      };
    });
    startPage(again);
    await vi.waitFor(() =>
      expect(again.document.body.textContent).toContain("Item 11"),
    );
    expect(
      JSON.parse(again.localStorage.getItem("saved_items_640264ab53e5") || "[]"),
    ).toHaveLength(3);
  });

  it("AC-10 does not show now cheaper for equal, higher, or null prices", async () => {
    for (const pr of [
      { amount: "18.00", currency: "GBP" },
      { amount: "10.00", currency: "GBP" },
      null,
    ]) {
      const window = loadPage(
        pageHtml({
          signedIn: true,
          items: [
            {
              p: "11",
              v: "111",
              t: "2026-12-22T10:00:00.000Z",
              pr,
            },
          ],
        }),
      );
      mockFetch(window, () => ({
        data: {
          nodes: [productFixture({ id: "11", title: "Coat", price: "18.0" })],
        },
      }));
      startPage(window);
      await vi.waitFor(() =>
        expect(window.document.body.textContent).toContain("Coat"),
      );
      expect(window.document.body.textContent).not.toContain("Now cheaper");
    }
  });

  it("preselects a saved variant that is not the first option", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: [] }));
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "15664162177363",
          v: "69229454131539",
          t: "2026-12-22T10:00:00.000Z",
          pr: { amount: "25.00", currency: "GBP" },
        },
      ]),
    );
    mockFetch(window, () => ({
      data: {
        nodes: [
          {
            id: "gid://shopify/Product/15664162177363",
            title: "Gift Card",
            handle: "gift-card",
            availableForSale: true,
            featuredImage: {
              url: "https://cdn.example/g.jpg",
              altText: "Gift Card",
            },
            options: [
              {
                name: "Denominations",
                optionValues: [{ name: "$10" }, { name: "$25" }],
              },
            ],
            variants: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "gid://shopify/ProductVariant/111",
                  availableForSale: true,
                  price: { amount: "10.0", currencyCode: "GBP" },
                  compareAtPrice: null,
                  selectedOptions: [{ name: "Denominations", value: "$10" }],
                  image: null,
                },
                {
                  id: "gid://shopify/ProductVariant/69229454131539",
                  availableForSale: true,
                  price: { amount: "25.0", currencyCode: "GBP" },
                  compareAtPrice: null,
                  selectedOptions: [{ name: "Denominations", value: "$25" }],
                  image: null,
                },
              ],
            },
          },
        ],
      },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-size]")).toBeTruthy(),
    );
    const select = window.document.querySelector(
      "[data-saved-items-size]",
    ) as unknown as { value: string };
    expect(select.value).toBe("69229454131539");
    expect(
      window.document.querySelector("[data-saved-items-price]")?.textContent,
    ).toContain("25.0");
  });

  it("AC-7/9 links an available entry's image and title, leaving the other controls outside", async () => {
    const html = pageHtml({
      signedIn: true,
      items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
    }).replace(
      'data-language="EN"',
      'data-language="EN" data-root="/"',
    );
    const window = loadPage(html);
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    const entry = window.document.querySelector("[data-saved-items-entry]");
    const links = [...(entry?.querySelectorAll("a") || [])];
    expect(links).toHaveLength(2);
    expect(links.every((link) => link.getAttribute("href") === "/products/coat")).toBe(
      true,
    );
    expect(entry?.querySelector("h2 a")?.textContent).toBe("Coat");
    expect(entry?.querySelector("a img.saved-items-page__image")).toBeTruthy();
    expect(
      entry?.querySelector("a img.saved-items-page__image")?.closest("a")?.getAttribute(
        "aria-label",
      ),
    ).toBe("Coat");
    expect(
      entry?.querySelector("[data-saved-items-size]")?.closest("a"),
    ).toBeNull();
    expect(
      entry?.querySelector("[data-saved-items-page-remove]")?.closest("a"),
    ).toBeNull();
    expect(fetches.every((call) => call.url.includes("/api/2026-07/graphql.json"))).toBe(
      true,
    );
  });

  it("AC-8 leaves an unavailable or failed entry unlinked", async () => {
    const failed = loadPage(
      pageHtml({
        signedIn: true,
        items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }).replace('data-language="EN"', 'data-language="EN" data-root="/"'),
    );
    mockFetch(failed, () => {
      throw new Error("catalogue down");
    });
    startPage(failed);
    await vi.waitFor(() =>
      expect(failed.document.body.textContent).toContain(
        "This item could not be loaded.",
      ),
    );
    expect(failed.document.querySelector("[data-saved-items-entry] a")).toBeNull();

    const missing = loadPage(
      pageHtml({
        signedIn: true,
        items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }).replace('data-language="EN"', 'data-language="EN" data-root="/"'),
    );
    mockFetch(missing, () => ({ data: { nodes: [null] } }));
    startPage(missing);
    await vi.waitFor(() =>
      expect(missing.document.body.textContent).toContain("No longer available"),
    );
    expect(missing.document.querySelector("[data-saved-items-entry] a")).toBeNull();
  });

  it("AC-10 builds the product link from a non-default market and language root", async () => {
    const html = pageHtml({
      signedIn: true,
      items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
    })
      .replace('data-country="GB"', 'data-country="FR"')
      .replace('data-language="EN"', 'data-language="FR" data-root="/fr/"');
    const window = loadPage(html);
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Manteau" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Manteau"),
    );
    const hrefs = [
      ...(window.document.querySelectorAll("[data-saved-items-entry] a") || []),
    ].map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual(["/fr/products/manteau", "/fr/products/manteau"]);
    expect(hrefs.every((href) => href !== "/products/manteau")).toBe(true);
  });
});

describe("fix round 7 saved page", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    vi.restoreAllMocks();
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
  });

  it("lists a confirmed item when the saved page Liquid is still empty", async () => {
    const html = `
      <div data-saved-items-embed hidden></div>
      ${pageHtml({ signedIn: true, items: [] }).replace(
        '"signedIn":true',
        '"signedIn":true,"customerId":"101"',
      )}
    `;
    const window = loadPage(html);
    window.sessionStorage.setItem("saved_items_shopper_640264ab53e5", "101");
    window.sessionStorage.setItem(
      "saved_items_confirmed_101_640264ab53e5",
      JSON.stringify({
        customerId: "101",
        marketKey: "640264ab53e5",
        at: Date.now(),
        items: [
          {
            p: "11",
            v: "111",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "25.00", currency: "GBP" },
          },
        ],
      }),
    );
    window.eval(readAsset("saved-items-confirm.js"));
    window.eval(readAsset("saved-items-ui-core.js"));
    window.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof window.fetch;
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    expect(
      (
        window.document.querySelector(
          "[data-saved-items-page-empty]",
        ) as unknown as { hidden: boolean }
      ).hidden,
    ).toBe(true);
    const page = (
      window as unknown as {
        SavedItemsPage: {
          state: {
            items: Array<{
              p: string;
              t: string;
              pr: { amount: string; currency: string } | null;
            }>;
          };
        };
      }
    ).SavedItemsPage;
    expect(page.state.items).toEqual([
      {
        p: "11",
        v: "111",
        t: "2026-12-22T10:00:00.000Z",
        pr: { amount: "25.00", currency: "GBP" },
        w: null,
      },
    ]);
  });
});

describe("fix round 8 saved page", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    vi.restoreAllMocks();
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
  });

  function signedPage(items: Array<Record<string, unknown>>) {
    return `
      <div data-saved-items-embed hidden></div>
      ${pageHtml({ signedIn: true, items }).replace(
        '"signedIn":true',
        '"signedIn":true,"customerId":"101"',
      )}
    `;
  }

  it("reconciles a bound empty page from a seeded confirmation on restore", async () => {
    const window = loadPage(signedPage([]));
    window.eval(readAsset("saved-items-confirm.js"));
    window.eval(readAsset("saved-items-ui-core.js"));
    window.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof window.fetch;
    startPage(window);
    await vi.waitFor(() =>
      expect(
        (
          window.document.querySelector(
            "[data-saved-items-page-empty]",
          ) as unknown as { hidden: boolean }
        ).hidden,
      ).toBe(false),
    );

    window.sessionStorage.setItem("saved_items_shopper_640264ab53e5", "101");
    window.sessionStorage.setItem(
      "saved_items_confirmed_101_640264ab53e5",
      JSON.stringify({
        customerId: "101",
        marketKey: "640264ab53e5",
        at: Date.now(),
        additions: [
          {
            p: "11",
            v: "111",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "25.00", currency: "GBP" },
          },
        ],
        held: [
          {
            p: "11",
            v: "111",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "25.00", currency: "GBP" },
          },
        ],
      }),
    );
    const pageshow = new window.Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    window.dispatchEvent(pageshow);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    expect(
      (
        window.document.querySelector(
          "[data-saved-items-page-empty]",
        ) as unknown as { hidden: boolean }
      ).hidden,
    ).toBe(true);
  });

  it("keeps held metadata and the tile price through a real save and lagging navigation", async () => {
    const listing = new Window({ url: "https://shop.example/collections/all" });
    listing.document.body.innerHTML = `
      <script type="application/json" data-saved-items-state>${JSON.stringify({
        marketKey: "640264ab53e5",
        signedIn: true,
        customerId: "101",
        items: [],
        count: 0,
        limit: 250,
        savingAvailable: true,
        resolutionFailed: false,
        proxyPath: "/apps/saved-items",
        strings: { save: "Save", saved: "Saved", saveNamed: "Save {product}", removeNamed: "Remove {product}" },
      })}</script>
      <article data-saved-items-product="22">
        <span data-saved-items-name>Boots</span>
        <span data-saved-items-heart></span>
        <span data-saved-items-price="29.00" data-saved-items-currency="GBP">£29.00</span>
      </article>
      <article data-saved-items-product="11">
        <span data-saved-items-name>Coat</span>
        <span data-saved-items-heart></span>
        <span data-saved-items-price="19.99" data-saved-items-currency="GBP">£19.99</span>
      </article>
    `;
    (globalThis as unknown as { window: Window }).window = listing;
    (globalThis as unknown as { document: typeof listing.document }).document =
      listing.document;
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
    require("../extensions/saved-items/assets/saved-items.js");
    listing.eval(readAsset("saved-items-form.js"));
    listing.eval(readAsset("saved-items-confirm.js"));
    listing.eval(readAsset("saved-items-ui-core.js"));
    listing.eval(readAsset("saved-items-ui.js"));
    listing.eval(readAsset("saved-items-tiles-config.js"));
    listing.eval(readAsset("saved-items-tiles-dom.js"));
    listing.eval(readAsset("saved-items-tiles.js"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    listing.fetch = (async (_input: unknown, init?: RequestInit) => {
      const productId = JSON.parse(String(init?.body || "{}")).productId;
      const items =
        productId === "11"
          ? [
              { p: "22", v: null },
              { p: "11", v: null },
            ]
          : [{ p: "22", v: null }];
      return new Response(
        JSON.stringify({ items, count: items.length, removed: null }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof listing.fetch;
    (
      listing.document
        .querySelector("[data-saved-items-product='22'] [data-saved-items-toggle]") as unknown as {
        click: () => void;
      }
    ).click();
    let capturedTwentyTwo: { p: string; t?: string; pr?: { amount: string } } | undefined;
    await vi.waitFor(() => {
      const pending = JSON.parse(
        listing.sessionStorage.getItem("saved_items_confirmed_101_640264ab53e5") || "{}",
      ) as { additions?: Array<{ p: string; t?: string; pr?: { amount: string } }> };
      capturedTwentyTwo = pending.additions?.find((item) => item.p === "22");
      expect(capturedTwentyTwo?.t).toBeTruthy();
    });
    (
      listing.document
        .querySelector("[data-saved-items-product='11'] [data-saved-items-toggle]") as unknown as {
        click: () => void;
      }
    ).click();
    let capturedEleven: { p: string; t?: string; pr?: { amount: string } } | undefined;
    await vi.waitFor(() => {
      const pending = JSON.parse(
        listing.sessionStorage.getItem("saved_items_confirmed_101_640264ab53e5") || "{}",
      ) as { additions?: Array<{ p: string; t?: string; pr?: { amount: string } }> };
      expect(pending.additions?.map((item) => item.p)).toEqual(["22", "11"]);
      capturedEleven = pending.additions?.find((item) => item.p === "11");
      expect(capturedEleven?.t).toBeTruthy();
    });
    expect(capturedTwentyTwo?.t).toBeTruthy();
    expect(capturedEleven?.t).toBeTruthy();

    const pageWindow = loadPage(signedPage([]));
    for (let i = 0; i < listing.sessionStorage.length; i += 1) {
      const key = listing.sessionStorage.key(i);
      if (key) {
        pageWindow.sessionStorage.setItem(
          key,
          listing.sessionStorage.getItem(key) || "",
        );
      }
    }
    pageWindow.eval(readAsset("saved-items-confirm.js"));
    pageWindow.eval(readAsset("saved-items-ui-core.js"));
    pageWindow.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: {
            nodes: [
              productFixture({ id: "22", title: "Boots" }),
              productFixture({ id: "11", title: "Coat" }),
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof pageWindow.fetch;
    startPage(pageWindow);
    await vi.waitFor(() =>
      expect(pageWindow.document.body.textContent).toContain("Coat"),
    );
    expect(pageWindow.document.body.textContent).toContain("Boots");
    const page = (
      pageWindow as unknown as {
        SavedItemsPage: {
          state: {
            items: Array<{
              p: string;
              t?: string;
              pr: { amount: string; currency: string } | null;
            }>;
          };
        };
      }
    ).SavedItemsPage;
    const held = page.state.items.find((item) => item.p === "22");
    const saved = page.state.items.find((item) => item.p === "11");
    expect(held?.t).toBe(capturedTwentyTwo?.t);
    expect(held?.pr).toEqual({ amount: "29.00", currency: "GBP" });
    expect(saved?.pr).toEqual({ amount: "19.99", currency: "GBP" });
    expect(saved?.t).toBe(capturedEleven?.t);
  });

  it("keeps explicit replacement dates and prices after an ID-only save", async () => {
    const pageWindow = loadPage(signedPage([]));
    pageWindow.sessionStorage.setItem("saved_items_shopper_640264ab53e5", "101");
    pageWindow.sessionStorage.setItem(
      "saved_items_confirmed_101_640264ab53e5",
      JSON.stringify({
        customerId: "101",
        marketKey: "640264ab53e5",
        at: Date.now(),
        additions: [
          {
            p: "11",
            v: null,
            t: "2026-03-03T03:03:03.000Z",
            pr: { amount: "11.11", currency: "GBP" },
          },
        ],
        held: [
          {
            p: "11",
            v: null,
            t: "2026-03-03T03:03:03.000Z",
            pr: { amount: "11.11", currency: "GBP" },
          },
        ],
      }),
    );
    pageWindow.eval(readAsset("saved-items-confirm.js"));
    pageWindow.eval(readAsset("saved-items-ui-core.js"));
    pageWindow.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof pageWindow.fetch;
    startPage(pageWindow);
    await vi.waitFor(() =>
      expect(pageWindow.document.body.textContent).toContain("Coat"),
    );
    const page = (
      pageWindow as unknown as {
        SavedItemsPage: {
          state: {
            items: Array<{
              p: string;
              t?: string;
              pr: { amount: string; currency: string } | null;
            }>;
          };
        };
      }
    ).SavedItemsPage;
    const saved = page.state.items.find((item) => item.p === "11");
    expect(saved?.t).toBe("2026-03-03T03:03:03.000Z");
    expect(saved?.pr).toEqual({ amount: "11.11", currency: "GBP" });
  });
});

describe("fix round 9 saved page", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    vi.restoreAllMocks();
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
  });

  it("runs one catalogue batch on a bound-page restore and on ordinary pageshow", async () => {
    const window = loadPage(`
      <div data-saved-items-embed hidden></div>
      ${pageHtml({ signedIn: true, items: [] }).replace(
        '"signedIn":true',
        '"signedIn":true,"customerId":"101"',
      )}
    `);
    window.eval(readAsset("saved-items-confirm.js"));
    window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    const fetches: FetchCall[] = [];
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      fetches.push({
        url: String(input),
        method: init?.method || "GET",
        body: String(init?.body || ""),
      });
      return new Response(
        JSON.stringify({
          data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof window.fetch;
    startPage(window);
    await vi.waitFor(() =>
      expect(
        (
          window.document.querySelector(
            "[data-saved-items-page-empty]",
          ) as unknown as { hidden: boolean }
        ).hidden,
      ).toBe(false),
    );

    window.sessionStorage.setItem("saved_items_shopper_640264ab53e5", "101");
    window.sessionStorage.setItem(
      "saved_items_confirmed_101_640264ab53e5",
      JSON.stringify({
        customerId: "101",
        marketKey: "640264ab53e5",
        additions: [
          {
            p: "11",
            v: "111",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "25.00", currency: "GBP" },
            at: Date.now(),
          },
        ],
        held: [],
      }),
    );

    const catalogCalls = () =>
      fetches.filter((call) => call.url.includes("/api/2026-07/graphql.json")).length;

    const persisted = new window.Event("pageshow");
    Object.defineProperty(persisted, "persisted", { value: true });
    window.dispatchEvent(persisted);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    expect(catalogCalls()).toBe(1);

    window.dispatchEvent(new window.Event("pageshow"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(catalogCalls()).toBe(1);
  });
});

describe("fix round 10 saved page", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    vi.restoreAllMocks();
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
  });

  it("fetches the catalogue once on a populated fresh load and once more on restore", async () => {
    const window = loadPage(`
      <div data-saved-items-embed hidden></div>
      ${pageHtml({
        signedIn: true,
        items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }).replace('"signedIn":true', '"signedIn":true,"customerId":"101"')}
    `);
    window.eval(readAsset("saved-items-confirm.js"));
    window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    const fetches: FetchCall[] = [];
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      fetches.push({
        url: String(input),
        method: init?.method || "GET",
        body: String(init?.body || ""),
      });
      return new Response(
        JSON.stringify({
          data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof window.fetch;
    startPage(window);
    window.dispatchEvent(new window.Event("pageshow"));
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    const catalogCalls = () =>
      fetches.filter((call) => call.url.includes("/api/2026-07/graphql.json")).length;
    expect(catalogCalls()).toBe(1);

    const persisted = new window.Event("pageshow");
    Object.defineProperty(persisted, "persisted", { value: true });
    window.dispatchEvent(persisted);
    await vi.waitFor(() => expect(catalogCalls()).toBe(2));
  });
});

describe("fix round 11 saved page", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    vi.restoreAllMocks();
    delete require.cache[
      require.resolve("../extensions/saved-items/assets/saved-items.js")
    ];
  });

  it("keeps page remove, tile, and header count on the shared membership", async () => {
    const window = loadPage(`
      <div data-saved-items-embed hidden></div>
      ${pageHtml({
        signedIn: true,
        items: [{ p: "11", v: "111", t: "2026-12-22T10:00:00.000Z", pr: null }],
      }).replace('"signedIn":true', '"signedIn":true,"customerId":"101"')}
      <span data-saved-items-count></span>
      <div class="product-card-wrapper">
        <a id="CardLink-template--1__grid-11" href="/products/11">One</a>
        <h3 class="card__heading"><a href="/products/11">One</a></h3>
      </div>
      <div class="product-card-wrapper">
        <a id="CardLink-template--1__grid-22" href="/products/22">Twenty-two</a>
        <h3 class="card__heading"><a href="/products/22">Twenty-two</a></h3>
      </div>
    `);
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
    window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    window.eval(readAsset("saved-items-tiles-config.js"));
    window.eval(readAsset("saved-items-tiles-dom.js"));
    window.eval(readAsset("saved-items-tiles.js"));
    window.fetch = (async (input: unknown) => {
      if (String(input).includes("/remove")) {
        return new Response(
          JSON.stringify({
            items: [{ p: "22", v: null }],
            count: 1,
            removed: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof window.fetch;
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    await vi.waitFor(() =>
      expect(
        window.document
          .querySelector("#CardLink-template--1__grid-11")
          ?.closest(".product-card-wrapper")
          ?.querySelector("[data-saved-items-toggle]"),
      ).toBeTruthy(),
    );
    (
      window.document.querySelector(
        "[data-saved-items-page-remove]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(
        (
          window.document.querySelector(
            "[data-saved-items-page-empty]",
          ) as unknown as { hidden: boolean }
        ).hidden,
      ).toBe(false),
    );
    expect(
      window.document
        .querySelector("#CardLink-template--1__grid-22")
        ?.closest(".product-card-wrapper")
        ?.querySelector("[data-saved-items-toggle]")
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(window.document.querySelector("[data-saved-items-count]")?.textContent).toBe(
      "0",
    );
  });
});
