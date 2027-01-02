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
      <dialog data-saved-items-dialog hidden aria-labelledby="saved-items-dialog-title" aria-describedby="saved-items-dialog-copy">
        <h2 id="saved-items-dialog-title" data-saved-items-dialog-title>Remove saved items</h2>
        <p id="saved-items-dialog-copy" data-saved-items-dialog-copy></p>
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
        <span data-label-undone>Removal undone</span>
        <span data-label-select>Select {product}</span>
        <span data-label-selected-count>{count} selected</span>
        <span data-label-dialog-title>Remove saved items</span>
        <span data-label-dialog-selected>Remove {count} selected items? You can undo this straight after.</span>
        <span data-label-dialog-unavailable>Remove {count} unavailable items? You can undo this straight after.</span>
        <span data-label-dialog-remove>Remove {count} items</span>
        <span data-label-keep>Keep them</span>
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
      expect(
        (
          window as unknown as { SavedItemsStage: { current: () => unknown } }
        ).SavedItemsStage.current(),
      ).toBeNull(),
    );
    expect(
      (
        window.document.querySelector(
          "[data-saved-items-page-status]",
        ) as unknown as { hidden: boolean; textContent: string }
      ).textContent,
    ).not.toContain("Could not remove");
    expect(window.document.body.textContent).toContain("Coat");
  });

  it("H6 guest header count follows the stored list", async () => {
    const html = pageHtml({ signedIn: false, items: three }).replace(
      '<span data-saved-items-count>3</span>',
      '<span data-saved-items-count>0</span>',
    ).replace('"count":3', '"count":0');
    const window = loadPage(html);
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
    expect(
      window.document.querySelector("[data-saved-items-count]")?.textContent,
    ).toBe("2");
    click(window, "[data-saved-items-undo]");
    expect(
      window.document.querySelector("[data-saved-items-count]")?.textContent,
    ).toBe("3");
  });

  it("AC-11 removes an entry after the save response supplies the server stamp", async () => {
    const invented = {
      p: "11",
      v: "111",
      t: "2026-12-23T15:00:00.000Z",
      pr: null,
      w: "pdp",
    };
    const window = loadPage(
      pageHtml({ signedIn: true, items: [invented] }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as {
          entries: Array<{ savedAt: string }>;
        };
        expect(body.entries[0]?.savedAt).toBe("2026-12-22T12:00:00.000Z");
        return {
          items: [],
          count: 0,
          removed: [
            {
              p: "11",
              v: "111",
              t: "2026-12-22T12:00:00.000Z",
              pr: null,
              w: "pdp",
            },
          ],
        };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    (
      window as unknown as {
        SavedItemsPage: {
          applyConfirmedList: (items: Array<Record<string, unknown>>) => void;
        };
      }
    ).SavedItemsPage.applyConfirmedList([
      {
        p: "11",
        v: "111",
        t: "2026-12-22T12:00:00.000Z",
        pr: null,
        w: "pdp",
      },
    ]);
    click(window, "[data-saved-items-page-remove]");
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo;
    await undo.commit(false);
    expect(fetches.some((call) => call.url.includes("/remove-many"))).toBe(true);
    expect(window.document.body.textContent).not.toContain("Coat");
  });

  it("AC-9 clears selection when a catalogue batch arrives", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: three }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(three));
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockFetch(window, async (call) => {
      await held;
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
      expect(window.document.querySelector("[data-saved-items-select]")).toBeTruthy(),
    );
    (
      window.document.querySelector(
        '[data-saved-items-select][data-product-id="11"]',
      ) as unknown as { click: () => void }
    ).click();
    expect(
      window.document.querySelector("[data-saved-items-selection-count]")
        ?.textContent,
    ).toBe("1");
    release?.();
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    expect(
      window.document.querySelector("[data-saved-items-selection-count]")
        ?.textContent,
    ).toBe("0");
  });

  it("H2 a failed commit stops the save that triggered it", async () => {
    const window = loadPage(
      pageHtml({ signedIn: true, items: [three[0]!] }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/remove-many")) {
        return { status: 503, body: { error: "unavailable" } };
      }
      if (call.url.includes("/save")) {
        return { items: [], count: 0, removed: null };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    click(window, "[data-saved-items-page-remove]");
    await expect(
      window.fetch("/apps/saved-items/save", {
        method: "POST",
        body: JSON.stringify({ productId: "22" }),
      }),
    ).rejects.toThrow("commit_failed");
    expect(fetches.some((call) => /\/save(?:\?|$)/.test(call.url))).toBe(false);
    expect(window.document.body.textContent).toContain("Coat");
    expect(window.document.body.textContent).toContain(
      "Could not remove saved items",
    );
  });

  it("M1 keeps the undo countdown paused while focus or hover remains", async () => {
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
    vi.useFakeTimers();
    click(window, "[data-saved-items-page-remove]");
    const undo = window.document.querySelector(
      "[data-saved-items-undo]",
    ) as unknown as {
      dispatchEvent: (event: unknown) => void;
    };
    const pause = (
      window as unknown as { SavedItemsPageUndo: { paused: () => boolean } }
    ).SavedItemsPageUndo;
    undo.dispatchEvent(new window.Event("mouseenter"));
    undo.dispatchEvent(new window.Event("blur"));
    expect(pause.paused()).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(
      (
        window as unknown as { SavedItemsStage: { current: () => unknown } }
      ).SavedItemsStage.current(),
    ).toBeTruthy();
    undo.dispatchEvent(new window.Event("mouseleave"));
    expect(pause.paused()).toBe(false);
  });

  it("M7 queues a later removal behind an in-flight commit", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: three }));
    let release: ((value: unknown) => void) | undefined;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const commits: string[][] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as {
          entries: Array<{ productId: string }>;
        };
        commits.push(body.entries.map((entry) => entry.productId));
        if (commits.length === 1) await held;
        return {
          items: [],
          count: 0,
          removed: body.entries.map((entry) => ({
            p: entry.productId,
            v: null,
            t: "2026-12-22T12:00:00.000Z",
            pr: null,
            w: "pdp",
          })),
        };
      }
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
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: {
          commit: (silent: boolean) => Promise<unknown>;
          applyStage: (entries: Array<Record<string, unknown>>) => Promise<unknown>;
        };
      }
    ).SavedItemsPageUndo;
    const first = undo.commit(false);
    await vi.waitFor(() => expect(commits).toHaveLength(1));
    const second = undo.applyStage([three[1]!]);
    const third = undo.applyStage([three[2]!]);
    release?.(null);
    await first;
    await second;
    await undo.commit(false);
    await third;
    await undo.commit(false);
    expect(commits[0]).toEqual(["11"]);
    expect(commits.flat()).toEqual(["11", "22", "33"]);
  });

  it("Ruling 2 publishes a null surface when the entry has no w", async () => {
    const bare = { p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null };
    const window = loadPage(pageHtml({ signedIn: false, items: [bare] }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify([bare]));
    const published: Array<{ name: string; data: Record<string, unknown> }> = [];
    (
      window as unknown as {
        Shopify: { analytics: { publish: (name: string, data: Record<string, unknown>) => void } };
      }
    ).Shopify = {
      analytics: { publish: (name, data) => published.push({ name, data }) },
    };
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    window.eval(readAsset("saved-items-analytics.js"));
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
    const removal = published.find((event) => event.name === "saved_items:remove");
    expect(removal?.data.surface).toBeNull();
  });

  it("F1 does not write a size change after a failed commit", async () => {
    const window = loadPage(
      pageHtml({
        signedIn: true,
        items: [
          { p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null },
          { p: "22", v: "221", t: "2026-12-22T11:00:00.000Z", pr: null },
        ],
      }),
    );
    mockFetch(window, (call) => {
      if (call.url.includes("/remove-many")) {
        return { status: 503, body: { error: "unavailable" } };
      }
      if (call.url.includes("/size")) {
        return { items: [{ p: "22", v: "222", t: "2026-12-22T11:00:00.000Z" }], count: 2 };
      }
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } }).variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            productFixture({ id: id.split("/").pop() || "", title: `Item ${id.split("/").pop()}` }),
          ),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector('[data-saved-items-size][data-product-id="22"]')).toBeTruthy(),
    );
    click(window, '[data-saved-items-page-remove][data-product-id="11"]');
    const select = window.document.querySelector('[data-saved-items-size][data-product-id="22"]') as unknown as {
      value: string;
      dispatchEvent: (event: unknown) => void;
    };
    select.value = "222";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Could not remove"),
    );
    expect(fetches.some((call) => call.url.includes("/size"))).toBe(false);
  });

  it("F2 keeps a committed removal gone after a state refresh", async () => {
    const html = pageHtml({
      signedIn: true,
      items: [{ p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null, w: "pdp" }],
    }).replace('"signedIn":true', '"signedIn":true,"customerId":"101"');
    const window = loadPage(html);
    window.eval(readAsset("saved-items-confirm.js"));
    mockFetch(window, (call) => {
      if (call.url.includes("/remove-many")) {
        return {
          items: [],
          count: 0,
          removed: [{ p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null, w: "pdp" }],
        };
      }
      return { data: { nodes: [productFixture({ id: "11", title: "Coat" })] } };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    const core = (
      window as unknown as {
        SavedItemsUICore: {
          readState: () => Record<string, unknown>;
          noteAddition: (state: unknown, item: unknown, previous: unknown[]) => void;
          refreshState: () => { items: Array<{ p: string }> };
        };
      }
    ).SavedItemsUICore;
    const live = core.readState();
    core.noteAddition(live, { p: "11", v: "111", t: "2026-12-22T12:00:00.000Z" }, []);
    click(window, "[data-saved-items-page-remove]");
    await (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo.commit(false);
    const refreshed = core.refreshState();
    expect(refreshed.items.map((item) => item.p)).not.toContain("11");
  });

  it("F5 keeps the selection frozen while the dialog is open", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: three }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(three));
    mockFetch(window, (call) => {
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } }).variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            productFixture({ id: id.split("/").pop() || "", title: `Item ${id.split("/").pop()}` }),
          ),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    for (const id of ["11", "22"]) {
      (
        window.document.querySelector(
          `[data-saved-items-select][data-product-id="${id}"]`,
        ) as unknown as { click: () => void }
      ).click();
    }
    click(window, "[data-saved-items-remove-selected]");
    await vi.waitFor(() =>
      expect(
        (window.document.querySelector("[data-saved-items-dialog]") as unknown as { hidden: boolean }).hidden,
      ).toBe(false),
    );
    window.document.querySelector('[data-saved-items-entry][data-product-id="22"]')?.remove();
    (
      window as unknown as { SavedItemsPageManage: { paintChrome: () => void } }
    ).SavedItemsPageManage.paintChrome();
    expect(
      window.document.querySelector("[data-saved-items-selection-count]")?.textContent,
    ).toBe("2");
    click(window, "[data-saved-items-dialog-keep]");
    expect(
      window.document.querySelector("[data-saved-items-selection-count]")?.textContent,
    ).toBe("1");
  });

  it("N3 a throwing analytics publisher does not undo a successful commit", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: [three[0]!] }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify([three[0]]));
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    (
      window as unknown as { SavedItemsAnalytics: { item: () => void } }
    ).SavedItemsAnalytics = {
      item: () => {
        throw new Error("analytics");
      },
    };
    click(window, "[data-saved-items-page-remove]");
    const result = await (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<{ ok: boolean }> };
      }
    ).SavedItemsPageUndo.commit(false);
    expect(result.ok).toBe(true);
    expect(
      (window as unknown as { SavedItemsStage: { current: () => unknown } }).SavedItemsStage.current(),
    ).toBeNull();
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBe("[]");
  });

  it("F3 drawer save records the server stamp from the save response", async () => {
    const window = new Window({ url: "https://shop.example/cart" });
    window.document.body.innerHTML = `
      <div data-saved-items-state>${JSON.stringify({
        marketKey: "640264ab53e5",
        signedIn: true,
        customerId: "101",
        items: [],
        count: 0,
        limit: 250,
        savingAvailable: true,
        proxyPath: "/apps/saved-items",
        locale: "en",
        strings: { savedAnnounce: "Item saved", failed: "Failed" },
      })}</div>
      <cart-drawer><div id="CartDrawer"><table><tbody>
        <tr class="cart-item" id="CartDrawer-Item-1">
          <td class="cart-item__details"><a class="cart-item__name" href="/products/x?variant=111">Coat</a></td>
          <td class="cart-item__quantity"><input class="quantity__input" data-quantity-variant-id="111" data-index="1" value="1" /></td>
        </tr>
      </tbody></table></div></cart-drawer>
    `;
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document = window.document;
    window.fetch = (async (input: unknown) => {
      if (String(input).includes("cart.js")) {
        return new Response(JSON.stringify({ items: [{ product_id: 11, variant_id: 111, quantity: 1 }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          items: [{ p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null, w: "bag drawer" }],
          count: 1,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof window.fetch;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-confirm.js"));
    window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-drawer.js"));
    await vi.waitFor(() =>
      expect(window.document.querySelector("[data-saved-items-drawer-toggle]")).toBeTruthy(),
    );
    (window.document.querySelector("[data-saved-items-drawer-toggle]") as unknown as { click: () => void }).click();
    await vi.waitFor(() => {
      const raw = window.sessionStorage.getItem("saved_items_confirmed_101_640264ab53e5");
      expect(raw || "").toContain("2026-12-22T12:00:00.000Z");
    });
  });

  it("F6 signed-in remove analytics use a null surface when w is absent", async () => {
    const window = new Window({ url: "https://shop.example/pages/saved" });
    window.document.body.innerHTML = `<script type="application/json" data-saved-items-state>${JSON.stringify({
      marketKey: "640264ab53e5",
      signedIn: true,
      items: [{ p: "11", v: "111", t: "2026-12-22T12:00:00.000Z", pr: null }],
      proxyPath: "/apps/saved-items",
      locale: "en",
    })}</script>`;
    const published: Array<{ name: string; data: Record<string, unknown> }> = [];
    (window as unknown as { Shopify: { analytics: { publish: (name: string, data: Record<string, unknown>) => void } } }).Shopify = {
      analytics: { publish: (name, data) => published.push({ name, data }) },
    };
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document = window.document;
    window.fetch = (async () => new Response(JSON.stringify({ items: [], count: 0 }), { status: 200 })) as unknown as typeof window.fetch;
    window.eval(readAsset("saved-items-analytics.js"));
    await window.fetch("/apps/saved-items/remove", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ marketKey: "640264ab53e5", productId: "11", surface: "saved-page" }),
    });
    const removal = published.find((event) => event.name === "saved_items:remove");
    expect(removal?.data.surface).toBeNull();
  });

  it("F4 times out a commit whose response body never settles", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: [three[0]!] }));
    window.document
      .querySelector("[data-saved-items-page]")
      ?.setAttribute("data-timeout", "40");
    mockFetch(window, () => ({
      data: { nodes: [productFixture({ id: "11", title: "Coat" })] },
    }));
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Coat"),
    );
    const catalogFetch = window.fetch.bind(window);
    window.fetch = (async (input: unknown, init?: unknown) => {
      if (String(input).includes("/remove-many")) {
        return {
          ok: true,
          status: 200,
          json: () => new Promise(() => undefined),
        } as unknown as Response;
      }
      return catalogFetch(input as string, init as never);
    }) as unknown as typeof window.fetch;
    click(window, "[data-saved-items-page-remove]");
    const result = await (
      window as unknown as {
        SavedItemsPageUndo: { commit: (silent: boolean) => Promise<{ ok: boolean }> };
      }
    ).SavedItemsPageUndo.commit(false);
    expect(result.ok).toBe(false);
    expect(window.document.body.textContent).toContain("Could not remove");
    expect(window.document.body.textContent).toContain("Coat");
  });

  it("N1 drains a queued removal before an in-site link navigates", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: three }));
    let release: ((value: unknown) => void) | undefined;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const commits: string[][] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as {
          entries: Array<{ productId: string }>;
        };
        commits.push(body.entries.map((entry) => entry.productId));
        if (commits.length === 1) await held;
        return {
          items: [],
          count: 0,
          removed: body.entries.map((entry) => ({
            p: entry.productId,
            v: null,
            t: "2026-12-22T12:00:00.000Z",
            pr: null,
            w: "pdp",
          })),
        };
      }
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
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: {
          commit: (silent: boolean) => Promise<unknown>;
          applyStage: (entries: Array<Record<string, unknown>>) => Promise<unknown>;
        };
      }
    ).SavedItemsPageUndo;
    const first = undo.commit(false);
    await vi.waitFor(() => expect(commits).toHaveLength(1));
    const second = undo.applyStage([three[1]!]);
    const link = window.document.createElement("a");
    link.href = "https://shop.example/products/coat";
    link.textContent = "Coat";
    window.document.body.appendChild(link);
    link.click();
    expect(commits).toEqual([["11"]]);
    release?.(null);
    await first;
    await second;
    await vi.waitFor(() => expect(commits.flat()).toEqual(["11", "22"]));
  });

  it("N2 stamps a queued removal with the tap time", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: three }));
    let release: ((value: unknown) => void) | undefined;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const stamps: string[] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as {
          occurredAt: string;
          entries: Array<{ productId: string }>;
        };
        stamps.push(body.occurredAt);
        if (stamps.length === 1) await held;
        return {
          items: [],
          count: 0,
          removed: body.entries.map((entry) => ({
            p: entry.productId,
            v: null,
            t: "2026-12-22T12:00:00.000Z",
            pr: null,
            w: "pdp",
          })),
        };
      }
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
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: {
          commit: (silent: boolean) => Promise<unknown>;
          applyStage: (entries: Array<Record<string, unknown>>) => Promise<unknown>;
        };
      }
    ).SavedItemsPageUndo;
    const first = undo.commit(false);
    await vi.waitFor(() => expect(stamps).toHaveLength(1));
    const tapped = Date.now();
    const second = undo.applyStage([three[1]!]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const released = Date.now();
    release?.(null);
    await first;
    await second;
    await undo.commit(false);
    await vi.waitFor(() => expect(stamps).toHaveLength(2));
    const queuedAt = Date.parse(stamps[1]!);
    expect(queuedAt).toBeGreaterThanOrEqual(tapped - 5);
    expect(queuedAt).toBeLessThan(released);
  });

  it("F6 pixel accepts a null surface on remove events only", () => {
    const logs: string[] = [];
    const handlers: Record<string, (event: { customData: Record<string, unknown> }) => void> =
      {};
    const pixelWindow = {
      analytics: {
        subscribe: (
          name: string,
          handler: (event: { customData: Record<string, unknown> }) => void,
        ) => {
          handlers[name] = handler;
        },
      },
      console: { log: (...args: unknown[]) => logs.push(args.join(" ")) },
    };
    const source = readFileSync(join(root, "docs/saved-items-pixel.js"), "utf8");
    new Function("analytics", "console", source)(
      pixelWindow.analytics,
      pixelWindow.console,
    );
    const payload = {
      event_id: "evt",
      schema_version: 1,
      product_id: "11",
      variant_id: "111",
      market_key: "640264ab53e5",
      size_selected: true,
      price_amount: null,
      price_currency: null,
      language: "en",
      surface: null,
    };
    handlers["saved_items:remove"]?.({ customData: payload });
    handlers["saved_items:save"]?.({ customData: payload });
    expect(logs.some((line) => line.includes("saved_items_pixel saved_items:remove"))).toBe(
      true,
    );
    expect(logs.some((line) => line.includes("saved_items_pixel_invalid saved_items:save"))).toBe(
      true,
    );
  });

  function signedNodes(call: FetchCall) {
    const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } }).variables?.ids;
    return {
      data: {
        nodes: (ids || []).map((id) =>
          productFixture({ id: id.split("/").pop() || "", title: `Item ${id.split("/").pop()}` }),
        ),
      },
    };
  }

  async function queueBehindHeldCommit(window: Window, commits: string[][], held: Promise<unknown>) {
    click(window, '[data-saved-items-page-remove][data-product-id="11"]');
    const undo = (
      window as unknown as {
        SavedItemsPageUndo: {
          commit: (silent: boolean) => Promise<unknown>;
          applyStage: (entries: Array<Record<string, unknown>>) => Promise<unknown>;
        };
      }
    ).SavedItemsPageUndo;
    const first = undo.commit(false);
    await vi.waitFor(() => expect(commits).toHaveLength(1));
    const second = undo.applyStage([three[1]!]);
    return { undo, first, second, held };
  }

  it("R1 a queued removal that fails stops the size write", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: three }));
    let release: ((value: unknown) => void) | undefined;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const commits: string[][] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as { entries: Array<{ productId: string }> };
        commits.push(body.entries.map((entry) => entry.productId));
        if (commits.length === 1) await held;
        return { status: 503, body: { error: "unavailable" } };
      }
      if (call.url.includes("/size")) return { items: [], count: 3 };
      return signedNodes(call);
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector('[data-saved-items-size][data-product-id="33"]')).toBeTruthy(),
    );
    const queued = await queueBehindHeldCommit(window, commits, held);
    const select = window.document.querySelector('[data-saved-items-size][data-product-id="33"]') as unknown as {
      value: string;
      dispatchEvent: (event: unknown) => void;
    };
    select.value = "332";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    release?.(null);
    await queued.first;
    await queued.second;
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Could not remove"),
    );
    expect(fetches.some((call) => call.url.includes("/size"))).toBe(false);
  });

  it("R1 a queued removal that fails stops the save", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: three }));
    let release: ((value: unknown) => void) | undefined;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const commits: string[][] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as { entries: Array<{ productId: string }> };
        commits.push(body.entries.map((entry) => entry.productId));
        if (commits.length === 1) await held;
        return { status: 503, body: { error: "unavailable" } };
      }
      if (call.url.includes("/save")) return { items: [], count: 0 };
      return signedNodes(call);
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    const queued = await queueBehindHeldCommit(window, commits, held);
    const save = window.fetch("/apps/saved-items/save", {
      method: "POST",
      body: JSON.stringify({ productId: "44" }),
    });
    release?.(null);
    await queued.first;
    await queued.second;
    await expect(save).rejects.toThrow("commit_failed");
    expect(fetches.some((call) => /\/save(?:\?|$)/.test(call.url))).toBe(false);
  });

  it("R1 a queued removal that fails stops in-site navigation", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: three }));
    let release: ((value: unknown) => void) | undefined;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const commits: string[][] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as { entries: Array<{ productId: string }> };
        commits.push(body.entries.map((entry) => entry.productId));
        if (commits.length === 1) await held;
        return { status: 503, body: { error: "unavailable" } };
      }
      return signedNodes(call);
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    const queued = await queueBehindHeldCommit(window, commits, held);
    const link = window.document.createElement("a");
    link.href = "https://shop.example/products/coat";
    link.textContent = "Coat";
    window.document.body.appendChild(link);
    link.click();
    release?.(null);
    await queued.first;
    await queued.second;
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Could not remove"),
    );
    expect(window.location.href).toContain("/pages/saved");
  });

  it("R2 keeps the selection captured before a drain stages a queued removal", async () => {
    const four = [
      ...three,
      { p: "44", v: "441", t: "2026-12-22T09:00:00.000Z", pr: null, w: "pdp" },
    ];
    const window = loadPage(pageHtml({ signedIn: true, items: four }));
    let release: ((value: unknown) => void) | undefined;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const commits: string[][] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as { entries: Array<{ productId: string }> };
        commits.push(body.entries.map((entry) => entry.productId));
        if (commits.length === 1) await held;
        return {
          items: four.filter((item) => !commits.flat().includes(String(item.p))),
          count: 2,
          removed: body.entries.map((entry) => ({
            p: entry.productId,
            v: null,
            t: "2026-12-22T12:00:00.000Z",
            pr: null,
            w: "pdp",
          })),
        };
      }
      return signedNodes(call);
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 44"),
    );
    const queued = await queueBehindHeldCommit(window, commits, held);
    for (const id of ["33", "44"]) {
      (
        window.document.querySelector(
          `[data-saved-items-select][data-product-id="${id}"]`,
        ) as unknown as { click: () => void }
      ).click();
    }
    click(window, "[data-saved-items-remove-selected]");
    release?.(null);
    await queued.first;
    await queued.second;
    await vi.waitFor(() =>
      expect(
        (window.document.querySelector("[data-saved-items-dialog]") as unknown as { hidden: boolean }).hidden,
      ).toBe(false),
    );
    expect(window.document.querySelector("[data-saved-items-dialog-copy]")?.textContent).toContain("2");
    expect(
      window.document.querySelector("[data-saved-items-selection-count]")?.textContent,
    ).toBe("2");
    click(window, "[data-saved-items-dialog-keep]");
    expect(
      (window.document.querySelector('[data-saved-items-select][data-product-id="33"]') as unknown as { checked: boolean }).checked,
    ).toBe(true);
    expect(
      (window.document.querySelector('[data-saved-items-select][data-product-id="44"]') as unknown as { checked: boolean }).checked,
    ).toBe(true);
  });

  it("R3 navigation waits for a removal accepted during the drain", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: three }));
    let releaseFirst: ((value: unknown) => void) | undefined;
    let releaseSecond: ((value: unknown) => void) | undefined;
    const firstHold = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const secondHold = new Promise((resolve) => {
      releaseSecond = resolve;
    });
    const commits: string[][] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as { entries: Array<{ productId: string }> };
        commits.push(body.entries.map((entry) => entry.productId));
        if (commits.length === 1) await firstHold;
        if (commits.length === 2) await secondHold;
        return {
          items: [],
          count: 0,
          removed: body.entries.map((entry) => ({
            p: entry.productId,
            v: null,
            t: "2026-12-22T12:00:00.000Z",
            pr: null,
            w: "pdp",
          })),
        };
      }
      return signedNodes(call);
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    click(window, '[data-saved-items-page-remove][data-product-id="11"]');
    const link = window.document.createElement("a");
    link.href = "https://shop.example/products/coat";
    window.document.body.appendChild(link);
    link.click();
    await vi.waitFor(() => expect(commits).toHaveLength(1));
    click(window, '[data-saved-items-page-remove][data-product-id="22"]');
    releaseFirst?.(null);
    await vi.waitFor(() => expect(commits).toHaveLength(2));
    expect(window.location.href).toContain("/pages/saved");
    releaseSecond?.(null);
    await vi.waitFor(() =>
      expect(window.location.href).toContain("/products/coat"),
    );
  });

  it("R3 the dialog waits for a removal accepted during the drain", async () => {
    const window = loadPage(pageHtml({ signedIn: true, items: three }));
    let releaseFirst: ((value: unknown) => void) | undefined;
    let releaseSecond: ((value: unknown) => void) | undefined;
    const firstHold = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const secondHold = new Promise((resolve) => {
      releaseSecond = resolve;
    });
    const commits: string[][] = [];
    mockFetch(window, async (call) => {
      if (call.url.includes("/remove-many")) {
        const body = JSON.parse(call.body) as { entries: Array<{ productId: string }> };
        commits.push(body.entries.map((entry) => entry.productId));
        if (commits.length === 1) await firstHold;
        if (commits.length === 2) await secondHold;
        return {
          items: [],
          count: 1,
          removed: body.entries.map((entry) => ({
            p: entry.productId,
            v: null,
            t: "2026-12-22T12:00:00.000Z",
            pr: null,
            w: "pdp",
          })),
        };
      }
      return signedNodes(call);
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 33"),
    );
    click(window, '[data-saved-items-page-remove][data-product-id="11"]');
    const first = (
      window as unknown as { SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> } }
    ).SavedItemsPageUndo.commit(false);
    await vi.waitFor(() => expect(commits).toHaveLength(1));
    for (const id of ["22", "33"]) {
      (
        window.document.querySelector(
          `[data-saved-items-select][data-product-id="${id}"]`,
        ) as unknown as { click: () => void }
      ).click();
    }
    click(window, "[data-saved-items-remove-selected]");
    click(window, '[data-saved-items-page-remove][data-product-id="22"]');
    void first;
    releaseFirst?.(null);
    await vi.waitFor(() => expect(commits).toHaveLength(2));
    expect(
      (window.document.querySelector("[data-saved-items-dialog]") as unknown as { hidden: boolean }).hidden,
    ).toBe(true);
    releaseSecond?.(null);
    await vi.waitFor(() =>
      expect(
        (window.document.querySelector("[data-saved-items-dialog]") as unknown as { hidden: boolean }).hidden,
      ).toBe(false),
    );
  });

  it("R4 prunes a hidden unavailable entry when the dialog closes", async () => {
    const items = [three[0]!, three[1]!];
    const window = loadPage(pageHtml({ signedIn: false, items, unavailable: "hide" }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(items));
    let release: ((value: unknown) => void) | undefined;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    mockFetch(window, async (call) => {
      await held;
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } }).variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            id.endsWith("/11") ? null : productFixture({ id: "22", title: "Boots" }),
          ),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.querySelector('[data-saved-items-select][data-product-id="11"]')).toBeTruthy(),
    );
    for (const id of ["11", "22"]) {
      (
        window.document.querySelector(
          `[data-saved-items-select][data-product-id="${id}"]`,
        ) as unknown as { click: () => void }
      ).click();
    }
    click(window, "[data-saved-items-remove-selected]");
    await vi.waitFor(() =>
      expect(
        (window.document.querySelector("[data-saved-items-dialog]") as unknown as { hidden: boolean }).hidden,
      ).toBe(false),
    );
    release?.(null);
    await vi.waitFor(() =>
      expect(window.document.querySelector('[data-saved-items-entry][data-product-id="11"]')).toBeNull(),
    );
    expect(
      window.document.querySelector("[data-saved-items-selection-count]")?.textContent,
    ).toBe("2");
    click(window, "[data-saved-items-dialog-keep]");
    expect(
      window.document.querySelector("[data-saved-items-selection-count]")?.textContent,
    ).toBe("1");
    click(window, "[data-saved-items-remove-selected]");
    const staged = (
      window as unknown as { SavedItemsStage: { current: () => { entries: Array<{ p: string }> } | null } }
    ).SavedItemsStage.current();
    expect(staged?.entries.map((entry) => entry.p)).toEqual(["22"]);
  });

  it("R5 publishes the rest of a removal batch after one analytics throw", async () => {
    const window = loadPage(pageHtml({ signedIn: false, items: three }));
    window.localStorage.setItem("saved_items_640264ab53e5", JSON.stringify(three));
    const published: string[] = [];
    mockFetch(window, (call) => {
      const ids = (JSON.parse(call.body) as { variables?: { ids?: string[] } }).variables?.ids;
      return {
        data: {
          nodes: (ids || []).map((id) =>
            productFixture({ id: id.split("/").pop() || "", title: `Item ${id.split("/").pop()}` }),
          ),
        },
      };
    });
    startPage(window);
    await vi.waitFor(() =>
      expect(window.document.body.textContent).toContain("Item 11"),
    );
    (
      window as unknown as { SavedItemsAnalytics: { item: (name: string, data: { productId: string }) => void } }
    ).SavedItemsAnalytics = {
      item: (_name, data) => {
        if (data.productId === "11" || published.length === 0 && data.productId) {
          if (published.length === 0) {
            published.push("throw");
            throw new Error("analytics");
          }
        }
        published.push(String(data.productId));
      },
    };
    for (const id of ["11", "22", "33"]) {
      (
        window.document.querySelector(
          `[data-saved-items-select][data-product-id="${id}"]`,
        ) as unknown as { click: () => void }
      ).click();
    }
    click(window, "[data-saved-items-remove-selected]");
    click(window, "[data-saved-items-dialog-remove]");
    await (
      window as unknown as { SavedItemsPageUndo: { commit: (silent: boolean) => Promise<unknown> } }
    ).SavedItemsPageUndo.commit(false);
    expect(published.filter((id) => id !== "throw")).toHaveLength(2);
  });
});


