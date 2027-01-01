/**
 * @vitest-environment jsdom
 */
import { createElement, act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "session-token-not-in-the-url";
const MARKET = "uk";

const pageState = vi.hoisted(() => ({
  data: null as unknown,
}));

const appBridge = vi.hoisted(() => ({
  idToken: vi.fn(async () => "session-token-not-in-the-url"),
}));

vi.mock("../app/shopify.server", () => ({
  authenticate: { admin: async () => ({ admin: {} }) },
}));

vi.mock("@shopify/app-bridge-react", () => ({
  useAppBridge: () => appBridge,
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useLoaderData: () => pageState.data,
    Form: ({
      children,
      ...props
    }: {
      children?: ReactNode;
      method?: string;
    }) => createElement("form", props, children),
  };
});

function readyLoaderData() {
  return {
    markets: [
      { key: MARKET, name: "United Kingdom", enabled: true, label: "United Kingdom (uk)" },
    ],
    marketKey: MARKET,
    view: {
      kind: "ready" as const,
      producedAt: "2026-12-24T10:00:00.000Z",
      rows: [
        {
          productId: "111",
          marketKey: MARKET,
          count: 1,
          title: "Hat",
          availability: "available",
        },
      ],
    },
    error: null,
  };
}

describe("brief 15 saved-products CSV download", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const downloads: Array<{ href: string; download: string }> = [];
  const fetches: Array<{ url: string; init?: RequestInit }> = [];
  const objectUrls: Array<{ blob: unknown; url: string }> = [];
  const csvBody = "product,count\nHat,1\n";

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    pageState.data = readyLoaderData();
    appBridge.idToken.mockClear();
    appBridge.idToken.mockImplementation(async () => TOKEN);
    downloads.length = 0;
    fetches.length = 0;
    objectUrls.length = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    vi.stubGlobal("URL", {
      createObjectURL: (blob: unknown) => {
        const url = "blob:saved-items";
        objectUrls.push({ blob, url });
        return url;
      },
      revokeObjectURL: () => undefined,
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push({ href: this.href, download: this.download });
    });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function renderPage() {
    const { default: SavedProductsPage } = await import(
      "../app/routes/app.saved-products"
    );
    await act(async () => {
      root!.render(createElement(SavedProductsPage));
    });
  }

  function downloadButton(): HTMLElement {
    const button = [...document.querySelectorAll("s-button")].find((node) =>
      node.textContent?.includes("Download CSV"),
    );
    if (!button) throw new Error("Download CSV button was not rendered");
    return button as HTMLElement;
  }

  it("fetches the CSV with a click-time token and saves saved-items-counts.csv", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      fetches.push({ url: String(url), init });
      return new Response(csvBody, { status: 200 });
    });
    await renderPage();
    expect(appBridge.idToken).not.toHaveBeenCalled();

    await act(async () => {
      downloadButton().click();
    });

    expect(appBridge.idToken).toHaveBeenCalledTimes(1);
    expect(fetches).toHaveLength(1);
    expect(fetches[0]?.url).toBe(`/app/saved-products/csv?market=${MARKET}`);
    expect(fetches[0]?.url).not.toContain(TOKEN);
    expect(new Headers(fetches[0]?.init?.headers).get("Authorization")).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(downloads).toEqual([
      { href: "blob:saved-items", download: "saved-items-counts.csv" },
    ]);
    expect(objectUrls).toHaveLength(1);
    expect(objectUrls[0]?.blob).toBeInstanceOf(Blob);
    expect(await (objectUrls[0]!.blob as Blob).text()).toBe(csvBody);
    expect(downloads[0]?.href).toBe(objectUrls[0]?.url);
  });

  it("shows the download error and saves nothing when the CSV fetch fails", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      fetches.push({ url: String(url), init });
      return new Response("no", { status: 404 });
    });
    await renderPage();

    await act(async () => {
      downloadButton().click();
    });

    expect(document.body.textContent).toContain("The CSV download failed.");
    expect(downloads).toEqual([]);
    expect(objectUrls).toEqual([]);
    expect(fetches).toHaveLength(1);
  });
});
