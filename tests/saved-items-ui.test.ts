import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { Liquid } from "liquidjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

type FetchCall = {
  url: string;
  method: string;
  body: string;
};

type DomElement = {
  id?: string;
  value?: string;
  textContent?: string | null;
  disabled?: boolean;
  click: () => void;
  dispatchEvent: (event: unknown) => boolean;
  getAttribute: (name: string) => string | null;
};

function loadPage(html: string) {
  const window = new Window({ url: "https://shop.example/products/demo" });
  const document = window.document;
  document.body.innerHTML = html;
  (globalThis as unknown as { window: Window }).window = window;
  (globalThis as unknown as { document: typeof document }).document = document;

  delete require.cache[
    require.resolve("../extensions/saved-items/assets/saved-items.js")
  ];
  require("../extensions/saved-items/assets/saved-items.js");
  window.eval(
    readFileSync(
      join(root, "extensions/saved-items/assets/saved-items-confirm.js"),
      "utf8",
    ),
  );
  window.eval(
    readFileSync(
      join(root, "extensions/saved-items/assets/saved-items-ui-core.js"),
      "utf8",
    ),
  );
  const uiSource = readFileSync(
    join(root, "extensions/saved-items/assets/saved-items-ui.js"),
    "utf8",
  );
  window.eval(uiSource);
  return {
    window,
    document,
    api: (window as unknown as { SavedItems: Record<string, unknown> }).SavedItems,
    ui: (
      window as unknown as {
        SavedItemsUI: {
          selectedVariantId: (node: DomElement) => string | null;
          renderAll: (state: unknown, storage: unknown) => void;
        };
      }
    ).SavedItemsUI,
  };
}

async function renderedPriceScript() {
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
    join(root, "extensions/saved-items/blocks/save-item.liquid"),
    "utf8",
  ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, "");
  const html = await engine.parseAndRender(source, {
    product: {
      id: 11,
      selected_variant: { id: 22 },
      selected_or_first_available_variant: { id: 22, price: 1999 },
      variants: [
        { id: 22, price: 1999 },
        { id: 33, price: 1550 },
      ],
    },
    cart: { currency: { iso_code: "GBP" } },
    routes: { root_url: "/" },
    request: { locale: { iso_code: "en" } },
    customer: null,
    shop: { metafields: { $app: { settings: { value: {} } } } },
    localization: {
      country: { iso_code: "GB" },
      language: { iso_code: "en" },
      market: {
        metafields: { $app: { saved_items_key: { value: "640264ab53e5" } } },
      },
    },
    block: { settings: { proxy_path: "/apps/saved-items" } },
  });
  const prices = html.match(
    /<script type="application\/json" data-saved-items-prices>[\s\S]*?<\/script>/,
  )?.[0];
  expect(prices).toBeTruthy();
  expect(prices).toContain('"22":');
  expect(prices).toContain('"33":');
  return prices!;
}

