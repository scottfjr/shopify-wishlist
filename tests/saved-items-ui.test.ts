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
}) {
  const labels = options.labels ?? { save: "Save", saved: "Saved" };
  const state = {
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
      savedAnnounce: "Saved",
      removedAnnounce: "Removed",
      removedOldest: "Removed {product}",
      failed: "Failed",
    },
  };
  const extraForm = options.extraFormVariant
    ? `<form id="other-form"><input name="id" value="${options.extraFormVariant}" /></form>`
    : "";
  return `
    ${extraForm}
    <div data-saved-items-state>${JSON.stringify(state)}</div>
    <div class="shopify-section">
      <form id="product-form">
        <input name="id" value="22" />
      </form>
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

  function qs(document: Window["document"], selector: string): DomElement {
    const node = document.querySelector(selector);
    expect(node).toBeTruthy();
    return node as unknown as DomElement;
  }

  it("AC-3/5 saves the newly selected variant instead of removing the product", async () => {
    const { window, document } = loadPage(
      productPage({
        signedIn: true,
        items: [{ p: "11", v: "22" }],
        prices: await renderedPriceScript(),
      }),
    );
    mockWindowFetch(window, () => ({
      items: [{ p: "11", v: "33" }],
      count: 1,
      removed: null,
    }));
    changeInput(window, qs(document, "#product-form [name='id']"), "33");
    const button = qs(document, "[data-saved-items-toggle]");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.click();
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    expect(fetches[0].url).toContain("/save");
    expect(JSON.parse(fetches[0].body)).toMatchObject({
      productId: "11",
      variantId: "33",
      priceWhenSaved: { amount: "15.5", currency: "GBP" },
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
    expect(block.getAttribute("data-variant-touched")).toBeNull();

    changeInput(window, qs(document, "#product-form [name='id']"), "");
    expect(
      (api as { productForm: (node: DomElement) => DomElement | null }).productForm(
        block,
      )?.id,
    ).toBe("product-form");
    expect(ui.selectedVariantId(block)).toBeNull();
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
    expect(button.disabled).toBe(true);
    resolveFirst?.({
      items: [{ p: "11", v: "22" }],
      count: 1,
      removed: null,
    });
    await vi.waitFor(() => expect(button.disabled).toBe(false));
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
});
