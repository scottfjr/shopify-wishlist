import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { Window } from "happy-dom";
import { Liquid } from "liquidjs";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const assets = join(root, "extensions/saved-items/assets");

type FetchCall = { url: string; method: string; body: string };

function readAsset(name: string) {
  return readFileSync(join(assets, name), "utf8");
}

function stateBlock(options: {
  signedIn: boolean;
  items: Array<{ p: string; v: string | null }>;
  customerId?: string | null;
}) {
  return `<script type="application/json" data-saved-items-state>${JSON.stringify({
    marketKey: "640264ab53e5",
    signedIn: options.signedIn,
    customerId: options.signedIn ? (options.customerId ?? "101") : null,
    items: options.items,
    count: options.items.length,
    limit: 250,
    savingAvailable: true,
    resolutionFailed: false,
    proxyPath: "/apps/saved-items",
    strings: {
      save: "Save",
      saved: "Saved",
      savedAnnounce: "Item saved",
      removedAnnounce: "Item removed",
      removedOldest: "Removed {product}",
      failed: "Failed",
      saveNamed: "Save {product}",
      removeNamed: "Remove {product} from saved items",
    },
  })}</script>`;
}

function dawnTile(productId: string, title: string, extras = "") {
  return `
    <div class="product-card-wrapper">
      <a id="CardLink-template--1__grid-${productId}" href="/products/${productId}">${title}</a>
      <h3 class="card__heading"><a href="/products/${productId}">${title}</a></h3>
      <span class="price">£19.99</span>
      ${extras}
    </div>`;
}

function markedTile(productId: string, title: string, extras = "") {
  return `
    <article data-saved-items-product="${productId}">
      <a href="/products/${productId}">${title}</a>
      <span data-saved-items-name>${title}</span>
      ${extras}
    </article>`;
}

async function loadTiles(html: string, url = "https://shop.example/collections/all") {
  const window = new Window({ url });
  const document = window.document;
  document.body.innerHTML = html;
  (globalThis as unknown as { window: Window }).window = window;
  (globalThis as unknown as { document: typeof document }).document = document;
  delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
  require("../extensions/saved-items/assets/saved-items.js");
  window.eval(readAsset("saved-items-form.js"));
  window.eval(readAsset("saved-items-confirm.js"));
  window.eval(readAsset("saved-items-ui-core.js"));
  window.eval(readAsset("saved-items-ui.js"));
  window.eval(readAsset("saved-items-tiles-config.js"));
  window.eval(readAsset("saved-items-tiles-dom.js"));
  window.eval(readAsset("saved-items-tiles.js"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  return {
    window,
    document,
    tiles: (
      window as unknown as {
        SavedItemsTiles: {
          scan: () => void;
          scanCount: number;
          diagnostics: {
            tilesProcessed: number;
            controlsAttached: number;
            skipped: { unidentified: number; conflict: number };
            unnamed: number;
          };
        };
      }
    ).SavedItemsTiles,
  };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { document?: unknown }).document;
  vi.restoreAllMocks();
});

describe("tile controls", () => {
  it("AC-1 renders saved state from the page lookup with no per-control request", async () => {
    const fetches: FetchCall[] = [];
    const { document, window } = await loadTiles(`
      ${stateBlock({
        signedIn: true,
        items: [
          { p: "11", v: null },
          { p: "12", v: null },
          { p: "13", v: null },
          { p: "14", v: null },
        ],
      })}
      <div id="product-grid" class="collection">
        ${dawnTile("11", "One")}
        ${dawnTile("12", "Two")}
        ${dawnTile("13", "Three")}
        ${dawnTile("14", "Four")}
        ${dawnTile("15", "Five")}
      </div>
    `);
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      fetches.push({
        url: String(input),
        method: init?.method || "GET",
        body: String(init?.body || ""),
      });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof window.fetch;
    const buttons = [...document.querySelectorAll("[data-saved-items-toggle]")];
    expect(buttons).toHaveLength(5);
    expect(buttons.slice(0, 4).every((button) => button.getAttribute("aria-pressed") === "true")).toBe(
      true,
    );
    expect(buttons[4]?.getAttribute("aria-pressed")).toBe("false");
    expect(fetches).toHaveLength(0);
  });

  it("AC-2/3/13 save and remove from a tile updates every control without a catalogue read", async () => {
    const fetches: FetchCall[] = [];
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: true, items: [] })}
      <div class="shopify-section">
        <product-info>
          <form data-type="add-to-cart-form">
            <input type="hidden" name="id" value="22" />
            <input type="hidden" name="product-id" value="11" />
          </form>
          <div data-saved-items-block data-product-id="11" data-surface="pdp" data-variant-input-selector='[name="id"]'>
            <button type="button" data-saved-items-toggle aria-pressed="false">
              <span data-saved-items-label>Save</span>
            </button>
          </div>
        </product-info>
      </div>
      <product-recommendations>
        ${dawnTile("11", "One")}
      </product-recommendations>
    `);
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      const call = {
        url: String(input),
        method: init?.method || "GET",
        body: String(init?.body || ""),
      };
      fetches.push(call);
      const saving = call.url.endsWith("/save");
      return new Response(
        JSON.stringify({
          items: saving ? [{ p: "11", v: null }] : [],
          count: saving ? 1 : 0,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof window.fetch;

    const tileButton = document.querySelector(
      ".product-card-wrapper [data-saved-items-toggle]",
    ) as unknown as { click: () => void };
    tileButton.click();
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    expect(fetches[0]?.url).toContain("/save");
    expect(JSON.parse(fetches[0]!.body)).toMatchObject({
      productId: "11",
      variantId: null,
      surface: "recommendations",
      priceWhenSaved: null,
    });
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll("[data-saved-items-toggle]")].every(
          (button) => button.getAttribute("aria-pressed") === "true",
        ),
      ).toBe(true),
    );
    expect(fetches.every((call) => !call.url.includes("graphql"))).toBe(true);
    await vi.waitFor(() =>
      expect((tileButton as unknown as { disabled?: boolean }).disabled).toBe(false),
    );

    tileButton.click();
    await vi.waitFor(() => expect(fetches).toHaveLength(2));
    expect(fetches[1]?.url).toContain("/remove");
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll("[data-saved-items-toggle]")].every(
          (button) => button.getAttribute("aria-pressed") === "false",
        ),
      ).toBe(true),
    );
  });

  it("AC-4/5 late tiles get controls and own insertions do not retrigger scans", async () => {
    const { document, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div id="product-grid">${dawnTile("11", "One")}</div>
    `);
    const afterFirst = tiles.scanCount;
    expect(afterFirst).toBeGreaterThan(0);
    const grid = document.querySelector("#product-grid")!;
    grid.insertAdjacentHTML("beforeend", dawnTile("12", "Two"));
    await vi.waitFor(() =>
      expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(2),
    );
    const afterLate = tiles.scanCount;
    expect(afterLate).toBe(afterFirst + 1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(tiles.scanCount).toBe(afterLate);
  });

  it("AC-6 quick view follows its own form variant", async () => {
    const { document, window, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="shopify-section">
        <form id="product-form" data-type="add-to-cart-form">
          <input type="hidden" name="id" value="11" />
          <input type="hidden" name="product-id" value="11" />
        </form>
        ${dawnTile("11", "One")}
        <quick-add-modal></quick-add-modal>
      </div>
    `);
    window.fetch = (async () => {
      throw new Error("proxy should not be called");
    }) as unknown as typeof window.fetch;
    expect(document.querySelector("quick-add-modal [data-saved-items-toggle]")).toBeNull();
    document.querySelector("quick-add-modal")!.innerHTML = `
      <product-info data-product-id="22">
        <h2>Quick view product</h2>
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="99" />
          <input type="hidden" name="product-id" value="22" />
        </form>
      </product-info>`;
    tiles.scan();
    const formInput = document.querySelector(
      "quick-add-modal [name='id']",
    ) as unknown as { value: string };
    formInput.value = "77";
    const button = document.querySelector(
      "quick-add-modal [data-saved-items-toggle]",
    ) as unknown as { click: () => void };
    button.click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; v: string | null; w: string }>;
    expect(stored[0]).toMatchObject({ p: "22", v: "77", w: "quickview" });

    const emptyForm = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="shopify-section">
        <form id="sibling-form" data-type="add-to-cart-form">
          <input type="hidden" name="id" value="55" />
          <input type="hidden" name="product-id" value="33" />
        </form>
        <quick-add-modal>
          <product-info data-product-id="33">
            <h2>No local form</h2>
          </product-info>
        </quick-add-modal>
      </div>
    `);
    (
      emptyForm.document.querySelector(
        "quick-add-modal [data-saved-items-toggle]",
      ) as unknown as { click: () => void }
    ).click();
    const emptyStored = JSON.parse(
      emptyForm.window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; v: string | null }>;
    expect(emptyStored[0]).toMatchObject({ p: "33", v: null });

    const modalOwned = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="shopify-section">
        <form id="sibling-form" data-type="add-to-cart-form">
          <input type="hidden" name="id" value="55" />
          <input type="hidden" name="product-id" value="44" />
        </form>
        <quick-add-modal data-product-id="44">
          <h2>Modal product</h2>
        </quick-add-modal>
      </div>
    `);
    (
      modalOwned.document.querySelector(
        "quick-add-modal [data-saved-items-toggle]",
      ) as unknown as { click: () => void }
    ).click();
    const modalStored = JSON.parse(
      modalOwned.window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; v: string | null; w: string }>;
    expect(modalStored[0]).toMatchObject({ p: "44", v: null, w: "quickview" });
  });

  it("AC-7/8/8a records classified surface, product-only save, and marker price only", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="template-search">
        ${dawnTile(
          "11",
          "Search Hit",
          `<span data-saved-items-price="12.50" data-saved-items-currency="GBP">£99.00</span>`,
        )}
      </div>
      <div class="unknown-rail">
        ${dawnTile("12", "Loose")}
      </div>
      ${dawnTile(
        "13",
        "Range",
        `<span data-saved-items-price="10.00" data-saved-items-price-max="20.00" data-saved-items-currency="GBP"></span>`,
      )}
    `);
    window.fetch = (async () => {
      throw new Error("proxy should not be called");
    }) as unknown as typeof window.fetch;
    (
      document.querySelector(
        ".template-search [data-saved-items-toggle]",
      ) as unknown as { click: () => void }
    ).click();
    (
      document.querySelector(
        ".unknown-rail [data-saved-items-toggle]",
      ) as unknown as { click: () => void }
    ).click();
    (
      document.querySelectorAll(".product-card-wrapper [data-saved-items-toggle]")[2] as unknown as {
        click: () => void;
      }
    ).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; v: string | null; w: string; pr: unknown }>;
    expect(stored.find((item) => item.p === "11")).toMatchObject({
      v: null,
      w: "search",
      pr: { amount: "12.50", currency: "GBP" },
    });
    expect(stored.find((item) => item.p === "12")).toMatchObject({
      v: null,
      w: "tile",
      pr: null,
    });
    expect(stored.find((item) => item.p === "13")).toMatchObject({
      v: null,
      pr: null,
    });
  });

  it("AC-9/18 unidentified and conflicting tiles get no control and are counted", async () => {
    const { document, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: true, items: [] })}
      <div class="product-card-wrapper"><a href="/products/x">No id</a></div>
      <div class="product-card-wrapper" data-saved-items-product="11">
        <a id="CardLink-template--1__grid-12" href="/products/12">Conflict</a>
      </div>
      ${dawnTile("13", "Ok")}
    `);
    expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(1);
    expect(tiles.diagnostics.skipped.unidentified).toBe(1);
    expect(tiles.diagnostics.skipped.conflict).toBe(1);
    expect(tiles.diagnostics.tilesProcessed).toBe(3);
  });

  it("AC-10/11 configured markers and the documented marker both attach controls", async () => {
    const custom = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <script type="application/json" data-saved-items-config>${JSON.stringify({
        tileContainerSelector: ".custom-tile",
        productIdSources: [{ selector: "[data-pid]", attribute: "data-pid" }],
      })}</script>
      <div class="custom-tile" data-pid="44"><a href="/products/x">Custom</a></div>
      ${dawnTile("11", "Dawn ignored")}
    `);
    expect(custom.document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(1);
    expect(
      custom.document
        .querySelector("[data-saved-items-tile-control]")
        ?.getAttribute("data-product-id"),
    ).toBe("44");

    const marked = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      ${markedTile("55", "Guide tile", `<span data-saved-items-heart></span>`)}
    `);
    expect(
      marked.document
        .querySelector("[data-saved-items-tile-control]")
        ?.getAttribute("data-product-id"),
    ).toBe("55");
    expect(marked.document.querySelector("[data-saved-items-heart] [data-saved-items-toggle]")).toBeTruthy();
  });

  it("AC-12 header count includes every stored item and updates without reload", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({
        signedIn: true,
        items: [
          { p: "11", v: null },
          { p: "99", v: null },
        ],
      })}
      <span data-saved-items-count></span>
      ${dawnTile("11", "One")}
      ${dawnTile("12", "Twelve")}
    `);
    expect(document.querySelector("[data-saved-items-count]")?.textContent).toBe("2");
    window.fetch = (async () =>
      new Response(JSON.stringify({ items: [{ p: "11", v: null }, { p: "99", v: null }, { p: "12", v: null }], count: 3, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof window.fetch;
    (
      document
        .querySelector("#CardLink-template--1__grid-12")
        ?.closest(".product-card-wrapper")
        ?.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(document.querySelector("[data-saved-items-count]")?.textContent).toBe("3"),
    );

    const bare = await loadTiles(`
      ${stateBlock({ signedIn: true, items: [] })}
      ${dawnTile("11", "One")}
    `);
    expect(bare.document.querySelector("[data-saved-items-count]")).toBeNull();
  });

  it("AC-17/19/20 placement, layout, and accessible names", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="product-card-wrapper" id="plain">
        <a id="CardLink-template--1__grid-11" href="/products/11">Alpha</a>
        <h3 class="card__heading">Alpha</h3>
      </div>
      ${markedTile("12", "Beta", `<span data-saved-items-heart></span>`)}
    `);
    window.fetch = (async () => {
      throw new Error("proxy should not be called");
    }) as unknown as typeof window.fetch;
    const plain = document.querySelector("#plain")!;
    const control = plain.querySelector("[data-saved-items-tile-control]")!;
    expect(control.closest("a")).toBeNull();
    expect(control.classList.contains("saved-items-block--overlay")).toBe(true);
    const placeholder = document.querySelector("[data-saved-items-heart]")!;
    expect(placeholder.querySelector("[data-saved-items-toggle]")).toBeTruthy();
    const button = plain.querySelector("[data-saved-items-toggle]") as unknown as {
      click: () => void;
      getAttribute: (name: string) => string | null;
    };
    expect(button.getAttribute("aria-label")).toBe("Save Alpha");
    const href = window.location.href;
    button.click();
    expect(window.location.href).toBe(href);
    expect(document.querySelector("[data-saved-items-live]")?.textContent).toBe("Item saved");
    expect(button.getAttribute("aria-label")).toBe("Remove Alpha from saved items");
    button.click();
    expect(document.querySelector("[data-saved-items-live]")?.textContent).toBe("Item removed");
  });

  it("AC-13 guest tile saves write only the device list", async () => {
    const fetches: FetchCall[] = [];
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      ${dawnTile("11", "One")}
    `);
    window.fetch = (async (input: unknown) => {
      fetches.push({ url: String(input), method: "POST", body: "" });
      throw new Error("no network");
    }) as unknown as typeof window.fetch;
    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    expect(fetches).toHaveLength(0);
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain('"p":"11"');
  });
});