function productPage(options: {
  signedIn: boolean;
  items: Array<{ p: string; v: string | null }>;
  labels?: { save: string; saved: string };
  extraFormVariant?: string;
  prices?: string;
  limit?: unknown;
}) {
  const labels = options.labels ?? { save: "Save", saved: "Saved" };
  const state = {
    marketKey: "640264ab53e5",
    signedIn: options.signedIn,
    items: options.items,
    count: options.items.length,
    limit: options.limit ?? 250,
    savingAvailable: true,
    resolutionFailed: false,
    proxyPath: "/apps/saved-items",
    strings: {
      save: "Save",
      saved: "Saved",
      savedAnnounce: "Saved",
      removedAnnounce: "Removed",
      removedOldest: "Removed {product}",
      failed: "Failed",
    },
  };
  const extraForm = options.extraFormVariant
    ? `<form id="other-form"><input name="id" value="${options.extraFormVariant}" /></form>`
    : "";
  // Dawn gift-card markup: denomination radios sit outside the add-to-cart
  // form, the selected variant lives in a hidden name="id" input, an
  // installment form appears first, and Shopify wraps the app block.
  return `
    ${extraForm}
    <div data-saved-items-state>${JSON.stringify(state)}</div>
    <div class="shopify-section">
      <product-info>
        <form id="product-form-installment-template" class="installment">
          <input type="hidden" name="id" value="22" />
          <input type="hidden" name="product-id" value="11" />
        </form>
        <variant-selects>
          <fieldset>
            <input
              type="radio"
              id="denomination-10"
              name="Denominations-1"
              value="$10"
              form="product-form"
              checked
            />
            <label for="denomination-10">$10</label>
            <input
              type="radio"
              id="denomination-50"
              name="Denominations-1"
              value="$50"
              form="product-form"
            />
            <label for="denomination-50">$50</label>
          </fieldset>
        </variant-selects>
        <form
          method="post"
          action="/cart/add"
          id="product-form"
          data-type="add-to-cart-form"
        >
          <input type="hidden" name="id" value="22" class="product-variant-id" />
          <input type="hidden" name="product-id" value="11" />
          <input
            type="checkbox"
            name="properties[__shopify_send_gift_card_to_recipient]"
          />
        </form>
        <div class="shopify-block shopify-app-block">
          <div
            data-saved-items-block
            data-product-id="11"
            data-variant-id="22"
            data-variant-input-selector='[name="id"]'
            data-surface="pdp"
          >
            <button type="button" data-saved-items-toggle aria-pressed="false">
              <span data-saved-items-label>${labels.save}</span>
            </button>
            <p data-saved-items-status hidden></p>
            ${
              options.prices ??
              `<script type="application/json" data-saved-items-prices>
          {"22":{"amount":"19.99","currency":"GBP"},"33":{"amount":"21.50","currency":"GBP"}}
        </script>`
            }
            <template data-saved-items-labels>
              <span data-label-save>${labels.save}</span>
              <span data-label-saved>${labels.saved}</span>
            </template>
          </div>
        </div>
      </product-info>
    </div>
  `;
}

