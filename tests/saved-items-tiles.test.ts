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
}) {
  return `<script type="application/json" data-saved-items-state>${JSON.stringify({
    marketKey: "640264ab53e5",
    signedIn: options.signedIn,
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
  window.eval(readAsset("saved-items-ui-core.js"));
  window.eval(readAsset("saved-items-ui.js"));
  window.eval(readAsset("saved-items-tiles-config.js"));
  window.eval(readAsset("saved-items-tiles.js"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  return {
    window,
    document,
    tiles: (
      window as unknown as {
        SavedItemsTiles: {
          scanCount: number;
          diagnostics: {
            tilesProcessed: number;
            controlsAttached: number;
            skipped: { unidentified: number; conflict: number };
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
    const { document, window } = await loadTiles(`
      ${stateBlock({ signedIn: false, items: [] })}
      ${dawnTile("11", "One")}
      <quick-add-modal>
        <product-info data-product-id="22">
          <form data-type="add-to-cart-form">
            <input type="hidden" name="id" value="99" />
            <input type="hidden" name="product-id" value="22" />
          </form>
        </product-info>
      </quick-add-modal>
    `);
    window.fetch = (async () => {
      throw new Error("proxy should not be called");
    }) as unknown as typeof window.fetch;
    const other = document.querySelector("#product-form [name='id']");
    void other;
    const tileVariant = document.querySelector(".product-card-wrapper input");
    void tileVariant;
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
    `);
    expect(document.querySelector("[data-saved-items-count]")?.textContent).toBe("2");
    window.fetch = (async () =>
      new Response(JSON.stringify({ items: [{ p: "11", v: null }, { p: "99", v: null }, { p: "12", v: null }], count: 3, removed: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof window.fetch;
    (
      document.querySelector("[data-saved-items-toggle]") as unknown as { click: () => void }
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
      "saved-items-ui-core.js",
      "saved-items-ui.js",
      "saved-items-merge.js",
      "saved-items-tiles-config.js",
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
  });
});