describe("embed payload", () => {
  it("AC-15 keeps the embed payload within 35KB gzipped", () => {
    const files = [
      "saved-items.js",
      "saved-items-form.js",
      "saved-items-confirm.js",
      "saved-items-ui-core.js",
      "saved-items-ui.js",
      "saved-items-merge.js",
      "saved-items-tiles-config.js",
      "saved-items-tiles-dom.js",
      "saved-items-tiles.js",
      "saved-items.css",
    ];
    const gzipped = files.reduce(
      (sum, file) => sum + gzipSync(readFileSync(join(assets, file))).length,
      0,
    );
    expect(gzipped).toBeLessThanOrEqual(35 * 1024);
  });
});

describe("product page selector from app settings", () => {
  it("AC-21 reads the product-ID selector from shop settings", async () => {
    const locales = JSON.parse(
      readFileSync(join(root, "extensions/saved-items/locales/en.default.json"), "utf8"),
    ) as Record<string, string>;
    const engine = new Liquid({ strictFilters: true, strictVariables: false });
    engine.registerFilter("t", (key: string) => locales[key] ?? key);
    engine.registerFilter("asset_url", (file: string) => `/assets/${file}`);
    const source = readFileSync(
      join(root, "extensions/saved-items/blocks/save-item.liquid"),
      "utf8",
    ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, "");
    const html = await engine.parseAndRender(source, {
      product: {
        id: 11,
        selected_variant: { id: 22 },
        selected_or_first_available_variant: { id: 22, price: 1999 },
        variants: [{ id: 22, price: 1999 }],
      },
      cart: { currency: { iso_code: "GBP" } },
      shop: {
        metafields: {
          $app: { settings: { value: { formProductIdSelector: "[data-owner]" } } },
        },
      },
      localization: {
        market: { metafields: { $app: { saved_items_key: { value: "640264ab53e5" } } } },
      },
      block: { settings: {} },
    });
    expect(html).toContain('data-product-id-selector="[data-owner]"');
    expect(source).not.toContain("block.settings.product_id_selector");

    const window = new Window({ url: "https://shop.example/products/demo" });
    const document = window.document;
    document.body.innerHTML = `
      ${stateBlock({ signedIn: false, items: [] })}
      <product-info>
        <form id="wrong">
          <input type="hidden" name="id" value="99" />
          <input type="hidden" name="product-id" value="11" />
        </form>
        <form id="right">
          <input type="hidden" name="id" value="22" />
          <input data-owner value="11" />
        </form>
        ${html}
      </product-info>`;
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof document }).document = document;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
  window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; v: string | null }>;
    expect(stored[0]).toMatchObject({ p: "11", v: "22" });
  });
});