describe("saved-items UI control", () => {
  const fetches: FetchCall[] = [];

  beforeEach(() => {
    fetches.length = 0;
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    vi.restoreAllMocks();
    const modulePath = require.resolve(
      "../extensions/saved-items/assets/saved-items.js",
    );
    delete require.cache[modulePath];
  });

  function mockWindowFetch(
    window: Window,
    handler: (call: FetchCall) => Promise<unknown> | unknown,
  ) {
    window.fetch = (async (input: unknown, init?: RequestInit) => {
      const call = {
        url: String(input),
        method: init?.method || "GET",
        body: String(init?.body || ""),
      };
      fetches.push(call);
      const payload = await handler(call);
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof window.fetch;
  }

  function changeInput(window: Window, input: DomElement, value: string) {
    input.value = value;
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  }

  function selectGiftCardDenomination(
    window: Window,
    document: Window["document"],
    variantId: string,
  ) {
    const radio = qs(document, "#denomination-50") as DomElement & {
      checked?: boolean;
    };
    radio.checked = true;
    radio.dispatchEvent(new window.Event("change", { bubbles: true }));
    // Dawn writes the chosen variant into the add-to-cart input after the
    // radio change, then announces it with a change event.
    changeInput(window, qs(document, "#product-form [name='id']"), variantId);
  }

  function qs(document: Window["document"], selector: string): DomElement {
    const node = document.querySelector(selector);
    expect(node).toBeTruthy();
    return node as unknown as DomElement;
  }

  it("AC-3/5 keeps the product saved after the selected variant changes", async () => {
    const { window, document } = loadPage(
      productPage({
        signedIn: true,
        items: [{ p: "11", v: "22" }],
        prices: await renderedPriceScript(),
      }),
    );
    mockWindowFetch(window, () => ({
      items: [],
      count: 0,
      removed: null,
    }));
    changeInput(window, qs(document, "#product-form [name='id']"), "33");
    const button = qs(document, "[data-saved-items-toggle]");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.click();
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    expect(fetches[0].url).toContain("/remove");
    expect(JSON.parse(fetches[0].body)).toMatchObject({
      productId: "11",
    });
  });

  it("AC-3 scopes the selected variant to the block product form", () => {
    const { window, document, api, ui } = loadPage(
      productPage({
        signedIn: false,
        items: [],
        extraFormVariant: "88",
      }),
    );
    const block = qs(document, "[data-saved-items-block]");
    changeInput(window, qs(document, "#other-form [name='id']"), "99");
    expect(ui.selectedVariantId(block)).toBe("22");

    changeInput(window, qs(document, "#product-form [name='id']"), "");
    expect(
      (api as { productForm: (node: DomElement) => DomElement | null }).productForm(
        block,
      )?.id,
    ).toBe("product-form");
    expect(ui.selectedVariantId(block)).toBeNull();
  });

  it("saves the selected gift-card denomination and its rendered price", async () => {
    const prices = `<script type="application/json" data-saved-items-prices>
      {"22":{"amount":"10.0","currency":"GBP"},"33":{"amount":"50.0","currency":"GBP"}}
    </script>`;

    const guest = loadPage(
      productPage({
        signedIn: false,
        items: [],
        prices,
      }),
    );
    mockWindowFetch(guest.window, () => {
      throw new Error("proxy should not be called");
    });
    const guestInput = qs(guest.document, "#product-form [name='id']");
    guestInput.value = "33";
    expect(
      guest.ui.selectedVariantId(qs(guest.document, "[data-saved-items-block]")),
    ).toBe("33");
    guestInput.value = "22";
    selectGiftCardDenomination(guest.window, guest.document, "33");
    expect(guest.ui.selectedVariantId(qs(guest.document, "[data-saved-items-block]"))).toBe(
      "33",
    );
    qs(guest.document, "[data-saved-items-toggle]").click();
    const stored = JSON.parse(
      guest.window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ v: string; pr: { amount: string; currency: string } }>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      v: "33",
      pr: { amount: "50.0", currency: "GBP" },
    });

    const signedIn = loadPage(
      productPage({ signedIn: true, items: [], prices }),
    );
    mockWindowFetch(signedIn.window, () => ({
      items: [{ p: "11", v: "33" }],
      count: 1,
      removed: null,
    }));
    selectGiftCardDenomination(signedIn.window, signedIn.document, "33");
    qs(signedIn.document, "[data-saved-items-toggle]").click();
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    expect(JSON.parse(fetches[0]!.body)).toMatchObject({
      variantId: "33",
      priceWhenSaved: { amount: "50.0", currency: "GBP" },
    });
  });

  it("keeps a saved product saved after the selection changes, and Remove deletes it", () => {
    const { window, document } = loadPage(
      productPage({
        signedIn: false,
        items: [],
        prices: `<script type="application/json" data-saved-items-prices>
          {"22":{"amount":"10.0","currency":"GBP"},"33":{"amount":"50.0","currency":"GBP"}}
        </script>`,
      }),
    );
    mockWindowFetch(window, () => {
      throw new Error("proxy should not be called");
    });
    selectGiftCardDenomination(window, document, "33");
    const button = qs(document, "[data-saved-items-toggle]");
    const label = qs(document, "[data-saved-items-label]");
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(label.textContent).toBe("Saved");

    const ten = qs(document, "#denomination-10") as DomElement & {
      checked?: boolean;
    };
    ten.checked = true;
    ten.dispatchEvent(new window.Event("change", { bubbles: true }));
    changeInput(window, qs(document, "#product-form [name='id']"), "22");

    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(label.textContent).toBe("Saved");
    button.click();
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBe("[]");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(label.textContent).toBe("Save");
  });

  function controlHtml(productId: string, variantId: string, price: string) {
    return `
      <div class="shopify-block shopify-app-block">
        <div
          data-saved-items-block
          data-product-id="${productId}"
          data-variant-id="${variantId}"
          data-variant-input-selector='[name="id"]'
          data-surface="pdp"
        >
          <button type="button" data-saved-items-toggle aria-pressed="false">
            <span data-saved-items-label>Save</span>
          </button>
          <p data-saved-items-status hidden></p>
          <script type="application/json" data-saved-items-prices>
            {"${variantId}":{"amount":"${price}","currency":"GBP"}}
          </script>
          <template data-saved-items-labels>
            <span data-label-save>Save</span>
            <span data-label-saved>Saved</span>
          </template>
        </div>
      </div>`;
  }

  function stateHtml(signedIn: boolean) {
    return `<div data-saved-items-state>${JSON.stringify({
      marketKey: "640264ab53e5",
      signedIn,
      items: [],
      count: 0,
      limit: 250,
      savingAvailable: true,
      proxyPath: "/apps/saved-items",
      strings: {
        save: "Save",
        saved: "Saved",
        savedAnnounce: "Saved",
        removedAnnounce: "Removed",
        removedOldest: "Removed {product}",
        failed: "Failed",
      },
    })}</div>`;
  }

  it("saves the matching product form when another form comes first", () => {
    const sibling = loadPage(`
      ${stateHtml(false)}
      <div class="shopify-section">
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="12" />
          <input type="hidden" name="product-id" value="1" />
        </form>
        ${controlHtml("1", "12", "12.00")}
        <form data-type="add-to-cart-form">
          <select name="id"><option value="22" selected>22</option></select>
          <input type="hidden" name="product-id" value="2" />
        </form>
        ${controlHtml("2", "22", "22.00")}
      </div>
    `);
    mockWindowFetch(sibling.window, () => {
      throw new Error("proxy should not be called");
    });
    const second = sibling.document.querySelectorAll("[data-saved-items-toggle]")[1] as unknown as DomElement;
    second.click();
    expect(sibling.window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"p":"2"',
    );
    expect(sibling.window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"v":"22"',
    );
    expect(sibling.window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"amount":"22.00"',
    );

    const quickAdd = loadPage(`
      ${stateHtml(false)}
      <div class="shopify-section">
        <product-info>
          <form data-type="add-to-cart-form">
            <input type="hidden" name="id" value="12" />
            <input type="hidden" name="product-id" value="1" />
          </form>
          <form data-type="add-to-cart-form">
            <input type="hidden" name="id" value="22" />
            <input type="hidden" name="product-id" value="2" />
          </form>
          ${controlHtml("2", "22", "22.00")}
        </product-info>
      </div>
    `);
    mockWindowFetch(quickAdd.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(quickAdd.document, "[data-saved-items-toggle]").click();
    const stored = quickAdd.window.localStorage.getItem("saved_items_640264ab53e5");
    expect(stored).toContain('"p":"2"');
    expect(stored).toContain('"v":"22"');
    expect(stored).toContain('"amount":"22.00"');
  });

  it("AC-15 saves the product with no size when the size is not unique", () => {
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (line?: unknown) => {
      logs.push(String(line ?? ""));
    };
    const unmarked = loadPage(`
      ${stateHtml(false)}
      <div class="shopify-section">
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="12" />
        </form>
        <form data-type="add-to-cart-form">
          <select name="id"><option value="22" selected>22</option></select>
        </form>
        <div class="shopify-block shopify-app-block">
          <div
            data-saved-items-block
            data-product-id="2"
            data-variant-id="21"
            data-variant-input-selector='[name="id"]'
            data-surface="pdp"
          >
            <button type="button" data-saved-items-toggle aria-pressed="false">
              <span data-saved-items-label>Save</span>
            </button>
            <p data-saved-items-status hidden></p>
            <script type="application/json" data-saved-items-prices>
              {"21":{"amount":"10.00","currency":"GBP"},"22":{"amount":"50.00","currency":"GBP"}}
            </script>
            <template data-saved-items-labels>
              <span data-label-save>Save</span>
              <span data-label-saved>Saved</span>
            </template>
          </div>
        </div>
      </div>
    `);
    mockWindowFetch(unmarked.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(unmarked.document, "[data-saved-items-toggle]").click();
    const unmarkedStored = JSON.parse(
      unmarked.window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string; v: string | null; pr: unknown }>;
    expect(unmarkedStored).toHaveLength(1);
    expect(unmarkedStored[0]).toMatchObject({ p: "2", v: null, pr: null });
    expect(
      qs(unmarked.document, "[data-saved-items-toggle]").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(logs.some((line) => line.includes("saved_items_ambiguous_size"))).toBe(
      true,
    );

    const conflicting = (first: string, second: string) => `
      ${stateHtml(false)}
      <div class="shopify-section">
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="${first}" />
          <input type="hidden" name="product-id" value="2" />
        </form>
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="${second}" />
          <input type="hidden" name="product-id" value="2" />
        </form>
        <div class="shopify-block shopify-app-block">
          <div
            data-saved-items-block
            data-product-id="2"
            data-variant-id="21"
            data-variant-input-selector='[name="id"]'
            data-surface="pdp"
          >
            <button type="button" data-saved-items-toggle aria-pressed="false">
              <span data-saved-items-label>Save</span>
            </button>
            <p data-saved-items-status hidden></p>
            <script type="application/json" data-saved-items-prices>
              {"21":{"amount":"10.00","currency":"GBP"},"22":{"amount":"50.00","currency":"GBP"}}
            </script>
            <template data-saved-items-labels>
              <span data-label-save>Save</span>
              <span data-label-saved>Saved</span>
            </template>
          </div>
        </div>
      </div>
    `;
    for (const order of [
      ["22", "12"],
      ["12", "22"],
    ] as const) {
      const page = loadPage(conflicting(order[0], order[1]));
      mockWindowFetch(page.window, () => {
        throw new Error("proxy should not be called");
      });
      qs(page.document, "[data-saved-items-toggle]").click();
      const stored = JSON.parse(
        page.window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
      ) as Array<{ p: string; v: string | null; pr: unknown }>;
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ p: "2", v: null, pr: null });
      expect(
        qs(page.document, "[data-saved-items-toggle]").getAttribute("aria-pressed"),
      ).toBe("true");
    }

    const unidentified = loadPage(`
      ${stateHtml(false)}
      <div class="shopify-section">
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="22" />
          <input type="hidden" name="product-id" value="2" />
        </form>
        <div class="shopify-block shopify-app-block">
          <div
            data-saved-items-block
            data-variant-id="22"
            data-variant-input-selector='[name="id"]'
            data-surface="pdp"
          >
            <button type="button" data-saved-items-toggle aria-pressed="false">
              <span data-saved-items-label>Save</span>
            </button>
            <p data-saved-items-status hidden></p>
          </div>
        </div>
      </div>
    `);
    mockWindowFetch(unidentified.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(unidentified.document, "[data-saved-items-toggle]").click();
    expect(
      unidentified.window.localStorage.getItem("saved_items_640264ab53e5"),
    ).toBeNull();
    expect(
      qs(unidentified.document, "[data-saved-items-toggle]").getAttribute(
        "aria-pressed",
      ),
    ).toBe("false");
    console.log = originalLog;
  });

  it("AC-15 reads the checked control and treats an unconfirmed selection as unknown", async () => {
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (line?: unknown) => {
      logs.push(String(line ?? ""));
    };
    const control = (inner: string, selector = '[name="id"]') => `
      ${stateHtml(false)}
      <div class="shopify-section">
        ${inner}
        <div class="shopify-block shopify-app-block">
          <div
            data-saved-items-block
            data-product-id="2"
            data-variant-id="21"
            data-variant-input-selector='${selector}'
            data-surface="pdp"
          >
            <button type="button" data-saved-items-toggle aria-pressed="false">
              <span data-saved-items-label>Save</span>
            </button>
            <p data-saved-items-status hidden></p>
            <script type="application/json" data-saved-items-prices>
              {"12":{"amount":"8.00","currency":"GBP"},"21":{"amount":"10.00","currency":"GBP"},"22":{"amount":"50.00","currency":"GBP"}}
            </script>
            <template data-saved-items-labels>
              <span data-label-save>Save</span>
              <span data-label-saved>Saved</span>
            </template>
          </div>
        </div>
      </div>
    `;
    const stored = (window: Window) =>
      JSON.parse(window.localStorage.getItem("saved_items_640264ab53e5") || "[]") as Array<{
        p: string;
        v: string | null;
        pr: { amount: string } | null;
      }>;

    const radios = loadPage(
      control(`
        <form data-type="add-to-cart-form">
          <input type="radio" name="id" value="21" />
          <input type="radio" name="id" value="22" checked />
          <input type="hidden" name="product-id" value="2" />
        </form>
      `),
    );
    mockWindowFetch(radios.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(radios.document, "[data-saved-items-toggle]").click();
    expect(stored(radios.window)[0]).toMatchObject({
      p: "2",
      v: "22",
      pr: { amount: "50.00" },
    });

    const signed = loadPage(
      control(`
        <form data-type="add-to-cart-form">
          <input type="radio" name="id" value="21" />
          <input type="radio" name="id" value="22" checked />
          <input type="hidden" name="product-id" value="2" />
        </form>
      `).replace(stateHtml(false), stateHtml(true)),
    );
    mockWindowFetch(signed.window, () => ({
      items: [{ p: "2", v: "22" }],
      count: 1,
      removed: null,
    }));
    qs(signed.document, "[data-saved-items-toggle]").click();
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    expect(JSON.parse(fetches[0]!.body)).toMatchObject({
      productId: "2",
      variantId: "22",
      priceWhenSaved: { amount: "50.00", currency: "GBP" },
    });
    await vi.waitFor(() =>
      expect(
        (qs(signed.document, "[data-saved-items-toggle]") as DomElement & {
          disabled?: boolean;
        }).disabled,
      ).toBe(false),
    );
    expect(
      qs(signed.document, "[data-saved-items-toggle]").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(qs(signed.document, "[data-saved-items-label]").textContent).toBe("Saved");
    expect(qs(signed.document, "[data-saved-items-status]").textContent).not.toBe("Failed");

    const conflicts = loadPage(
      control(`
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="21" />
          <input type="hidden" name="id" value="22" />
          <input type="hidden" name="product-id" value="2" />
        </form>
      `),
    );
    mockWindowFetch(conflicts.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(conflicts.document, "[data-saved-items-toggle]").click();
    expect(stored(conflicts.window)[0]).toMatchObject({ p: "2", v: null, pr: null });

    const foreign = loadPage(`
      ${stateHtml(false)}
      <div class="shopify-section">
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="12" />
          <input type="hidden" name="product-id" value="1" />
          <div class="shopify-block shopify-app-block">
            <div
              data-saved-items-block
              data-product-id="2"
              data-variant-id="21"
              data-variant-input-selector='[name="id"]'
              data-surface="pdp"
            >
              <button type="button" data-saved-items-toggle aria-pressed="false">
                <span data-saved-items-label>Save</span>
              </button>
              <p data-saved-items-status hidden></p>
              <script type="application/json" data-saved-items-prices>
                {"12":{"amount":"8.00","currency":"GBP"},"22":{"amount":"50.00","currency":"GBP"}}
              </script>
              <template data-saved-items-labels>
                <span data-label-save>Save</span>
                <span data-label-saved>Saved</span>
              </template>
            </div>
          </div>
        </form>
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="22" />
          <input type="hidden" name="product-id" value="2" />
        </form>
      </div>
    `);
    mockWindowFetch(foreign.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(foreign.document, "[data-saved-items-toggle]").click();
    expect(stored(foreign.window)[0]).toMatchObject({
      p: "2",
      v: "22",
      pr: { amount: "50.00" },
    });

    const malformed = loadPage(
      control(
        `
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="22" />
          <input type="hidden" name="product-id" value="2" />
        </form>
      `,
        "[[[",
      ),
    );
    mockWindowFetch(malformed.window, () => {
      throw new Error("proxy should not be called");
    });
    expect(() => qs(malformed.document, "[data-saved-items-toggle]").click()).not.toThrow();
    expect(stored(malformed.window)[0]).toMatchObject({ p: "2", v: null, pr: null });
    expect(logs.filter((line) => line.includes("saved_items_ambiguous_size")).length).toBeGreaterThanOrEqual(2);

    const mixed = loadPage(
      control(`
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="21" />
          <input type="radio" name="id" value="22" checked />
          <input type="hidden" name="product-id" value="2" />
        </form>
      `),
    );
    mockWindowFetch(mixed.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(mixed.document, "[data-saved-items-toggle]").click();
    expect(stored(mixed.window)[0]).toMatchObject({ p: "2", v: null, pr: null });

    const multi = loadPage(
      control(`
        <form data-type="add-to-cart-form">
          <select name="id" multiple>
            <option value="21" selected>21</option>
            <option value="22" selected>22</option>
          </select>
          <input type="hidden" name="product-id" value="2" />
        </form>
      `),
    );
    mockWindowFetch(multi.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(multi.document, "[data-saved-items-toggle]").click();
    expect(stored(multi.window)[0]).toMatchObject({ p: "2", v: null, pr: null });

    const badOwner = (signedIn: boolean) => `
      ${stateHtml(signedIn)}
      <div class="shopify-section">
        <form data-type="add-to-cart-form">
          <input type="hidden" name="id" value="12" />
          <input type="hidden" name="product-id" value="1" />
          <div class="shopify-block shopify-app-block">
            <div
              data-saved-items-block
              data-product-id="2"
              data-product-id-selector="["
              data-variant-input-selector='[name="id"]'
              data-surface="pdp"
            >
              <button type="button" data-saved-items-toggle aria-pressed="false">
                <span data-saved-items-label>Save</span>
              </button>
              <p data-saved-items-status hidden></p>
              <script type="application/json" data-saved-items-prices>
                {"12":{"amount":"8.00","currency":"GBP"}}
              </script>
              <template data-saved-items-labels>
                <span data-label-save>Save</span>
                <span data-label-saved>Saved</span>
              </template>
            </div>
          </div>
        </form>
      </div>
    `;
    const guestOwner = loadPage(badOwner(false));
    mockWindowFetch(guestOwner.window, () => {
      throw new Error("proxy should not be called");
    });
    qs(guestOwner.document, "[data-saved-items-toggle]").click();
    expect(stored(guestOwner.window)[0]).toMatchObject({ p: "2", v: null, pr: null });
    expect(stored(guestOwner.window)[0]?.v).not.toBe("12");

    const signedOwner = loadPage(badOwner(true));
    mockWindowFetch(signedOwner.window, () => ({
      items: [{ p: "2", v: null }],
      count: 1,
      removed: null,
    }));
    const savesBefore = fetches.filter((call) => call.url.includes("/save")).length;
    qs(signedOwner.document, "[data-saved-items-toggle]").click();
    await vi.waitFor(() =>
      expect(fetches.filter((call) => call.url.includes("/save")).length).toBe(savesBefore + 1),
    );
    const signedSave = fetches.filter((call) => call.url.includes("/save"))[savesBefore];
    expect(JSON.parse(signedSave!.body)).toMatchObject({
      productId: "2",
      variantId: null,
      priceWhenSaved: null,
    });
    expect(signedSave!.body).not.toContain('"variantId":"12"');
    await vi.waitFor(() =>
      expect(
        (qs(signedOwner.document, "[data-saved-items-toggle]") as DomElement & {
          disabled?: boolean;
        }).disabled,
      ).toBe(false),
    );
    expect(
      qs(signedOwner.document, "[data-saved-items-toggle]").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(qs(signedOwner.document, "[data-saved-items-label]").textContent).toBe("Saved");
    expect(logs.filter((line) => line.includes("saved_items_ambiguous_size")).length).toBeGreaterThanOrEqual(6);
    console.log = originalLog;
  });

  it("refreshes every control for a product after save and remove", async () => {
    const html = (signedIn: boolean) => `
      ${stateHtml(signedIn)}
      <div class="shopify-section">
        <product-info>
          <form data-type="add-to-cart-form">
            <input type="hidden" name="id" value="22" />
            <input type="hidden" name="product-id" value="11" />
          </form>
          ${controlHtml("11", "22", "10.00")}
        </product-info>
      </div>
      <div class="shopify-section">
        <product-info>
          <form data-type="add-to-cart-form">
            <input type="hidden" name="id" value="33" />
            <input type="hidden" name="product-id" value="11" />
          </form>
          ${controlHtml("11", "33", "50.00")}
        </product-info>
      </div>
    `;

    const guest = loadPage(html(false));
    mockWindowFetch(guest.window, () => {
      throw new Error("proxy should not be called");
    });
    const guestButtons = guest.document.querySelectorAll("[data-saved-items-toggle]");
    (guestButtons[0] as unknown as DomElement).click();
    expect((guestButtons[0] as unknown as DomElement).getAttribute("aria-pressed")).toBe("true");
    expect((guestButtons[1] as unknown as DomElement).getAttribute("aria-pressed")).toBe("true");
    (guestButtons[1] as unknown as DomElement).click();
    expect(guest.window.localStorage.getItem("saved_items_640264ab53e5")).toBe("[]");
    expect((guestButtons[0] as unknown as DomElement).getAttribute("aria-pressed")).toBe("false");
    expect((guestButtons[1] as unknown as DomElement).getAttribute("aria-pressed")).toBe("false");

    const signedIn = loadPage(html(true));
    mockWindowFetch(signedIn.window, (call) => {
      if (call.url.includes("/remove")) {
        return { items: [], count: 0, removed: null };
      }
      return { items: [{ p: "11", v: "22" }], count: 1, removed: null };
    });
    const signedButtons = signedIn.document.querySelectorAll("[data-saved-items-toggle]");
    (signedButtons[0] as unknown as DomElement).click();
    await vi.waitFor(() =>
      expect((signedButtons[1] as unknown as DomElement).getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
    (signedButtons[1] as unknown as DomElement).click();
    await vi.waitFor(() => expect(fetches).toHaveLength(2));
    expect(fetches[1]!.url).toContain("/remove");
    await vi.waitFor(() =>
      expect((signedButtons[0] as unknown as DomElement).getAttribute("aria-pressed")).toBe(
        "false",
      ),
    );
  });

  it("AC-11 keeps theme-editor labels through initialization and toggling", () => {
    const { document } = loadPage(
      productPage({
        signedIn: false,
        items: [],
        labels: { save: "Keep for later", saved: "Kept" },
      }),
    );
    const label = qs(document, "[data-saved-items-label]");
    expect(label.textContent).toBe("Keep for later");
    qs(document, "[data-saved-items-toggle]").click();
    expect(label.textContent).toBe("Kept");
  });

  it("AC-4/9 serializes pending clicks and rolls back only the failed request", async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    const first = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    let calls = 0;
    const { window, document } = loadPage(
      productPage({
        signedIn: true,
        items: [],
      }),
    );
    mockWindowFetch(window, () => {
      calls += 1;
      if (calls === 1) return first;
      return Promise.reject(new Error("should not run"));
    });
    const button = qs(document, "[data-saved-items-toggle]");
    button.click();
    button.click();
    expect(fetches).toHaveLength(1);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.disabled).toBe(false);
    resolveFirst?.({
      items: [{ p: "11", v: "22" }],
      count: 1,
      removed: null,
    });
    await vi.waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(fetches).toHaveLength(1);
  });

  it("AC-11 stores Shopify-rendered prices from actual Liquid for guest and proxy saves", async () => {
    const prices = await renderedPriceScript();

    const guest = loadPage(
      productPage({ signedIn: false, items: [], prices }),
    );
    mockWindowFetch(guest.window, () => {
      throw new Error("proxy should not be called");
    });
    changeInput(guest.window, qs(guest.document, "#product-form [name='id']"), "33");
    qs(guest.document, "[data-saved-items-toggle]").click();
    expect(guest.window.localStorage.getItem("saved_items_640264ab53e5")).toContain(
      '"amount":"15.5"',
    );

    const signedIn = loadPage(
      productPage({ signedIn: true, items: [], prices }),
    );
    mockWindowFetch(signedIn.window, () => ({
      items: [{ p: "11", v: "33" }],
      count: 1,
      removed: null,
    }));
    changeInput(
      signedIn.window,
      qs(signedIn.document, "#product-form [name='id']"),
      "33",
    );
    qs(signedIn.document, "[data-saved-items-toggle]").click();
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    expect(JSON.parse(fetches[0]!.body)).toMatchObject({
      variantId: "33",
      priceWhenSaved: { amount: "15.5", currency: "GBP" },
    });
  });

  it("guest path stores the rendered variant price and does not call the proxy", async () => {
    const { window, document } = loadPage(
      productPage({
        signedIn: false,
        items: [],
        prices: await renderedPriceScript(),
      }),
    );
    mockWindowFetch(window, () => {
      throw new Error("proxy should not be called");
    });
    changeInput(window, qs(document, "#product-form [name='id']"), "33");
    const button = qs(document, "[data-saved-items-toggle]");
    button.click();
    expect(fetches).toHaveLength(0);
    const stored = window.localStorage.getItem("saved_items_640264ab53e5");
    expect(stored).toContain('"v":"33"');
    expect(stored).toContain('"amount":"15.5"');
    expect(stored).toContain('"currency":"GBP"');
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("refuses a guest save when the rendered limit is a damaged string", () => {
    const { window, document } = loadPage(
      productPage({
        signedIn: false,
        items: [{ p: "99", v: null }],
        limit: "1",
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
    mockWindowFetch(window, () => {
      throw new Error("proxy should not be called");
    });
    qs(document, "[data-saved-items-toggle]").click();
    const stored = JSON.parse(
      window.localStorage.getItem("saved_items_640264ab53e5") || "[]",
    ) as Array<{ p: string }>;
    expect(stored.map((item) => item.p)).toEqual(["99"]);
  });
});
