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
}) {
  const variantId = `${options.id}1`;
  return {
    id: `gid://shopify/Product/${options.id}`,
    title: options.title,
    handle: options.title.toLowerCase(),
    availableForSale: options.available !== false,
    featuredImage: { url: "https://cdn.example/p.jpg", altText: options.title },
    options: [
      { name: "Colour", optionValues: [{ name: "Navy" }] },
      { name: "Size", optionValues: [{ name: "M" }] },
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
    locale: "en",
    strings: {},
  };
  return `
    <span data-saved-items-count>${options.items.length}</span>
    <div data-saved-items-state>${JSON.stringify(state)}</div>
    <section
      data-saved-items-page
      data-country="GB"
      data-language="EN"
      data-locale="en"
      data-storefront-path="/api/2026-07/graphql.json"
      data-unavailable-items="${options.unavailable || "show"}"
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
        <span data-label-remove-failed>Could not remove saved items. Please try again.</span>
        <span data-label-undo-announce>Removed. Undo</span>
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
  window.eval(readAsset("saved-items-ui-core.js"));
  window.eval(readAsset("saved-items-stage.js"));
  window.eval(readAsset("saved-items-page-ui.js"));
  window.eval(readAsset("saved-items-page-undo.js"));
  window.eval(readAsset("saved-items-page-manage.js"));
}

function click(window: Window, selector: string) {
  (
    window.document.querySelector(selector) as unknown as { click: () => void }
  ).click();
}

describe("brief 20 list management", () => {
  const fetches: FetchCall[] = [];

  afterEach(() => {
    fetches.length = 0;
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    vi.restoreAllMocks();
    vi.useRealTimers();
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
      const status =
        payload && typeof payload === "object" && "status" in (payload as object)
          ? Number((payload as { status: number }).status)
          : 200;
      const body =
        payload && typeof payload === "object" && "body" in (payload as object)
          ? (payload as { body: unknown }).body
          : payload;
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof window.fetch;
  }

  const three = [
    { p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: { amount: "20.00", currency: "GBP" }, w: "pdp" },
    { p: "22", v: "221", t: "2026-12-22T11:00:00.000Z", pr: null, w: "pdp" },
    { p: "33", v: "331", t: "2026-12-22T10:00:00.000Z", pr: { amount: "15.00", currency: "GBP" }, w: "plp" },
  ];

  it("AC-1/2/3/15 selects three items, confirms, stages, and undoes without a write", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: three }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(three));
    mockFetch(window, (call) => {
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } })
        .variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            productFixture({
              id: id.split("/").pop() || "",
              title: `Item ${id.split("/").pop()}`,
            }),
          ),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    for (const id of ["11", "22", "33"]) {
      const box = window.document.querySelector(
        `[data-saved-items-select][data-product-id="${id}"]`,
      ) as unknown as { checked: boolean; click: () => void };
      box.click();
    }
    expect(
      window.document.querySelector("[data-saved-items-selection-count]")
        ?.textContent,
    ).toBe("3");
    expect(
      window.document
        .querySelector('[data-saved-items-select][data-product-id="11"]')
        ?.getAttribute("aria-label"),
    ).toContain("Item 11");
    click(window, "[data-saved-items-remove-selected]");
    await vi.waitFor(() =>
      expect(
        (
          window.document.querySelector(
            "[data-saved-items-dialog]",
          ) as unknown as { hidden: boolean }
        ).hidden,
      ).toBe(false),
    );
    expect(window.document.activeElement?.getAttribute("data-saved-items-dialog-keep")).toBe(
      "",
    );
    expect(
      window.document.querySelector("[data-saved-items-dialog-copy]")?.textContent,
    ).toContain("3");
    expect(
      window.document.querySelector("[data-saved-items-dialog-copy]")?.textContent,
    ).toContain("You can undo this straight after");
    expect(
      window.document.querySelector("[data-saved-items-dialog-remove]")
        ?.textContent,
    ).toBe("Remove 3 items");
    expect(
      window.document.querySelector("[data-saved-items-dialog-keep]")?.textContent,
    ).toBe("Keep them");
    click(window, "[data-saved-items-dialog-keep]");
    expect(window.document.querySelectorAll("[data-saved-items-entry]")).toHaveLength(
      3,
    );
    expect(
      (
        window.document.querySelector(
          '[data-saved-items-select][data-product-id="11"]',
        ) as unknown as { checked: boolean }
      ).checked,
    ).toBe(true);

    click(window, "[data-saved-items-remove-selected]");
    click(window, "[data-saved-items-dialog-remove]");
    await vi.waitFor(() =>
      expect(window.document.querySelectorAll("[data-saved-items-entry]")).toHaveLength(
        0,
      ),
    );
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"p":"11"',
    );
    expect(window.document.querySelector("[data-saved-items-count]")?.textContent).toBe(
      "0",
    );
    expect(window.document.activeElement?.getAttribute("data-saved-items-undo")).toBe(
      "",
    );
    click(window, "[data-saved-items-undo]");
    expect(window.document.querySelectorAll("[data-saved-items-entry]")).toHaveLength(
      3,
    );
    expect(window.document.querySelector("[data-saved-items-count]")?.textContent).toBe(
      "3",
    );
    expect(fetches.every((call) => !call.url.includes("/remove"))).toBe(true);
  });

  it("AC-1 commits a confirmed bulk removal in one guest write", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: three }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(three));
    mockFetch(window, (call) => {
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } })
        .variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            productFixture({
              id: id.split("/").pop() || "",
              title: `Item ${id.split("/").pop()}`,
            }),
          ),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 33"),
    );
    for (const id of ["11", "22", "33"]) {
      (
        window.document.querySelector(
          `[data-saved-items-select][data-product-id="${id}"]`,
        ) as unknown as { click: () => void }
      ).click();
    }
    click(window, "[data-saved-items-remove-selected]");
    click(window, "[data-saved-items-dialog-remove]");
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo;
    await undo.commit(false);
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBe("[]");
  });

  it("AC-5 pauses the undo countdown while the undo control is focused", async () => {
    const window = loadPage(
      pageHtml({
        signedIn: false,
        items: [three[0]!],
      }),
    );
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([three[0]]),
    );
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    vi.useFakeTimers();
    click(window, "[data-saved-items-page-remove]");
    const undo = window.document.querySelector(
      "[data-saved-items-undo]",
    ) as unknown as { focus: () => void };
    undo.focus();
    await vi.advanceTimersByTimeAsync(8000);
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"p":"11"',
    );
    expect(
      (
        window.document.querySelector(
          "[data-saved-items-undo-bar]",
        ) as unknown as { hidden: boolean }
      ).hidden,
    ).toBe(false);
  });

  it("AC-7/14 removes only labelled unavailable items and leaves sold-out and could-not-load", async () => {
    const items = [
      { p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null },
      { p: "22", v: "221", t: "2026-12-22T11:00:00.000Z", pr: null },
      { p: "33", v: "331", t: "2026-12-22T10:00:00.000Z", pr: null },
      { p: "44", v: "999", t: "2026-12-22T09:00:00.000Z", pr: null },
    ];
    const window = loadPage(pageHtml({ signedIn: false, items }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(items));
    mockFetch(window, (call) => {
      if (call.body.includes("SavedVariant")) return { data: { node: null } };
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } })
        .variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) => {
            const numeric = id.split("/").pop() || "";
            if (numeric === "11") return null;
            if (numeric === "22") {
              return productFixture({ id: "22", title: "Boots", available: false });
            }
            if (numeric === "33") {
              return { id: `gid://shopify/Product/33`, title: "Broken" };
            }
            return productFixture({ id: "44", title: "Coat" });
          }),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(
        window.document.querySelector("[data-saved-items-remove-unavailable]"),
      ).toBeTruthy(),
    );
    await vi.waitFor(() =>
      expect(
        (
          window.document.querySelector(
            "[data-saved-items-remove-unavailable]",
          ) as unknown as { hidden: boolean }
        ).hidden,
      ).toBe(false),
    );
    expect(
      window.document.querySelector("[data-saved-items-unavailable-count]")
        ?.textContent,
    ).toBe("2");
    click(window, "[data-saved-items-remove-unavailable]");
    expect(
      window.document.querySelector("[data-saved-items-dialog-copy]")?.textContent,
    ).toContain("2 unavailable");
    click(window, "[data-saved-items-dialog-remove]");
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-product-id='11']")).toBeNull(),
    );
    expect(window.document.querySelector("[data-product-id='44']")).toBeNull();
    expect(window.document.querySelector("[data-product-id='22']")).toBeTruthy();
    expect(window.document.querySelector("[data-product-id='33']")).toBeTruthy();
  });

  it("AC-7 does not offer remove-all-unavailable when unavailable items are hidden", async () => {
    const items = [{ p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null }];
    const window = loadPage(
      pageHtml({ signedIn: false, items, unavailable: "hide" }),
    );
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(items));
    mockFetch(window, () => ({ data: { nodes: [null] } }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-entry]")).toBeNull(),
    );
    expect(
      (
        window.document.querySelector(
          "[data-saved-items-remove-unavailable]",
        ) as unknown as { hidden: boolean }
      ).hidden,
    ).toBe(true);
  });

  it("AC-9 clears selection when the visible list changes", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: three }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(three));
    mockFetch(window, (call) => {
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } })
        .variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            productFixture({
              id: id.split("/").pop() || "",
              title: `Item ${id.split("/").pop()}`,
            }),
          ),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    (
      window.document.querySelector(
        '[data-saved-items-select][data-product-id="11"]',
      ) as unknown as { click: () => void }
    ).click();
    click(window, '[data-saved-items-page-remove][data-product-id="22"]');
    await vi.waitFor(() =>
      expect(
        window.document.querySelector("[data-saved-items-selection-count]")
          ?.textContent,
      ).toBe("0"),
    );
  });

  it("AC-11 guest commit keeps a re-saved entry", async () => {
    const window = loadPage(
      pageHtml({ signedIn: false, items: [three[0]!] }),
    );
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([three[0]]),
    );
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    click(window, "[data-saved-items-page-remove]");
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "11",
          v: "111",
          t: "2026-12-23T10:00:00.000Z",
          pr: three[0]!.pr,
        },
      ]),
    );
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo;
    await undo.commit(false);
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      "2026-12-23T10:00:00.000Z",
    );
  });

  it("AC-12 restores items and announces when a signed-in commit fails", async () => {
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [three[0]!],
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/remove-many")) {
        return { status: 503, body: { error: "unavailable" } };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    click(window, "[data-saved-items-page-remove]");
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo;
    await undo.commit(false);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    expect(window.document.body.textContent).toContain(
      "Could not remove saved items",
    );
  });

  it("AC-13 opening the dialog commits a staged removal first", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: three }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(three));
    mockFetch(window, (call) => {
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } })
        .variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            productFixture({
              id: id.split("/").pop() || "",
              title: `Item ${id.split("/").pop()}`,
            }),
          ),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    click(window, '[data-saved-items-page-remove][data-product-id="11"]');
    (
      window.document.querySelector(
        '[data-saved-items-select][data-product-id="22"]',
      ) as unknown as { click: () => void }
    ).click();
    (
      window.document.querySelector(
        '[data-saved-items-select][data-product-id="33"]',
      ) as unknown as { click: () => void }
    ).click();
    click(window, "[data-saved-items-remove-selected]");
    await vi.waitFor(() =>
      expect(window.localStorage.getItem("saved_items_640264ab53e5")).not.toContain(
        '"p":"11"',
      ),
    );
    expect(
      (
        window.document.querySelector(
          "[data-saved-items-undo-bar]",
        ) as unknown as { hidden: boolean }
      ).hidden,
    ).toBe(true);
  });

  it("AC-6 commits before an in-site link navigates", async () => {
    const window = loadPage(
      pageHtml({ signedIn: false, items: [three[0]!] }),
    );
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([three[0]]),
    );
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    click(window, "[data-saved-items-page-remove]");
    const link = window.document.createElement("a");
    link.href = "https://shop.example/products/coat";
    link.textContent = "Coat";
    window.document.body.appendChild(link);
    link.click();
    await vi.waitFor(() =>
      expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBe("[]"),
    );
  });

  it("AC-4 a second-tab save survives commit and a save after remove uses the freed slot", async () => {
    const window = loadPage(
      pageHtml({ signedIn: false, items: [three[0]!] }),
    );
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([three[0]]),
    );
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    click(window, "[data-saved-items-page-remove]");
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        three[0],
        { p: "44", v: "441", t: "2026-12-23T10:00:00.000Z", pr: null },
      ]),
    );
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo;
    await undo.commit(false);
    const kept = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string }>;
    expect(kept.map((item) => item.p)).toEqual(["44"]);

    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        { p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null },
        { p: "22", v: "221", t: "2026-12-22T11:00:00.000Z", pr: null },
      ]),
    );
    const stage = (
      window as unknown as {
        SavedItemsStage: {
          stage: (input: Record<string, unknown>) => void;
        };
        SavedItems: {
          addGuestItem: (
            marketKey: string,
            item: Record<string, unknown>,
            limit: number,
            storage: Storage,
          ) => { removed: { p: string } | null; list: Array<{ p: string }> };
        };
      }
    );
    stage.SavedItemsStage.stage({
      marketKey: "640264ab53e5",
      signedIn: false,
      entries: [{ p: "11", v: "111", t: "2026-12-22T12:00:00.000Z" }],
    });
    const saved = stage.SavedItems.addGuestItem(
      "640264ab53e5",
      { p: "55", v: "551", t: "2026-12-23T12:00:00.000Z", pr: null },
      2,
      window.localStorage,
    );
    expect(saved.removed).toBeNull();
    expect(saved.list.map((item) => item.p).sort()).toEqual(["22", "55"]);
  });

  it("AC-8 publishes one analytics remove per committed item and none on undo", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: three }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(three));
    const published: Array<{ name: string; data: Record<string, unknown> }> = [];
    (
      window as unknown as {
        Shopify: { analytics: { publish: (name: string, data: Record<string, unknown>) => void } };
      }
    ).Shopify = {
      analytics: {
        publish: (name, data) => published.push({ name, data }),
      },
    };
    mockFetch(window, (call) => {
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } })
        .variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            productFixture({
              id: id.split("/").pop() || "",
              title: `Item ${id.split("/").pop()}`,
            }),
          ),
        },
      };
    });
    window.eval(readAsset("saved-items-analytics.js"));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    click(window, "[data-saved-items-page-remove]");
    expect(published.filter((event) => event.name === "saved_items:remove")).toHaveLength(
      0,
    );
    click(window, "[data-saved-items-undo]");
    expect(published.filter((event) => event.name === "saved_items:remove")).toHaveLength(
      0,
    );
    click(window, '[data-saved-items-page-remove][data-product-id="22"]');
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo;
    await undo.commit(false);
    const removes = published.filter((event) => event.name === "saved_items:remove");
    expect(removes).toHaveLength(1);
    expect(removes[0]?.data.product_id).toBe("22");
    expect(removes[0]?.data.price_amount).toBeNull();
  });

  it("AC-11 guest commit keeps an entry whose size changed", async () => {
    const window = loadPage(
      pageHtml({ signedIn: false, items: [three[0]!] }),
    );
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([three[0]]),
    );
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    click(window, "[data-saved-items-page-remove]");
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "11",
          v: "112",
          t: three[0]!.t,
          pr: three[0]!.pr,
        },
      ]),
    );
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo;
    await undo.commit(false);
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"v":"112"',
    );
  });

  it("AC-12 pagehide failure leaves items in place with no message", async () => {
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [three[0]!],
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/remove-many")) {
        return { status: 503, body: { error: "unavailable" } };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    click(window, "[data-saved-items-page-remove]");
    window.dispatchEvent(new window.Event("pagehide"));
    await vi.waitFor(() =>
      expect(fetches.some((call) => call.url.includes("/remove-many"))).toBe(true),
    );
    expect(
      (
        window.document.querySelector(
          "[data-saved-items-page-status]",
        ) as unknown as { hidden: boolean; textContent: string }
      ).textContent,
    ).not.toContain("Could not remove");
    expect(
      (
        window as unknown as { SavedItemsStage: { current: () => unknown } }
      ).SavedItemsStage.current(),
    ).toBeTruthy();
  });
});