describe("fix round 1", () => {
  it("keeps one confirmed state across save, remove, rescans, and late copies", async () => {
    const fetches: FetchCall[] = [];
    const { document, window, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: true, items: [] })}
      <span data-saved-items-count></span>
      <div id="product-grid">${dawnTile("11", "One")}</div>
    `);
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      fetches.push({ url, method: init?.method || "POST", body: String(init?.body || "") });
      const saving = url.endsWith("/save");
      return new Response(
        JSON.stringify({
          items: saving ? [{ p: "11", v: null }] : [],
          count: saving ? 1 : 0,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof window.fetch;

    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() =>
      expect(document.querySelector("[data-saved-items-count]")?.textContent).toBe("1"),
    );
    document.body.insertAdjacentHTML("beforeend", "<p>unrelated</p>");
    document
      .querySelector("#product-grid")!
      .insertAdjacentHTML("beforeend", dawnTile("11", "One copy"));
    await vi.waitFor(() =>
      expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(2),
    );
    expect(
      [...document.querySelectorAll("[data-saved-items-toggle]")].every(
        (button) => button.getAttribute("aria-pressed") === "true",
      ),
    ).toBe(true);
    expect(document.querySelector("[data-saved-items-count]")?.textContent).toBe("1");

    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() => expect(fetches).toHaveLength(2));
    expect(fetches[1]?.url).toContain("/remove");
    await vi.waitFor(() =>
      expect(document.querySelector("[data-saved-items-count]")?.textContent).toBe("0"),
    );
    document.body.insertAdjacentHTML("beforeend", "<p>again</p>");
    tiles.scan();
    expect(
      [...document.querySelectorAll("[data-saved-items-toggle]")].every(
        (button) => button.getAttribute("aria-pressed") === "false",
      ),
    ).toBe(true);
    expect(document.querySelector("[data-saved-items-count]")?.textContent).toBe("0");
  });

  it("reads each product-ID source only on matching elements and scopes nested tiles", async () => {
    const { document } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="product-card-wrapper" id="layout-77"><a href="/products/x">Bare</a></div>
      <div class="product-card-wrapper" data-id="88"><a href="/products/y">Other</a></div>
      <div class="product-card-wrapper" id="outer">
        <a id="CardLink-template--1__grid-11" href="/products/11">Outer</a>
        <article data-saved-items-product="22">
          <a href="/products/22">Inner</a>
        </article>
      </div>
    `);
    expect(
      document
        .querySelector("#outer > [data-saved-items-tile-control]")
        ?.getAttribute("data-product-id"),
    ).toBe("11");
    expect(
      document
        .querySelector("[data-saved-items-product='22'] [data-saved-items-toggle]")
        ?.closest("[data-saved-items-block]")
        ?.getAttribute("data-product-id"),
    ).toBe("22");
    expect(document.querySelector("#layout-77 [data-saved-items-toggle]")).toBeNull();
    expect(document.querySelector("[data-id='88'] [data-saved-items-toggle]")).toBeNull();
  });

  it("re-evaluates reused wrappers and keeps diagnostics stable", async () => {
    const { document, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="product-card-wrapper" id="slot"></div>
    `);
    expect(tiles.diagnostics.skipped.unidentified).toBe(1);
    document.querySelector("#slot")!.innerHTML = dawnTile("11", "One").replace(
      'class="product-card-wrapper"',
      'class="card"',
    );
    tiles.scan();
    expect(document.querySelector("#slot [data-saved-items-toggle]")).toBeTruthy();
    expect(tiles.diagnostics.controlsAttached).toBe(1);
    expect(tiles.diagnostics.tilesProcessed).toBe(1);

    document.querySelector("#slot")!.innerHTML = `
      <a id="CardLink-template--1__grid-11" href="/products/11">One</a>
      <a id="CardLink-template--1__grid-12" href="/products/12">Two</a>`;
    tiles.scan();
    expect(document.querySelector("#slot [data-saved-items-toggle]")).toBeNull();
    expect(tiles.diagnostics.skipped.conflict).toBe(1);
    tiles.scan();
    expect(tiles.diagnostics.skipped.conflict).toBe(1);
    expect(tiles.diagnostics.tilesProcessed).toBe(1);
  });

  it("places the control outside links and cancels activation before theme handlers", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article class="product-card-wrapper" data-saved-items-product="11">
        <a href="/products/11">
          Linked tile
          <span data-saved-items-heart></span>
        </a>
      </article>
      <div class="product-card-wrapper" id="clickable">
        <a id="CardLink-template--1__grid-12" href="/products/12">Twelve</a>
      </div>
    `);
    const linked = document.querySelector("[data-saved-items-product='11']")!;
    const linkedAnchor = linked.querySelector("a")!;
    const linkedControl = linkedAnchor.nextElementSibling;
    expect(linkedControl?.hasAttribute("data-saved-items-tile-control")).toBe(true);
    expect(linked.querySelector("[data-saved-items-toggle]")).toBeTruthy();
    expect(linked.querySelector("a [data-saved-items-toggle]")).toBeNull();
    expect(linked.querySelector("[data-saved-items-heart] [data-saved-items-toggle]")).toBeNull();

    const tile = document.querySelector("#clickable")!;
    let themeRan = false;
    tile.addEventListener("click", () => {
      themeRan = true;
    });
    const button = tile.querySelector("[data-saved-items-toggle]")!;
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(themeRan).toBe(false);
  });

  it("treats an empty range marker as present and reads a container price pair", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article data-saved-items-product="11" data-saved-items-price="19.99" data-saved-items-currency="GBP">
        <a href="/products/11">Container price</a>
      </article>
      <article data-saved-items-product="12">
        <a href="/products/12">Empty range</a>
        <span data-saved-items-price="10.00" data-saved-items-price-max="" data-saved-items-currency="GBP"></span>
      </article>
    `);
    (
      document.querySelector("[data-saved-items-product='11'] + [data-saved-items-tile-control] [data-saved-items-toggle], [data-saved-items-product='11'] [data-saved-items-toggle]") as unknown as {
        click: () => void;
      }
    ).click();
    (
      document.querySelector("[data-saved-items-product='12'] [data-saved-items-toggle]") as unknown as {
        click: () => void;
      }
    ).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; pr: unknown }>;
    expect(stored.find((item) => item.p === "11")?.pr).toEqual({
      amount: "19.99",
      currency: "GBP",
    });
    expect(stored.find((item) => item.p === "12")?.pr).toBeNull();
  });

  it("resolves accessible names from the guide carousel example and the tile name attribute", async () => {
    const { document, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <section class="recommendations-carousel">
        <article class="product-tile" data-saved-items-product="11">
          <a href="/products/example">Example product</a>
          <span data-saved-items-heart></span>
        </article>
      </section>
      <article data-saved-items-product="12" data-saved-items-name="Named tile">
        <a href="/products/12">Ignored link text</a>
      </article>
      <article data-saved-items-product="13"></article>
    `);
    expect(
      document
        .querySelector("[data-saved-items-product='11'] [data-saved-items-toggle]")
        ?.getAttribute("aria-label"),
    ).toBe("Save Example product");
    expect(
      document
        .querySelector("[data-saved-items-product='12'] [data-saved-items-toggle]")
        ?.getAttribute("aria-label"),
    ).toBe("Save Named tile");
    expect(
      document
        .querySelector("[data-saved-items-product='13'] [data-saved-items-toggle]")
        ?.getAttribute("aria-label"),
    ).toBeNull();
    expect(tiles.diagnostics.unnamed).toBe(1);
  });

  it("drops invalid configured surface names and still classifies a valid rule", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <script type="application/json" data-saved-items-config>${JSON.stringify({
        surfaceRules: [
          { value: "New Arrivals", selector: ".new-arrivals" },
          { value: "new-arrivals", selector: ".new-arrivals" },
        ],
      })}</script>
      <div class="new-arrivals">${dawnTile("11", "One")}</div>
    `);
    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ w: string }>;
    expect(stored[0]?.w).toBe("new-arrivals");
  });

  it("AC-30 attaches no tile controls when a stored selector is numeric", async () => {
    const { document } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <script type="application/json" data-saved-items-config>${JSON.stringify({
        surfaceRules: [{ value: "plp", selector: "123" }],
      })}</script>
      <div id="product-grid" class="collection">${dawnTile("11", "One")}</div>
    `);
    expect(document.querySelector("[data-saved-items-toggle]")).toBeNull();
  });

  it("AC-30 attaches no tile controls when a stored selector is damaged", async () => {
    const { document } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <script type="application/json" data-saved-items-config>${JSON.stringify({
        quickViewSelector: ":::bad",
      })}</script>
      <div id="product-grid" class="collection">${dawnTile("11", "One")}</div>
    `);
    expect(document.querySelector("[data-saved-items-toggle]")).toBeNull();
  });
});

describe("fix round 2", () => {
  async function loadPageAndTiles(
    html: string,
    fetchImpl: typeof fetch,
  ) {
    const loaded = await loadTiles(html, "https://shop.example/pages/saved");
    loaded.window.fetch = fetchImpl as unknown as typeof loaded.window.fetch;
    loaded.window.eval(readAsset("saved-items-catalog.js"));
    loaded.window.eval(readAsset("saved-items-page-options.js"));
    loaded.window.eval(readAsset("saved-items-page-render.js"));
    loaded.window.eval(readAsset("saved-items-stage.js"));
    loaded.window.eval(readAsset("saved-items-page-ui.js"));
    loaded.window.eval(readAsset("saved-items-page-undo.js"));
    loaded.window.eval(readAsset("saved-items-page-manage.js"));
    return loaded;
  }

  function pageShell(emptyHidden = true) {
    return `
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
        <div data-saved-items-page-empty ${emptyHidden ? "hidden" : ""}>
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
        </template>
      </section>`;
  }

  it("updates the saved items page from confirmed tile writes and keeps held price data", async () => {
    const fetchImpl = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/save")) {
        return new Response(
          JSON.stringify({
            items: [
              { p: "12", v: null },
              { p: "11", v: null },
            ],
            count: 2,
            removed: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/remove") || url.endsWith("/remove-many")) {
        const body = JSON.parse(String(init?.body || "{}")) as {
          productId?: string;
          entries?: Array<{ productId: string; variantId: string | null; savedAt: string }>;
        };
        const removing = body.entries
          ? body.entries.map((entry) => entry.productId)
          : [body.productId || ""];
        const items = removing.includes("12") ? [{ p: "11", v: null }] : [];
        return new Response(
          JSON.stringify({
            items,
            count: items.length,
            removed: removing.includes("12")
              ? [{ p: "12", v: null, t: "2026-12-22T10:00:00.000Z", pr: null, w: "saved-page" }]
              : [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: { nodes: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const { document, window } = await loadPageAndTiles(
      `
      ${stateBlock({
        signedIn: true,
        items: [
          {
            p: "11",
            v: null,
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "19.99", currency: "GBP" },
          } as unknown as { p: string; v: string | null },
        ],
      })}
      ${pageShell()}
      ${dawnTile("12", "Two")}
    `,
      fetchImpl,
    );

    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    const page = (
      window as unknown as {
        SavedItemsPage: { state: { items: Array<{ p: string; t?: string; pr: unknown }> } };
      }
    ).SavedItemsPage;
    await vi.waitFor(() =>
      expect(page.state.items.map((item) => item.p).sort()).toEqual(["11", "12"]),
    );
    expect(page.state.items.find((item) => item.p === "11")).toMatchObject({
      t: "2026-12-22T10:00:00.000Z",
      pr: { amount: "19.99", currency: "GBP" },
    });
    expect(
      (document.querySelector("[data-saved-items-page-empty]") as unknown as { hidden: boolean })
        .hidden,
    ).toBe(true);

    (
      document.querySelector(
        "[data-saved-items-page-remove][data-product-id='12']",
      ) as unknown as { click: () => void }
    ).click();
    const undo = (
      window as unknown as {
        SavedItemsPageUndo?: { commit: (silent: boolean) => Promise<unknown> };
      }
    ).SavedItemsPageUndo;
    if (undo) await undo.commit(false);
    await vi.waitFor(() =>
      expect(
        document.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-pressed"),
      ).toBe("false"),
    );
    expect(page.state.items.map((item) => item.p)).toEqual(["11"]);
  });

  it("keeps placeholder, price, and controls inside each nested tile", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="product-card-wrapper" id="outer">
        <a id="CardLink-template--1__grid-11" href="/products/11">Outer</a>
        <article data-saved-items-product="22">
          <a href="/products/22">Inner</a>
          <span data-saved-items-heart></span>
          <span data-saved-items-price="8.00" data-saved-items-currency="GBP"></span>
        </article>
      </div>
    `);
    const outerControl = document.querySelector("#outer > [data-saved-items-tile-control]");
    const innerHeart = document.querySelector("[data-saved-items-product='22'] [data-saved-items-heart]");
    expect(outerControl?.getAttribute("data-product-id")).toBe("11");
    expect(innerHeart?.querySelector("[data-saved-items-toggle]")).toBeTruthy();
    expect(
      innerHeart?.querySelector("[data-saved-items-block]")?.getAttribute("data-product-id"),
    ).toBe("22");
    (
      outerControl?.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    (
      innerHeart?.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; pr: unknown }>;
    expect(stored.find((item) => item.p === "11")?.pr).toBeNull();
    expect(stored.find((item) => item.p === "22")?.pr).toEqual({
      amount: "8.00",
      currency: "GBP",
    });
  });

  it("finds a placed control by ownership and retires a stale host", async () => {
    const { document, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article data-saved-items-product="11">
        <a href="/products/11">
          Linked
          <span data-saved-items-heart></span>
        </a>
      </article>
    `);
    expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(1);
    document.body.insertAdjacentHTML("beforeend", "<p>one</p>");
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(1));
    document.body.insertAdjacentHTML("beforeend", "<p>two</p>");
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(2));
    expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(1);
    expect(tiles.diagnostics.controlsAttached).toBe(1);

    document.querySelector("[data-saved-items-product]")!.removeAttribute("data-saved-items-product");
    await vi.waitFor(() =>
      expect(document.querySelector("[data-saved-items-tile-control]")).toBeNull(),
    );
    expect(tiles.diagnostics.controlsAttached).toBe(0);
  });

  it("rescans when a theme supplies a quick-view block", async () => {
    const { document, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <quick-add-modal>
        <product-info data-product-id="22">
          <h2>Quick view product</h2>
        </product-info>
      </quick-add-modal>
    `);
    expect(document.querySelectorAll("quick-add-modal [data-saved-items-toggle]")).toHaveLength(1);
    const afterFirst = tiles.scanCount;
    document.querySelector("product-info")!.insertAdjacentHTML(
      "beforeend",
      `<div data-saved-items-block data-product-id="22" data-surface="quickview">
        <button type="button" data-saved-items-toggle aria-pressed="false">
          <span data-saved-items-label>Save</span>
        </button>
      </div>`,
    );
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(afterFirst));
    expect(document.querySelector("[data-saved-items-quickview-control]")).toBeNull();
    expect(document.querySelectorAll("quick-add-modal [data-saved-items-toggle]")).toHaveLength(1);
    expect(
      document
        .querySelector("quick-add-modal [data-saved-items-block]")
        ?.getAttribute("data-product-id"),
    ).toBe("22");
    const settled = tiles.scanCount;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(tiles.scanCount).toBe(settled);
    document.body.insertAdjacentHTML("beforeend", "<p>later</p>");
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(settled));
  });

  it("updates accessible names when the source changes or the tile is the link", async () => {
    const { document, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article data-saved-items-product="11">
        <a href="/products/11">Fallback name</a>
        <span data-saved-items-name="Old">Old</span>
      </article>
      <a class="product-card-wrapper" data-saved-items-product="12" href="/products/12">Self link</a>
    `);
    expect(
      document
        .querySelector("[data-saved-items-product='11'] [data-saved-items-toggle]")
        ?.getAttribute("aria-label"),
    ).toBe("Save Old");
    document.querySelector("[data-saved-items-name]")!.removeAttribute("data-saved-items-name");
    document.querySelector("[data-saved-items-product='11'] span")!.textContent = "";
    await vi.waitFor(() =>
      expect(
        document
          .querySelector("[data-saved-items-product='11'] [data-saved-items-toggle]")
          ?.getAttribute("aria-label"),
      ).toBe("Save Fallback name"),
    );
    expect(tiles.diagnostics.unnamed).toBe(0);
    expect(
      document
        .querySelector("[data-saved-items-product='12'] + [data-saved-items-tile-control] [data-saved-items-toggle]")
        ?.getAttribute("aria-label"),
    ).toBe("Save Self link");
  });

  it("scores only matching branches of a grouped surface selector", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <div class="collection">
        <slider-component>
          <div class="product-grid">${dawnTile("11", "Slider")}</div>
        </slider-component>
      </div>
    `);
    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ w: string }>;
    expect(stored[0]?.w).toBe("featured-collection");
  });

  it("drops an evicted guest item from the saved items page", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ data: { nodes: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const { document, window } = await loadPageAndTiles(
      `
      <script type="application/json" data-saved-items-state>${JSON.stringify({
        marketKey: "640264ab53e5",
        signedIn: false,
        items: [],
        count: 0,
        limit: 1,
        savingAvailable: true,
        resolutionFailed: false,
        proxyPath: "/apps/saved-items",
        strings: {
          save: "Save",
          saved: "Saved",
          savedAnnounce: "Item saved",
          removedAnnounce: "Item removed",
          removedOldest: "Removed {product}",
          failed: "Failed",
          saveNamed: "Save {product}",
          removeNamed: "Remove {product} from saved items",
        },
      })}</script>
      ${pageShell()}
      ${dawnTile("11", "One")}
      ${dawnTile("12", "Two")}
    `,
      fetchImpl,
    );
    const buttons = [...document.querySelectorAll("[data-saved-items-toggle]")];
    (buttons[0] as unknown as { click: () => void }).click();
    (buttons[1] as unknown as { click: () => void }).click();
    const page = (
      window as unknown as { SavedItemsPage: { state: { items: Array<{ p: string }> } } }
    ).SavedItemsPage;
    expect(page.state.items.map((item) => item.p)).toEqual(["12"]);
  });
});

