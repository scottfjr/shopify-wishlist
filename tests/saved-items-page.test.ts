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
      data-empty-link="/"
    >
      <p data-saved-items-page-status hidden></p>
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
  require("../extensions/saved-items/assets/saved-items.js");
  window.eval(readAsset("saved-items-catalog.js"));
  window.eval(readAsset("saved-items-page-render.js"));
  return window;
}

function startPage(window: Window) {
  window.eval(readAsset("saved-items-page-ui.js"));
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
      const payload = handler(call);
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
    mockFetch(window, (call) => {
      expect(call.url).toContain("/api/2026-07/graphql.json");
      expect(call.body).not.toContain("saved_items");
      return {
        data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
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
    mockFetch(window, (call) => {
      const body = JSON.parse(call.body) as { variables: { ids: string[] } };
      if (body.variables.ids.length > 1) {
        throw new Error("batch failed");
      }
      if (body.variables.ids[0]?.includes("/22")) {
        throw new Error("single failed");
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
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
    (
      window.document.querySelector(
        "[data-saved-items-page-remove]",
      ) as unknown as { click: () => void }
    ).click();
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBe("[]");
    expect(fetches.every((call) => !call.url.includes("/apps/"))).toBe(true);
  });
});
