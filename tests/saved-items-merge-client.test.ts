import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

type FetchCall = { url: string; method: string; body: string };

function guestItem(product: string, variant: string | null) {
  return {
    p: product,
    v: variant,
    t: "2026-12-22T12:00:00.000Z",
    i: null,
    s: "storefront",
    w: "pdp",
    pr: null,
  };
}

function pageHtml(options: {
  signedIn: boolean;
  items?: Array<Record<string, unknown>>;
}) {
  const state = {
    marketKey: "640264ab53e5",
    signedIn: options.signedIn,
    items: options.items ?? [],
    count: (options.items ?? []).length,
    limit: 250,
    savingAvailable: true,
    resolutionFailed: false,
    proxyPath: "/apps/saved-items",
    strings: {
      failed: "Failed",
      merged: "Your saved items were merged.",
      mergeNotKept: "Some items were not kept because the list is full: {products}.",
      mergeInvalid: "Some items could not be merged: {products}.",
    },
  };
  return `
    <div data-saved-items-state>${JSON.stringify(state)}</div>
    <div data-saved-items-block data-product-id="111">
      <button data-saved-items-toggle aria-pressed="false">
        <span data-saved-items-label>Save</span>
      </button>
    </div>
  `;
}

async function loadMergePage(html: string, storageSeed?: Record<string, string>) {
  const window = new Window({ url: "https://shop.example/products/demo" });
  const document = window.document;
  document.body.innerHTML = html;
  (globalThis as unknown as { window: Window }).window = window;
  (globalThis as unknown as { document: typeof document }).document = document;
  if (storageSeed) {
    for (const [key, value] of Object.entries(storageSeed)) {
      window.localStorage.setItem(key, value);
    }
  }

  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      url: String(url),
      method: init?.method || "GET",
      body: init?.body || "",
    });
    return {
      ok: true,
      json: async () => ({
        items: [
          {
            p: "111",
            v: "222",
            t: "2026-12-22T12:00:00.000Z",
            pr: null,
          },
        ],
        count: 1,
        notKept: [],
      }),
    };
  });
  (window as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
  (globalThis as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;

  delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
  require("../extensions/saved-items/assets/saved-items.js");
  window.eval(
    readFileSync(join(root, "extensions/saved-items/assets/saved-items-form.js"), "utf8"),
  );
  window.eval(
    readFileSync(join(root, "extensions/saved-items/assets/saved-items-ui.js"), "utf8"),
  );
  window.eval(
    readFileSync(join(root, "extensions/saved-items/assets/saved-items-merge.js"), "utf8"),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  return { window, document, calls, fetchMock };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AC-1 and AC-14 client merge trigger", () => {
  it("AC-14 makes no merge request when the current-market device list is empty", async () => {
    const { calls } = await loadMergePage(pageHtml({ signedIn: true }));
    expect(calls.filter((call) => call.url.includes("/merge"))).toHaveLength(0);
  });

  it("AC-1 posts the current-market guest list and clears it after a confirmed merge", async () => {
    const { window, calls, document } = await loadMergePage(
      pageHtml({ signedIn: true }),
      {
        saved_items_640264ab53e5: JSON.stringify([guestItem("111", "222")]),
        saved_items_06187462b814: JSON.stringify([guestItem("999", "888")]),
      },
    );
    const mergeCalls = calls.filter((call) => call.url.includes("/merge"));
    expect(mergeCalls).toHaveLength(1);
    expect(JSON.parse(mergeCalls[0]!.body)).toEqual({
      marketKey: "640264ab53e5",
      items: [guestItem("111", "222")],
    });
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBeNull();
    expect(window.localStorage.getItem("saved_items_06187462b814")).toBeTruthy();
    expect(document.querySelector("[data-saved-items-live]")?.textContent).toContain(
      "merged",
    );
  });

  it("AC-5 leaves another market's device list unsent and uncleared", async () => {
    const { window, calls } = await loadMergePage(pageHtml({ signedIn: true }), {
      saved_items_06187462b814: JSON.stringify([guestItem("999", "888")]),
    });
    expect(calls.filter((call) => call.url.includes("/merge"))).toHaveLength(0);
    expect(window.localStorage.getItem("saved_items_06187462b814")).toBeTruthy();
  });
});

describe("AC-6 failed merge keeps the device list", () => {
  it("does not clear storage when the merge response is not confirmed", async () => {
    const window = new Window({ url: "https://shop.example/products/demo" });
    const document = window.document;
    document.body.innerHTML = pageHtml({ signedIn: true });
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof document }).document = document;
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([guestItem("111", "222")]),
    );
    const fetchMock = vi.fn(async () => ({
      ok: false,
      json: async () => ({ error: "unavailable" }),
    }));
    (window as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
    (globalThis as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(
      readFileSync(join(root, "extensions/saved-items/assets/saved-items-ui.js"), "utf8"),
    );
    window.eval(
      readFileSync(join(root, "extensions/saved-items/assets/saved-items-merge.js"), "utf8"),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBeTruthy();

    const retryFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        items: [{ p: "111", v: "222", t: "2026-12-22T12:00:00.000Z", pr: null }],
        count: 1,
        notKept: [],
      }),
    }));
    (window as unknown as { fetch: typeof retryFetch }).fetch = retryFetch;
    (globalThis as unknown as { fetch: typeof retryFetch }).fetch = retryFetch;
    (
      window as unknown as { SavedItemsMerge: { start: () => void } }
    ).SavedItemsMerge.start();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(retryFetch).toHaveBeenCalled();
    expect(window.localStorage.getItem("saved_items_640264ab53e5")).toBeNull();
  });
});

describe("AC-4 shopper is told when items were not kept", () => {
  it("names the dropped products in the merge message", async () => {
    const window = new Window({ url: "https://shop.example/products/demo" });
    const document = window.document;
    document.body.innerHTML = pageHtml({ signedIn: true });
    (globalThis as unknown as { window: Window }).window = window;
    (globalThis as unknown as { document: typeof document }).document = document;
    window.localStorage.setItem(
      "saved_items_640264ab53e5",
      JSON.stringify([guestItem("111", "222")]),
    );
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        items: [{ p: "111", v: "222", t: "2026-12-22T12:00:00.000Z", pr: null }],
        count: 1,
        notKept: [{ p: "333", v: "444", reason: "limit" }],
      }),
    }));
    (window as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
    (globalThis as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
    delete require.cache[require.resolve("../extensions/saved-items/assets/saved-items.js")];
    require("../extensions/saved-items/assets/saved-items.js");
    window.eval(
      readFileSync(join(root, "extensions/saved-items/assets/saved-items-ui.js"), "utf8"),
    );
    window.eval(
      readFileSync(join(root, "extensions/saved-items/assets/saved-items-merge.js"), "utf8"),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.querySelector("[data-saved-items-live]")?.textContent).toContain(
      "not kept",
    );
    expect(document.querySelector("[data-saved-items-live]")?.textContent).toContain(
      "333",
    );
  });
});

describe("AC-8 sign-out after merge", () => {
  it("shows no guest items after a successful merge cleared the market list", async () => {
    const { window } = await loadMergePage(pageHtml({ signedIn: true }), {
      saved_items_640264ab53e5: JSON.stringify([guestItem("111", "222")]),
    });
    const SavedItems = (
      window as unknown as {
        SavedItems: {
          readGuestList: (
            marketKey: string,
            storage: { getItem: (key: string) => string | null },
          ) => unknown[];
        };
      }
    ).SavedItems;
    expect(SavedItems.readGuestList("640264ab53e5", window.localStorage)).toEqual([]);
  });
});