describe("fix round 3", () => {
  it("gives a cloned tile its own control, product, and price", async () => {
    const { document, window, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article id="original" data-saved-items-product="11" data-saved-items-name="One">
        <a href="/products/11">One</a>
        <span data-saved-items-price="11.00" data-saved-items-currency="GBP"></span>
      </article>
    `);
    const original = document.querySelector("#original")!;
    const clone = original.cloneNode(true) as typeof original;
    clone.id = "clone";
    clone.setAttribute("data-saved-items-product", "22");
    clone.setAttribute("data-saved-items-name", "Two");
    clone.querySelector("a")!.textContent = "Two";
    clone.querySelector("[data-saved-items-price]")!.setAttribute("data-saved-items-price", "22.00");
    document.body.appendChild(clone);
    await vi.waitFor(() =>
      expect(
        document.querySelector("#clone [data-saved-items-block]")?.getAttribute("data-product-id"),
      ).toBe("22"),
    );
    expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(2);
    expect(original.getAttribute("data-saved-items-owner")).not.toBe(
      document.querySelector("#clone")!.getAttribute("data-saved-items-owner"),
    );
    expect(original.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(1);
    expect(
      document.querySelector("#clone")!.querySelectorAll("[data-saved-items-tile-control]"),
    ).toHaveLength(1);
    (
      original.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    (
      document.querySelector("#clone [data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; pr: unknown }>;
    expect(stored.find((item) => item.p === "11")?.pr).toEqual({
      amount: "11.00",
      currency: "GBP",
    });
    expect(stored.find((item) => item.p === "22")?.pr).toEqual({
      amount: "22.00",
      currency: "GBP",
    });
    expect(tiles.diagnostics.controlsAttached).toBe(2);
  });

  it("keeps an omitted page field and replaces an explicit null", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ data: { nodes: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const loaded = await loadTiles(
      `
      ${stateBlock({
        signedIn: true,
        items: [
          {
            p: "11",
            v: "123",
            t: "2026-12-22T10:00:00.000Z",
            pr: { amount: "19.99", currency: "GBP" },
          } as unknown as { p: string; v: string | null },
        ],
      })}
      <section
        data-saved-items-page
        data-country="GB"
        data-language="EN"
        data-storefront-path="/api/2026-07/graphql.json"
        data-unavailable-items="show"
      >
        <div data-saved-items-page-list></div>
        <div data-saved-items-page-empty hidden></div>
        <template data-saved-items-page-labels></template>
      </section>
    `,
      "https://shop.example/pages/saved",
    );
    loaded.window.fetch = fetchImpl as unknown as typeof loaded.window.fetch;
    loaded.window.eval(readAsset("saved-items-catalog.js"));
    loaded.window.eval(readAsset("saved-items-page-options.js"));
    loaded.window.eval(readAsset("saved-items-page-render.js"));
    loaded.window.eval(readAsset("saved-items-stage.js"));
    loaded.window.eval(readAsset("saved-items-page-ui.js"));
    loaded.window.eval(readAsset("saved-items-page-undo.js"));
    loaded.window.eval(readAsset("saved-items-page-manage.js"));
    const page = (
      loaded.window as unknown as {
        SavedItemsPage: {
          applyConfirmedList: (items: Array<Record<string, unknown>>) => void;
          applyMergedItems: (items: Array<Record<string, unknown>>) => void;
          state: { items: Array<{ p: string; v: string | null; t?: string; pr: unknown }> };
        };
      }
    ).SavedItemsPage;
    page.applyConfirmedList([{ p: "11", v: "123" }]);
    expect(page.state.items[0]).toMatchObject({
      p: "11",
      v: "123",
      t: "2026-12-22T10:00:00.000Z",
      pr: { amount: "19.99", currency: "GBP" },
    });
    page.applyMergedItems([
      { p: "11", v: null, t: "2026-12-22T12:00:00.000Z", pr: null },
    ]);
    expect(page.state.items[0]).toMatchObject({
      p: "11",
      v: null,
      t: "2026-12-22T12:00:00.000Z",
      pr: null,
    });
  });

  it("prefers a descendant name marker and clears a missing quick-view name", async () => {
    const { document, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article data-saved-items-product="11" data-saved-items-name="own">
        <a href="/products/11">Link</a>
        <span data-saved-items-name="marker">marker</span>
      </article>
      <quick-add-modal data-product-id="22" data-saved-items-name="Old">
        <h2>Quick view</h2>
      </quick-add-modal>
    `);
    expect(
      document
        .querySelector("[data-saved-items-product='11'] [data-saved-items-toggle]")
        ?.getAttribute("aria-label"),
    ).toBe("Save marker");
    const modal = document.querySelector("quick-add-modal")!;
    expect(modal.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-label")).toBe(
      "Save Old",
    );
    (
      modal.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    modal.removeAttribute("data-saved-items-name");
    tiles.scan();
    expect(modal.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-label")).toBeNull();
  });

  it("matches a configured surface selector whose attribute value contains a comma", async () => {
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <script type="application/json" data-saved-items-config>${JSON.stringify({
        surfaceRules: [{ value: "rail", selector: '[data-name="rail,1"]' }],
      })}</script>
      <div data-name="rail,1">${dawnTile("11", "Rail")}</div>
    `);
    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ w: string }>;
    expect(stored[0]?.w).toBe("rail");
  });
});

describe("fix round 4", () => {
  function storedItems(window: { localStorage: { getItem: (key: string) => string | null } }) {
    return JSON.parse(window.localStorage.getItem("saved_items_640264ab53e5") || "[]") as Array<{
      p: string;
      pr: unknown;
    }>;
  }

  function clickProduct(
    document: {
      querySelector: (selector: string) => {
        querySelector: (selector: string) => unknown;
      } | null;
    },
    productId: string,
  ) {
    const control = document.querySelector(
      `[data-saved-items-tile-control][data-product-id="${productId}"]`,
    );
    (
      control?.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
  }

  it("keeps a displaced control on a tile that sits inside a link", async () => {
    const { document, window, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <a href="/products/a">
        <div data-saved-items-product="11" data-saved-items-price="12" data-saved-items-currency="USD">A</div>
      </a>
    `);
    const link = document.querySelector("a")!;
    const tile = document.querySelector("[data-saved-items-product='11']")!;
    const control = document.querySelector("[data-saved-items-tile-control]")!;
    expect(link.nextElementSibling).toBe(control);
    expect(tile.contains(control)).toBe(false);
    expect(control.getAttribute("data-product-id")).toBe("11");
    expect(tiles.diagnostics.tilesProcessed).toBe(1);
    expect(tiles.diagnostics.controlsAttached).toBe(1);
    expect(tiles.diagnostics.skipped.unidentified + tiles.diagnostics.skipped.conflict).toBe(0);

    clickProduct(document, "11");
    expect(storedItems(window)).toEqual([
      expect.objectContaining({ p: "11", pr: { amount: "12", currency: "USD" } }),
    ]);

    document.body.insertAdjacentHTML("beforeend", "<p>rescan</p>");
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(1));
    expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(1);
    expect(tiles.diagnostics.controlsAttached).toBe(1);
    clickProduct(document, "11");
    expect(storedItems(window)).toEqual([]);
    clickProduct(document, "11");
    expect(storedItems(window)).toEqual([
      expect.objectContaining({ p: "11", pr: { amount: "12", currency: "USD" } }),
    ]);

    link.remove();
    await vi.waitFor(() =>
      expect(document.querySelector("[data-saved-items-tile-control]")).toBeNull(),
    );
    expect(tiles.diagnostics.controlsAttached).toBe(0);
  });

  it("keeps a nested link tile's control and price on the inner host", async () => {
    const { document, window, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article data-saved-items-product="11" data-saved-items-price="11" data-saved-items-currency="GBP">
        <a href="/products/22" data-saved-items-product="22" data-saved-items-price="22" data-saved-items-currency="GBP">Two</a>
      </article>
    `);
    expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(2);
    expect(
      document.querySelector("[data-saved-items-product='22']")?.nextElementSibling?.getAttribute(
        "data-product-id",
      ),
    ).toBe("22");

    clickProduct(document, "11");
    clickProduct(document, "22");
    const before = storedItems(window);
    expect(before.find((item) => item.p === "11")?.pr).toEqual({
      amount: "11",
      currency: "GBP",
    });
    expect(before.find((item) => item.p === "22")?.pr).toEqual({
      amount: "22",
      currency: "GBP",
    });

    document.body.insertAdjacentHTML("beforeend", "<p>rescan</p>");
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(1));
    expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(2);
    clickProduct(document, "11");
    clickProduct(document, "22");
    expect(storedItems(window)).toEqual([]);
    clickProduct(document, "11");
    clickProduct(document, "22");
    const after = storedItems(window);
    expect(after.find((item) => item.p === "11")?.pr).toEqual({
      amount: "11",
      currency: "GBP",
    });
    expect(after.find((item) => item.p === "22")?.pr).toEqual({
      amount: "22",
      currency: "GBP",
    });

    document.querySelector("a[data-saved-items-product='22']")!.remove();
    await vi.waitFor(() =>
      expect(document.querySelectorAll("[data-saved-items-tile-control]")).toHaveLength(1),
    );
    expect(
      document.querySelector("[data-saved-items-tile-control]")?.getAttribute("data-product-id"),
    ).toBe("11");
    expect(tiles.diagnostics.controlsAttached).toBe(1);
  });
});

describe("fix round 5", () => {
  async function expectRedrawnSlot(
    document: {
      querySelector: (selector: string) => {
        querySelector: (selector: string) => unknown;
        isConnected?: boolean;
      } | null;
      querySelectorAll: (selector: string) => { length: number };
    },
    tiles: {
      scanCount: number;
      diagnostics: { tilesProcessed: number; controlsAttached: number };
    },
  ) {
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(1));
    const slot = document.querySelector("[data-saved-items-heart]");
    const button = slot?.querySelector("[data-saved-items-toggle]") as
      | { isConnected?: boolean }
      | null;
    expect(document.querySelectorAll("[data-saved-items-toggle]")).toHaveLength(1);
    expect(button?.isConnected).toBe(true);
    expect(tiles.diagnostics.tilesProcessed).toBe(1);
    expect(tiles.diagnostics.controlsAttached).toBe(1);
  }

  it("replaces a detached control after a same-product children redraw", async () => {
    const { document, window, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article data-saved-items-product="11"><span data-saved-items-heart></span></article>
    `);
    expect(document.querySelectorAll("[data-saved-items-toggle]")).toHaveLength(1);
    document.querySelector("article")!.innerHTML =
      '<a href="/products/11">New</a><span data-saved-items-heart></span>';
    await expectRedrawnSlot(document, tiles);
    expect(
      document.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-label"),
    ).toBe("Save New");

    document.body.insertAdjacentHTML("beforeend", "<p>rescan</p>");
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(2));
    await expectRedrawnSlot(document, tiles);
    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain('"p":"11"');
  });

  it("replaces a detached control after the slot is swapped for a clone", async () => {
    const { document, window, tiles } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      <article data-saved-items-product="11"><span data-saved-items-heart></span></article>
    `);
    const slot = document.querySelector("[data-saved-items-heart]")!;
    slot.replaceWith(slot.cloneNode(true));
    await expectRedrawnSlot(document, tiles);

    document.body.insertAdjacentHTML("beforeend", "<p>rescan</p>");
    await vi.waitFor(() => expect(tiles.scanCount).toBeGreaterThan(2));
    await expectRedrawnSlot(document, tiles);
    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toContain('"p":"11"');
  });
});

describe("fix round 6", () => {
  async function loadWithStorage(
    html: string,
    seed?: { local?: string; session?: string },
  ) {
    const window = new Window({ url: "https://shop.example/collections/all" });
    const document = window.document;
    document.body.innerHTML = html;
    if (seed?.local) window.localStorage.setItem("saved_items_640264ab53e5", seed.local);
    if (seed?.session) {
      window.sessionStorage.setItem("saved_items_shopper_640264ab53e5", "101");
      window.sessionStorage.setItem(
        "saved_items_confirmed_101_640264ab53e5",
        JSON.stringify({
          customerId: "101",
          marketKey: "640264ab53e5",
          at: Date.now(),
          items: JSON.parse(seed.session),
        }),
      );
    }
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof document }).document = document;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
  window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    window.eval(readAsset("saved-items-tiles-config.js"));
    window.eval(readAsset("saved-items-tiles-dom.js"));
    window.eval(readAsset("saved-items-tiles.js"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { window, document };
  }

  it("applies a pre-existing guest list to tiles on first processing", async () => {
    const { document } = await loadWithStorage(
      `
      ${stateBlock({ signedIn: false, items: [] })}
      ${dawnTile("11", "One")}
    `,
      {
        local: JSON.stringify([
          {
            p: "11",
            v: null,
            t: "2026-12-22T10:00:00.000Z",
            i: null,
            s: "storefront",
            w: "tile",
            pr: null,
          },
        ]),
      },
    );
    expect(document.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("applies a confirmed signed-in list when Liquid is still empty", async () => {
    const { document } = await loadWithStorage(
      `
      ${stateBlock({ signedIn: true, items: [] })}
      ${dawnTile("11", "One")}
    `,
      {
        session: JSON.stringify([{ p: "11", v: null, t: "2026-12-22T10:00:00.000Z", pr: null }]),
      },
    );
    expect(document.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("applies saved state that arrives after tiles are already on the page", async () => {
    const window = new Window({ url: "https://shop.example/collections/all" });
    const document = window.document;
    document.body.innerHTML = dawnTile("11", "One");
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "11",
          v: null,
          t: "2026-12-22T10:00:00.000Z",
          i: null,
          s: "storefront",
          w: "tile",
          pr: null,
        },
      ]),
    );
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof document }).document = document;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
  window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    window.eval(readAsset("saved-items-tiles-config.js"));
    window.eval(readAsset("saved-items-tiles-dom.js"));
    window.eval(readAsset("saved-items-tiles.js"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(document.querySelector("[data-saved-items-toggle]")).toBeNull();
    document.body.insertAdjacentHTML("afterbegin", stateBlock({ signedIn: false, items: [] }));
    await vi.waitFor(() =>
      expect(document.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
  });

  it("re-reads guest storage when a listing page is restored", async () => {
    const { document, window } = await loadWithStorage(`
      ${stateBlock({ signedIn: false, items: [] })}
      ${dawnTile("11", "One")}
    `);
    expect(document.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-pressed")).toBe(
      "false",
    );
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([
        {
          p: "11",
          v: null,
          t: "2026-12-22T10:00:00.000Z",
          i: null,
          s: "storefront",
          w: "tile",
          pr: null,
        },
      ]),
    );
    window.dispatchEvent(new window.Event("pageshow"));
    expect(document.querySelector("[data-saved-items-toggle]")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});

describe("fix round 7", () => {
  const market = "640264ab53e5";
  const overlayItem = {
    p: "11",
    v: null,
    t: "2026-12-22T10:00:00.000Z",
    pr: { amount: "19.99", currency: "GBP" },
  };

  function overlayHtml(options: {
    signedIn: boolean;
    items: Array<{ p: string; v: string | null }>;
    customerId?: string | null;
  }) {
    return `
      ${stateBlock(options)}
      <span data-saved-items-count></span>
      ${dawnTile("11", "One")}
      ${dawnTile("12", "Two")}
      ${dawnTile("22", "Twenty-two")}
    `;
  }

  function seedOverlay(
    window: Window,
    customerId: string,
    items: Array<Record<string, unknown>>,
  ) {
    window.sessionStorage.setItem(`saved_items_shopper_${market}`, customerId);
    window.sessionStorage.setItem(
      `saved_items_confirmed_${customerId}_${market}`,
      JSON.stringify({
        customerId,
        marketKey: market,
        at: Date.now(),
        items,
      }),
    );
  }

  function copySession(from: Window, to: Window) {
    for (let i = 0; i < from.sessionStorage.length; i += 1) {
      const key = from.sessionStorage.key(i);
      if (!key) continue;
      to.sessionStorage.setItem(key, from.sessionStorage.getItem(key) || "");
    }
  }

  async function loadShopper(html: string, previous?: Window) {
    const window = new Window({ url: "https://shop.example/collections/all" });
    const document = window.document;
    document.body.innerHTML = html;
    if (previous) copySession(previous, window);
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof document }).document = document;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
  window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    window.eval(readAsset("saved-items-tiles-config.js"));
    window.eval(readAsset("saved-items-tiles-dom.js"));
    window.eval(readAsset("saved-items-tiles.js"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { window, document };
  }

  function membership(document: Window["document"]) {
    const pressed = (id: string) =>
      document
        .querySelector(`#CardLink-template--1__grid-${id}`)
        ?.closest(".product-card-wrapper")
        ?.querySelector("[data-saved-items-toggle]")
        ?.getAttribute("aria-pressed");
    return {
      eleven: pressed("11"),
      twelve: pressed("12"),
      twentyTwo: pressed("22"),
      count: document.querySelector("[data-saved-items-count]")?.textContent,
    };
  }

  it("keeps a pending confirmation on one shopper across an account switch", async () => {
    const seed = new Window({ url: "https://shop.example/collections/all" });
    seedOverlay(seed, "101", [overlayItem]);
    const first = await loadShopper(
      overlayHtml({ signedIn: true, items: [], customerId: "101" }),
      seed,
    );
    expect(membership(first.document)).toEqual({
      eleven: "true",
      twelve: "false",
      twentyTwo: "false",
      count: "1",
    });

    const switched = await loadShopper(
      overlayHtml({
        signedIn: true,
        items: [{ p: "22", v: null }],
        customerId: "202",
      }),
      first.window,
    );
    expect(membership(switched.document)).toEqual({
      eleven: "false",
      twelve: "false",
      twentyTwo: "true",
      count: "1",
    });
    expect(
      switched.window.sessionStorage.getItem(`saved_items_confirmed_101_${market}`),
    ).toBeNull();

    const signedOut = await loadShopper(
      overlayHtml({ signedIn: false, items: [] }),
      switched.window,
    );
    expect(membership(signedOut.document)).toEqual({
      eleven: "false",
      twelve: "false",
      twentyTwo: "false",
      count: "0",
    });
  });

  it("retires a caught-up confirmation and then shows a newer rendered list", async () => {
    const seed = new Window({ url: "https://shop.example/collections/all" });
    seedOverlay(seed, "101", [overlayItem]);
    const lagging = await loadShopper(
      overlayHtml({ signedIn: true, items: [], customerId: "101" }),
      seed,
    );
    expect(membership(lagging.document)).toEqual({
      eleven: "true",
      twelve: "false",
      twentyTwo: "false",
      count: "1",
    });

    const caughtUp = await loadShopper(
      overlayHtml({
        signedIn: true,
        items: [{ p: "11", v: null }],
        customerId: "101",
      }),
      lagging.window,
    );
    expect(membership(caughtUp.document)).toEqual({
      eleven: "true",
      twelve: "false",
      twentyTwo: "false",
      count: "1",
    });
    expect(
      caughtUp.window.sessionStorage.getItem(`saved_items_confirmed_101_${market}`),
    ).toBeNull();

    const newer = await loadShopper(
      overlayHtml({
        signedIn: true,
        items: [
          { p: "11", v: null },
          { p: "12", v: null },
        ],
        customerId: "101",
      }),
      caughtUp.window,
    );
    expect(membership(newer.document)).toEqual({
      eleven: "true",
      twelve: "true",
      twentyTwo: "false",
      count: "2",
    });
  });

  it("sends remove when a restored pressed control is clicked", async () => {
    const window = new Window({ url: "https://shop.example/collections/all" });
    const document = window.document;
    document.body.innerHTML = overlayHtml({
      signedIn: true,
      items: [],
      customerId: "101",
    });
    seedOverlay(window, "101", [overlayItem]);
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof document }).document = document;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
  window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    window.eval(readAsset("saved-items-tiles-config.js"));
    window.eval(readAsset("saved-items-tiles-dom.js"));
    window.eval(readAsset("saved-items-tiles.js"));
    await new Promise((resolve) => setTimeout(resolve, 40));

    const fetches: FetchCall[] = [];
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      fetches.push({
        url: String(input),
        method: init?.method || "GET",
        body: String(init?.body || ""),
      });
      return new Response(JSON.stringify({ items: [], count: 0, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof window.fetch;

    const button = document.querySelector(
      ".product-card-wrapper [data-saved-items-toggle]",
    ) as unknown as { click: () => void; getAttribute: (name: string) => string | null };
    expect(button.getAttribute("aria-pressed")).toBe("true");
    const pageshow = new window.Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    window.dispatchEvent(pageshow);
    expect(
      document
        .querySelector(".product-card-wrapper [data-saved-items-toggle]")
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    (
      document.querySelector(
        ".product-card-wrapper [data-saved-items-toggle]",
      ) as unknown as { click: () => void }
    ).click();
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    expect(fetches[0]?.url).toContain("/remove");
    expect(JSON.parse(fetches[0]!.body)).toMatchObject({ productId: "11" });
  });

  it("reads custom markers and a 40px footprint after scripts evaluate first", async () => {
    const window = new Window({ url: "https://shop.example/collections/all" });
    const document = window.document;
    document.body.innerHTML = "";
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof document }).document = document;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
  window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    window.eval(readAsset("saved-items-tiles-config.js"));
    window.eval(readAsset("saved-items-tiles-dom.js"));
    window.eval(readAsset("saved-items-tiles.js"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(document.querySelector("[data-saved-items-toggle]")).toBeNull();

    document.body.innerHTML = `
      ${stateBlock({ signedIn: true, items: [{ p: "11", v: null }], customerId: "101" })}
      <script type="application/json" data-saved-items-config>${JSON.stringify({
        tileContainerSelector: ".wish-tile",
        countMarkerSelector: "[data-count-here]",
        heartFootprintWidth: 40,
        heartFootprintHeight: 40,
      })}</script>
      <span data-count-here></span>
      <article class="wish-tile" data-saved-items-product="11">
        <span data-saved-items-name>One</span>
        <span data-saved-items-heart></span>
      </article>
    `;
    await vi.waitFor(() =>
      expect(document.querySelector(".wish-tile [data-saved-items-toggle]")).toBeTruthy(),
    );
    expect(document.querySelector("[data-count-here]")?.textContent).toBe("1");
    expect(document.documentElement.style.getPropertyValue("--saved-items-heart-width")).toBe(
      "40px",
    );
    expect(document.documentElement.style.getPropertyValue("--saved-items-heart-height")).toBe(
      "40px",
    );
    expect(
      (window as unknown as { SavedItemsTiles: { countSelector: string } }).SavedItemsTiles
        .countSelector,
    ).toBe("[data-count-here]");
  });
});

describe("fix round 8", () => {
  it("retires a pending addition after a superset catch-up and does not resurrect it", async () => {
    const market = "640264ab53e5";
    const seed = new Window({ url: "https://shop.example/collections/all" });
    seed.sessionStorage.setItem(`saved_items_shopper_${market}`, "101");
    seed.sessionStorage.setItem(
      `saved_items_confirmed_101_${market}`,
      JSON.stringify({
        customerId: "101",
        marketKey: market,
        at: Date.now(),
        additions: [{ p: "11", v: null, t: "2026-12-22T10:00:00.000Z", pr: null }],
        held: [{ p: "11", v: null, t: "2026-12-22T10:00:00.000Z", pr: null }],
      }),
    );

    async function load(html: string, previous: Window) {
      const window = new Window({ url: "https://shop.example/collections/all" });
      window.document.body.innerHTML = html;
      for (let i = 0; i < previous.sessionStorage.length; i += 1) {
        const key = previous.sessionStorage.key(i);
        if (key) window.sessionStorage.setItem(key, previous.sessionStorage.getItem(key) || "");
      }
      (globalThis as unknown as { window: Window }).window = window;
      (globalThis as unknown as { document: typeof window.document }).document = window.document;
      delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
      require("../extensions/saved-items/assets/saved-items.js");
      window.eval(readAsset("saved-items-form.js"));
      window.eval(readAsset("saved-items-confirm.js"));
      window.eval(readAsset("saved-items-ui-core.js"));
      window.eval(readAsset("saved-items-ui.js"));
      window.eval(readAsset("saved-items-tiles-config.js"));
      window.eval(readAsset("saved-items-tiles-dom.js"));
      window.eval(readAsset("saved-items-tiles.js"));
      await new Promise((resolve) => setTimeout(resolve, 40));
      return window;
    }

    function shown(window: Window) {
      const pressed = (id: string) =>
        window.document
          .querySelector(`#CardLink-template--1__grid-${id}`)
          ?.closest(".product-card-wrapper")
          ?.querySelector("[data-saved-items-toggle]")
          ?.getAttribute("aria-pressed");
      return {
        eleven: pressed("11"),
        twentyTwo: pressed("22"),
        count: window.document.querySelector("[data-saved-items-count]")?.textContent,
      };
    }

    const html = (items: Array<{ p: string; v: string | null }>) => `
      ${stateBlock({ signedIn: true, items, customerId: "101" })}
      <span data-saved-items-count></span>
      ${dawnTile("11", "One")}
      ${dawnTile("22", "Twenty-two")}
    `;

    const lagging = await load(html([]), seed);
    expect(shown(lagging)).toEqual({ eleven: "true", twentyTwo: "false", count: "1" });

    const superset = await load(
      html([
        { p: "11", v: null },
        { p: "22", v: null },
      ]),
      lagging,
    );
    expect(shown(superset)).toEqual({ eleven: "true", twentyTwo: "true", count: "2" });

    const removedElsewhere = await load(html([{ p: "22", v: null }]), superset);
    expect(shown(removedElsewhere)).toEqual({
      eleven: "false",
      twentyTwo: "true",
      count: "1",
    });
  });
});

describe("fix round 9", () => {
  const market = "640264ab53e5";

  async function loadListing(
    html: string,
    previous?: Window,
    extras?: { merge?: boolean; local?: string; now?: () => number },
  ) {
    const window = new Window({ url: "https://shop.example/collections/all" });
    window.document.body.innerHTML = html;
    if (previous) {
      for (let i = 0; i < previous.sessionStorage.length; i += 1) {
        const key = previous.sessionStorage.key(i);
        if (key) window.sessionStorage.setItem(key, previous.sessionStorage.getItem(key) || "");
      }
    }
    if (extras?.local) window.localStorage.setItem(`saved_items_${market}`, extras.local);
    if (extras?.now) {
      const clock = extras.now;
      window.Date.now = () => clock();
    }
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document = window.document;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
    window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    window.eval(readAsset("saved-items-tiles-config.js"));
    window.eval(readAsset("saved-items-tiles-dom.js"));
    window.eval(readAsset("saved-items-tiles.js"));
    if (extras?.merge) window.eval(readAsset("saved-items-merge.js"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    return window;
  }

  function shown(window: Window) {
    const pressed = (id: string) =>
      window.document
        .querySelector(`#CardLink-template--1__grid-${id}`)
        ?.closest(".product-card-wrapper")
        ?.querySelector("[data-saved-items-toggle]")
        ?.getAttribute("aria-pressed");
    return {
      eleven: pressed("11"),
      twentyTwo: pressed("22"),
      count: window.document.querySelector("[data-saved-items-count]")?.textContent,
    };
  }

  function listingHtml(
    items: Array<{ p: string; v: string | null }>,
    extras: { signedIn?: boolean; limit?: number } = {},
  ) {
    const signedIn = extras.signedIn !== false;
    return `
      <script type="application/json" data-saved-items-state>${JSON.stringify({
        marketKey: market,
        signedIn,
        customerId: signedIn ? "101" : null,
        items,
        count: items.length,
        limit: extras.limit ?? 250,
        savingAvailable: true,
        resolutionFailed: false,
        proxyPath: "/apps/saved-items",
        strings: {
          save: "Save",
          saved: "Saved",
          savedAnnounce: "Item saved",
          removedAnnounce: "Item removed",
          removedOldest: "Removed {product}",
          failed: "Failed",
          merged: "Your saved items were merged.",
          mergeNotKept: "Some items were not kept because the list is full: {products}.",
          mergeInvalid: "Some items could not be merged: {products}.",
          saveNamed: "Save {product}",
          removeNamed: "Remove {product} from saved items",
        },
      })}</script>
      <span data-saved-items-count></span>
      ${dawnTile("11", "One")}
      ${dawnTile("22", "Twenty-two")}
    `;
  }

  function clickTile(window: Window, productId: string) {
    (
      window.document
        .querySelector(`#CardLink-template--1__grid-${productId}`)
        ?.closest(".product-card-wrapper")
        ?.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
  }

  it("does not treat a response-only ID as pending membership", async () => {
    const listing = await loadListing(
      listingHtml([
        {
          p: "22",
          v: null,
          t: "2026-01-01T00:00:00.000Z",
          pr: { amount: "29.00", currency: "GBP" },
        } as unknown as { p: string; v: string | null },
      ]),
    );
    listing.fetch = (async () =>
      new Response(
        JSON.stringify({
          items: [
            { p: "22", v: null },
            { p: "11", v: null },
            { p: "33", v: null },
          ],
          count: 3,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof listing.fetch;
    clickTile(listing, "11");
    await vi.waitFor(() =>
      expect(listing.sessionStorage.getItem(`saved_items_confirmed_101_${market}`)).toBeTruthy(),
    );

    const namedFirst = await loadListing(listingHtml([{ p: "11", v: null }]), listing);
    expect(shown(namedFirst)).toEqual({ eleven: "true", twentyTwo: "false", count: "1" });

    const empty = await loadListing(listingHtml([]), namedFirst);
    expect(shown(empty)).toEqual({ eleven: "false", twentyTwo: "false", count: "0" });

    const responseOnly = await loadListing(listingHtml([]));
    responseOnly.fetch = (async () =>
      new Response(
        JSON.stringify({
          items: [
            { p: "11", v: null },
            { p: "22", v: null },
          ],
          count: 2,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof responseOnly.fetch;
    clickTile(responseOnly, "11");
    await vi.waitFor(() =>
      expect(
        responseOnly.sessionStorage.getItem(`saved_items_confirmed_101_${market}`),
      ).toBeTruthy(),
    );
    const afterFirst = await loadListing(listingHtml([{ p: "11", v: null }]), responseOnly);
    expect(shown(afterFirst)).toEqual({ eleven: "true", twentyTwo: "false", count: "1" });
    const afterEmpty = await loadListing(listingHtml([]), afterFirst);
    expect(shown(afterEmpty)).toEqual({ eleven: "false", twentyTwo: "false", count: "0" });
  });

  it("retires a confirmed limit eviction across documents", async () => {
    const first = await loadListing(listingHtml([], { limit: 1 }));
    first.fetch = (async () =>
      new Response(JSON.stringify({ items: [{ p: "11", v: null }], count: 1, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof first.fetch;
    clickTile(first, "11");
    await vi.waitFor(() =>
      expect(first.sessionStorage.getItem(`saved_items_confirmed_101_${market}`)).toBeTruthy(),
    );

    const second = await loadListing(listingHtml([], { limit: 1 }), first);
    second.fetch = (async () =>
      new Response(
        JSON.stringify({
          items: [{ p: "22", v: null }],
          count: 1,
          removed: { p: "11", v: null },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof second.fetch;
    clickTile(second, "22");
    await vi.waitFor(() => {
      const pending = JSON.parse(
        second.sessionStorage.getItem(`saved_items_confirmed_101_${market}`) || "{}",
      ) as { additions?: Array<{ p: string }> };
      expect(pending.additions?.map((item) => item.p)).toEqual(["22"]);
    });
    expect(shown(second)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" });

    const lagging = await loadListing(listingHtml([], { limit: 1 }), second);
    expect(shown(lagging)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" });
  });

  it("keeps merged guest items on a lagging signed-in render", async () => {
    const guest = JSON.stringify([
      {
        p: "11",
        v: null,
        t: "2026-12-22T12:00:00.000Z",
        i: null,
        s: "storefront",
        w: "tile",
        pr: null,
      },
    ]);
    const signedIn = await loadListing(listingHtml([]), undefined, { local: guest });
    signedIn.fetch = (async (input: unknown) => {
      if (String(input).includes("/merge")) {
        return new Response(
          JSON.stringify({
            items: [
              { p: "11", v: null, t: "2026-12-22T12:00:00.000Z", pr: null },
              { p: "22", v: null, t: "2026-12-22T11:00:00.000Z", pr: null },
            ],
            count: 2,
            notKept: [],
            added: [{ p: "11", v: null, t: "2026-12-22T12:00:00.000Z", pr: null }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error("unexpected fetch");
    }) as unknown as typeof signedIn.fetch;
    signedIn.eval(readAsset("saved-items-merge.js"));
    await vi.waitFor(() => expect(signedIn.localStorage.getItem(`saved_items_${market}`)).toBeNull());
    expect(shown(signedIn).eleven).toBe("true");

    const lagging = await loadListing(listingHtml([]), signedIn);
    expect(shown(lagging)).toEqual({ eleven: "true", twentyTwo: "false", count: "1" });

    const caughtUp = await loadListing(listingHtml([{ p: "11", v: null }]), lagging);
    expect(shown(caughtUp)).toEqual({ eleven: "true", twentyTwo: "false", count: "1" });
    expect(caughtUp.sessionStorage.getItem(`saved_items_confirmed_101_${market}`)).toBeNull();
  });

  it("keeps each pending addition on its own two-minute lifetime", async () => {
    let now = 1_000_000;
    const clock = () => now;
    const first = await loadListing(listingHtml([]), undefined, { now: clock });
    first.fetch = (async () =>
      new Response(JSON.stringify({ items: [{ p: "11", v: null }], count: 1, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof first.fetch;
    clickTile(first, "11");
    await vi.waitFor(() =>
      expect(first.sessionStorage.getItem(`saved_items_confirmed_101_${market}`)).toBeTruthy(),
    );

    now += 90_000;
    const second = await loadListing(listingHtml([]), first, { now: clock });
    second.fetch = (async () =>
      new Response(
        JSON.stringify({
          items: [
            { p: "11", v: null },
            { p: "22", v: null },
          ],
          count: 2,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof second.fetch;
    clickTile(second, "22");
    await vi.waitFor(() => {
      const pending = JSON.parse(
        second.sessionStorage.getItem(`saved_items_confirmed_101_${market}`) || "{}",
      ) as { additions?: Array<{ p: string }> };
      expect(pending.additions?.map((item) => item.p)).toEqual(["11", "22"]);
    });

    now += 40_000;
    const later = await loadListing(listingHtml([]), second, { now: clock });
    expect(shown(later)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" });
  });
});

describe("fix round 10", () => {
  const market = "640264ab53e5";

  async function loadListing(
    html: string,
    previous?: Window,
    extras?: { local?: string; now?: () => number },
  ) {
    const window = new Window({ url: "https://shop.example/collections/all" });
    window.document.body.innerHTML = html;
    if (previous) {
      for (let i = 0; i < previous.sessionStorage.length; i += 1) {
        const key = previous.sessionStorage.key(i);
        if (key) window.sessionStorage.setItem(key, previous.sessionStorage.getItem(key) || "");
      }
    }
    if (extras?.local) window.localStorage.setItem(`saved_items_${market}`, extras.local);
    if (extras?.now) window.Date.now = extras.now;
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof window.document }).document = window.document;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(readAsset("saved-items-form.js"));
    window.eval(readAsset("saved-items-confirm.js"));
    window.eval(readAsset("saved-items-ui-core.js"));
    window.eval(readAsset("saved-items-ui.js"));
    window.eval(readAsset("saved-items-tiles-config.js"));
    window.eval(readAsset("saved-items-tiles-dom.js"));
    window.eval(readAsset("saved-items-tiles.js"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    return window;
  }

  function shown(window: Window) {
    const pressed = (id: string) =>
      window.document
        .querySelector(`#CardLink-template--1__grid-${id}`)
        ?.closest(".product-card-wrapper")
        ?.querySelector("[data-saved-items-toggle]")
        ?.getAttribute("aria-pressed");
    return {
      eleven: pressed("11"),
      twentyTwo: pressed("22"),
      count: window.document.querySelector("[data-saved-items-count]")?.textContent,
    };
  }

  function listingHtml(items: Array<{ p: string; v: string | null }>) {
    return `
      ${stateBlock({ signedIn: true, items, customerId: "101" })}
      <span data-saved-items-count></span>
      ${dawnTile("11", "One", `<span data-saved-items-price="19.99" data-saved-items-currency="GBP">£19.99</span>`)}
      ${dawnTile("22", "Twenty-two", `<span data-saved-items-price="29.00" data-saved-items-currency="GBP">£29.00</span>`)}
    `;
  }

  function clickTile(window: Window, productId: string) {
    (
      window.document
        .querySelector(`#CardLink-template--1__grid-${productId}`)
        ?.closest(".product-card-wrapper")
        ?.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
    ).click();
  }

  async function waitPending(window: Window, ids: string[]) {
    await vi.waitFor(() => {
      const pending = JSON.parse(
        window.sessionStorage.getItem(`saved_items_confirmed_101_${market}`) || "{}",
      ) as { additions?: Array<{ p: string }> };
      expect(pending.additions?.map((item) => item.p)).toEqual(ids);
    });
  }

  it("does not let held metadata restore a product omitted by a newer render", async () => {
    const listing = await loadListing(listingHtml([{ p: "22", v: null }]));
    listing.fetch = (async () =>
      new Response(
        JSON.stringify({
          items: [
            { p: "22", v: null },
            { p: "11", v: null },
          ],
          count: 2,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof listing.fetch;
    clickTile(listing, "11");
    await waitPending(listing, ["11"]);

    const lagging = await loadListing(listingHtml([]), listing);
    expect(shown(lagging)).toEqual({ eleven: "true", twentyTwo: "false", count: "1" });

    const newer = await loadListing(listingHtml([{ p: "11", v: null }]), lagging);
    expect(shown(newer)).toEqual({ eleven: "true", twentyTwo: "false", count: "1" });

    const start = await loadListing(listingHtml([{ p: "11", v: null }]));
    start.fetch = (async () =>
      new Response(
        JSON.stringify({
          items: [{ p: "22", v: null }],
          count: 1,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof start.fetch;
    clickTile(start, "11");
    await vi.waitFor(() =>
      expect(shown(start)).toEqual({ eleven: "false", twentyTwo: "false", count: "0" }),
    );

    start.fetch = (async () =>
      new Response(
        JSON.stringify({
          items: [
            { p: "22", v: null },
            { p: "11", v: null },
          ],
          count: 2,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof start.fetch;
    clickTile(start, "11");
    await waitPending(start, ["11"]);
    const afterResave = await loadListing(listingHtml([{ p: "11", v: null }]), start);
    expect(shown(afterResave)).toEqual({ eleven: "true", twentyTwo: "false", count: "1" });
  });

  it("shows lagging-empty additions with held metadata and ignores a held-only product", async () => {
    const listing = await loadListing(listingHtml([]));
    listing.fetch = (async (_input: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { productId?: string };
      const items =
        body.productId === "22"
          ? [
              { p: "11", v: null },
              { p: "22", v: null },
            ]
          : [{ p: "11", v: null }];
      return new Response(JSON.stringify({ items, count: items.length, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof listing.fetch;
    clickTile(listing, "11");
    await waitPending(listing, ["11"]);
    const firstPending = JSON.parse(
      listing.sessionStorage.getItem(`saved_items_confirmed_101_${market}`) || "{}",
    ) as { additions?: Array<{ p: string; t?: string; pr?: { amount: string } }> };
    const capturedEleven = firstPending.additions?.find((item) => item.p === "11");
    expect(capturedEleven?.t).toBeTruthy();
    expect(capturedEleven?.pr?.amount).toBe("19.99");
    clickTile(listing, "22");
    await waitPending(listing, ["11", "22"]);
    const secondPending = JSON.parse(
      listing.sessionStorage.getItem(`saved_items_confirmed_101_${market}`) || "{}",
    ) as { additions?: Array<{ p: string; t?: string; pr?: { amount: string } }> };
    const capturedTwentyTwo = secondPending.additions?.find((item) => item.p === "22");
    expect(capturedTwentyTwo?.t).toBeTruthy();
    expect(capturedTwentyTwo?.pr?.amount).toBe("29.00");
    const lagging = await loadListing(listingHtml([]), listing);
    expect(shown(lagging)).toEqual({ eleven: "true", twentyTwo: "true", count: "2" });
    const pending = JSON.parse(
      lagging.sessionStorage.getItem(`saved_items_confirmed_101_${market}`) || "{}",
    ) as { additions?: Array<{ p: string; t?: string; pr?: { amount: string } }> };
    expect(pending.additions?.find((item) => item.p === "11")?.t).toBe(capturedEleven?.t);
    expect(pending.additions?.find((item) => item.p === "22")?.t).toBe(capturedTwentyTwo?.t);
    expect(pending.additions?.find((item) => item.p === "11")?.pr?.amount).toBe("19.99");
    expect(pending.additions?.find((item) => item.p === "22")?.pr?.amount).toBe("29.00");

    const heldOnly = await loadListing(listingHtml([{ p: "22", v: null }]));
    heldOnly.fetch = (async (_input: unknown) => {
      const path = String(_input);
      if (path.includes("/remove")) {
        return new Response(JSON.stringify({ items: [], count: 0, removed: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          items: [
            { p: "22", v: null },
            { p: "11", v: null },
          ],
          count: 2,
          removed: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof heldOnly.fetch;
    clickTile(heldOnly, "11");
    await waitPending(heldOnly, ["11"]);
    clickTile(heldOnly, "11");
    await vi.waitFor(() =>
      expect(shown(heldOnly)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" }),
    );
    const empty = await loadListing(listingHtml([]), heldOnly);
    expect(shown(empty)).toEqual({ eleven: "false", twentyTwo: "false", count: "0" });
  });

  it("does not renew an expired confirmation when a later save copies metadata", async () => {
    let now = 1_000_000;
    const clock = () => now;
    const listing = await loadListing(listingHtml([]), undefined, { now: clock });
    listing.fetch = (async (_input: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { productId?: string };
      const items =
        body.productId === "22"
          ? [
              { p: "11", v: null },
              { p: "22", v: null },
            ]
          : [{ p: "11", v: null }];
      return new Response(JSON.stringify({ items, count: items.length, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof listing.fetch;
    clickTile(listing, "11");
    await waitPending(listing, ["11"]);
    now += 130_000;
    clickTile(listing, "22");
    await waitPending(listing, ["22"]);
    now += 1_000;
    const empty = await loadListing(listingHtml([]), listing, { now: clock });
    expect(shown(empty)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" });
  });

  it("records only merge-added guest products beside an account-won overlap", async () => {
    const guest = JSON.stringify([
      {
        p: "11",
        v: null,
        t: "2025-12-20T00:00:00.000Z",
        i: null,
        s: "storefront",
        w: "tile",
        pr: null,
      },
      {
        p: "33",
        v: null,
        t: "2026-12-22T12:00:00.000Z",
        i: null,
        s: "storefront",
        w: "tile",
        pr: null,
      },
    ]);
    const overlap = await loadListing(
      listingHtml([{ p: "11", v: null }, { p: "22", v: null }]),
      undefined,
      { local: guest },
    );
    overlap.fetch = (async (input: unknown) => {
      if (String(input).includes("/merge")) {
        return new Response(
          JSON.stringify({
            items: [
              { p: "33", v: null, t: "2026-12-22T12:00:00.000Z", pr: null },
              { p: "11", v: null, t: "2026-01-01T00:00:00.000Z", pr: null },
              { p: "22", v: null, t: "2026-12-22T11:00:00.000Z", pr: null },
            ],
            count: 3,
            notKept: [],
            added: [{ p: "33", v: null, t: "2026-12-22T12:00:00.000Z", pr: null }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error("unexpected fetch");
    }) as unknown as typeof overlap.fetch;
    overlap.eval(readAsset("saved-items-merge.js"));
    await waitPending(overlap, ["33"]);
    expect(overlap.localStorage.getItem(`saved_items_${market}`)).toBeNull();
    const overlapLag = await loadListing(listingHtml([]), overlap);
    expect(shown(overlapLag)).toEqual({ eleven: "false", twentyTwo: "false", count: "1" });
  });

  it("retires a pending product a merge drops at the limit", async () => {
    const pending = await loadListing(listingHtml([]));
    pending.fetch = (async () =>
      new Response(JSON.stringify({ items: [{ p: "11", v: null }], count: 1, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof pending.fetch;
    clickTile(pending, "11");
    await waitPending(pending, ["11"]);

    const guestDrop = JSON.stringify([
      {
        p: "22",
        v: null,
        t: "2026-12-22T12:00:00.000Z",
        i: null,
        s: "storefront",
        w: "tile",
        pr: null,
      },
    ]);
    const merged = await loadListing(listingHtml([]), pending, { local: guestDrop });
    merged.fetch = (async (input: unknown) => {
      if (String(input).includes("/merge")) {
        return new Response(
          JSON.stringify({
            items: [{ p: "22", v: null, t: "2026-12-22T12:00:00.000Z", pr: null }],
            count: 1,
            notKept: [{ p: "11", v: null, reason: "limit" }],
            added: [{ p: "22", v: null, t: "2026-12-22T12:00:00.000Z", pr: null }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error("unexpected fetch");
    }) as unknown as typeof merged.fetch;
    merged.eval(readAsset("saved-items-merge.js"));
    await waitPending(merged, ["22"]);
    expect(shown(merged)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" });
    const dropLag = await loadListing(listingHtml([]), merged);
    expect(shown(dropLag)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" });
  });

  it("keeps the first save on its original lifetime across one document and a navigation", async () => {
    let now = 1_000_000;
    const clock = () => now;
    const listing = await loadListing(listingHtml([]), undefined, { now: clock });
    listing.fetch = (async (_input: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { productId?: string };
      const items =
        body.productId === "22"
          ? [
              { p: "11", v: null },
              { p: "22", v: null },
            ]
          : [{ p: "11", v: null }];
      return new Response(JSON.stringify({ items, count: items.length, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof listing.fetch;
    clickTile(listing, "11");
    await waitPending(listing, ["11"]);
    now += 90_000;
    clickTile(listing, "22");
    await waitPending(listing, ["11", "22"]);
    now += 40_000;
    const sameDocument = await loadListing(listingHtml([]), listing, { now: clock });
    expect(shown(sameDocument)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" });

    now = 1_000_000;
    const first = await loadListing(listingHtml([]), undefined, { now: clock });
    first.fetch = listing.fetch;
    clickTile(first, "11");
    await waitPending(first, ["11"]);
    now += 90_000;
    const second = await loadListing(listingHtml([]), first, { now: clock });
    second.fetch = listing.fetch;
    clickTile(second, "22");
    await waitPending(second, ["11", "22"]);
    now += 40_000;
    const across = await loadListing(listingHtml([]), second, { now: clock });
    expect(shown(across)).toEqual({ eleven: "false", twentyTwo: "true", count: "1" });
  });
});

