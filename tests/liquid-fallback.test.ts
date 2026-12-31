import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Liquid } from "liquidjs";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const locales = JSON.parse(
  readFileSync(
    join(root, "extensions/saved-items/locales/en.default.json"),
    "utf8",
  ),
) as Record<string, string>;

function stripSchema(source: string): string {
  return source.replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, "");
}

function createEngine(): Liquid {
  const engine = new Liquid({
    strictFilters: true,
    strictVariables: false,
  });

  engine.registerFilter("t", (key: string) => locales[key] ?? key);
  engine.registerFilter("asset_url", (file: string) => `/assets/${file}`);
  return engine;
}

function storefrontContext(
  marketKey: string | null,
  customer?: {
    lists: Record<string, Array<Record<string, unknown>>>;
  } | null,
) {
  const metafields: Record<string, { value: unknown }> = {};
  if (customer) {
    for (const [key, value] of Object.entries(customer.lists)) {
      metafields[key] = { value };
    }
  }
  return {
    product: {
      id: 1234567890,
      selected_variant: null,
      selected_or_first_available_variant: { id: 222, price: 1999 },
      variants: [{ id: 222, price: 1999 }],
    },
    cart: { currency: { iso_code: "GBP" } },
    routes: { root_url: "/" },
    request: { locale: { iso_code: "en" } },
    customer: customer
      ? {
          id: 5625411010625,
          metafields: {
            $app: metafields,
          },
        }
      : null,
    shop: {
      metafields: {
        $app: {
          settings: { value: { savedItemsLimit: 250, systemMax: 500 } },
        },
      },
    },
    localization: {
      country: { iso_code: "GB" },
      language: { iso_code: "en" },
      market: {
        metafields: {
          $app: {
            saved_items_key: { value: marketKey },
          },
        },
      },
    },
    block: { settings: { proxy_path: "/apps/saved-items" } },
  };
}

function readState(html: string) {
  const jsonMatch = html.match(
    /<script type="application\/json" data-saved-items-state>([\s\S]*?)<\/script>/,
  );
  expect(jsonMatch?.[1]).toBeTruthy();
  return JSON.parse(jsonMatch![1]) as Record<string, unknown>;
}

describe("Save item Liquid prices", () => {
  it("AC-11 quotes variant IDs so two sale prices parse as JSON", async () => {
    const engine = createEngine();
    const source = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/save-item.liquid"),
        "utf8",
      ),
    );
    const html = await engine.parseAndRender(source, {
      ...storefrontContext("acb9f40e6001"),
      product: {
        id: 11,
        selected_variant: { id: 222 },
        selected_or_first_available_variant: { id: 222, price: 1999 },
        variants: [
          { id: 222, price: 1999 },
          { id: 333, price: 1550 },
        ],
      },
    });
    const jsonMatch = html.match(
      /<script type="application\/json" data-saved-items-prices>([\s\S]*?)<\/script>/,
    );
    expect(jsonMatch?.[1]).toBeTruthy();
    expect(JSON.parse(jsonMatch![1])).toEqual({
      "222": { amount: 19.99, currency: "GBP" },
      "333": { amount: 15.5, currency: "GBP" },
    });
  });
});

describe("Liquid fail-soft when the market key is missing", () => {
  it("renders the Save item block and embed without throwing", async () => {
    const engine = createEngine();
    const blockSource = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/save-item.liquid"),
        "utf8",
      ),
    );
    const embedSource = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-embed.liquid"),
        "utf8",
      ),
    );

    const blockHtml = await engine.parseAndRender(
      blockSource,
      storefrontContext(null),
    );
    const embedHtml = await engine.parseAndRender(
      embedSource,
      storefrontContext(null),
    );

    expect(blockHtml).toContain('data-product-id="1234567890"');
    expect(blockHtml).toContain("data-product-id-selector=");
    expect(blockHtml).toContain("product-id");
    expect(embedHtml).toContain("data-saved-items-config");
    expect(blockHtml).toContain("Saving is unavailable");
    expect(blockHtml).not.toContain("Market key");

    expect(readState(embedHtml)).toMatchObject({
      marketKey: null,
      signedIn: false,
      items: [],
      count: 0,
      savingAvailable: false,
      resolutionFailed: true,
    });
  });
});

describe("Saved items page Liquid", () => {
  it("reads the unavailable-item setting and defaults the empty link home", async () => {
    const engine = createEngine();
    const source = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-page.liquid"),
        "utf8",
      ),
    );
    const shown = await engine.parseAndRender(source, {
      ...storefrontContext("acb9f40e6001"),
      block: { settings: {} },
    });
    expect(shown).toContain('data-unavailable-items="show"');
    expect(shown).toContain('data-empty-link="/"');
    expect(shown).toContain('data-country="GB"');
    expect(shown).toContain('data-language="EN"');
    expect(shown).toContain('data-root="/"');

    const regional = await engine.parseAndRender(source, {
      ...storefrontContext("acb9f40e6001"),
      localization: {
        ...storefrontContext("acb9f40e6001").localization,
        language: { iso_code: "pt-BR" },
      },
      block: { settings: {} },
    });
    expect(regional).toContain('data-language="PT-BR"');

    const french = await engine.parseAndRender(source, {
      ...storefrontContext("acb9f40e6001"),
      routes: { root_url: "/fr/" },
      localization: {
        ...storefrontContext("acb9f40e6001").localization,
        country: { iso_code: "FR" },
        language: { iso_code: "fr" },
      },
      block: { settings: {} },
    });
    expect(french).toContain('data-root="/fr/"');
    expect(french).toContain('data-country="FR"');
    expect(french).toContain('data-language="FR"');

    const hidden = await engine.parseAndRender(source, {
      ...storefrontContext("acb9f40e6001"),
      shop: {
        metafields: {
          $app: {
            settings: {
              value: {
                savedItemsLimit: 250,
                systemMax: 500,
                unavailableItems: "hide",
              },
            },
          },
        },
      },
      block: { settings: { empty_link: "/collections/all" } },
    });
    expect(hidden).toContain('data-unavailable-items="hide"');
    expect(hidden).toContain('data-empty-link="/collections/all"');
  });
});

describe("Liquid state block", () => {
  it("renders only the current market IDs for a signed-in customer", async () => {
    const engine = createEngine();
    const embedSource = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-embed.liquid"),
        "utf8",
      ),
    );
    const html = await engine.parseAndRender(
      embedSource,
      storefrontContext("acb9f40e6001", {
        lists: {
          list_acb9f40e6001: [
            {
              p: "111",
              v: "222",
              t: "2026-12-21T12:00:00.000Z",
              pr: { amount: "10.00", currency: "GBP" },
            },
          ],
          list_othermkt0001: [{ p: "999", v: "888" }],
        },
      }),
    );
    const state = readState(html);
    expect(state.signedIn).toBe(true);
    expect(state.customerId).toBe(5625411010625);
    expect(state.marketKey).toBe("acb9f40e6001");
    expect(state.items).toEqual([
      {
        p: "111",
        v: "222",
        t: "2026-12-21T12:00:00.000Z",
        w: null,
        pr: { amount: "10.00", currency: "GBP" },
      },
    ]);
    expect(JSON.stringify(state)).not.toContain("999");
  });

  it("renders no customer data when signed out", async () => {
    const engine = createEngine();
    const embedSource = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-embed.liquid"),
        "utf8",
      ),
    );
    const html = await engine.parseAndRender(
      embedSource,
      storefrontContext("acb9f40e6001", null),
    );
    const state = readState(html);
    expect(state.signedIn).toBe(false);
    expect(state.customerId).toBeNull();
    expect(state.items).toEqual([]);
    expect(state.count).toBe(0);
    expect(JSON.stringify(state)).not.toContain("111");
  });

  it("treats a present blank or null market switch as off and emits a raw limit", async () => {
    const engine = createEngine();
    const embedSource = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-embed.liquid"),
        "utf8",
      ),
    );
    const pdpSource = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/save-item.liquid"),
        "utf8",
      ),
    );
    const pageSource = stripSchema(
      readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-page.liquid"),
        "utf8",
      ),
    );

    for (const enabled of [null, ""]) {
      const context = {
        ...storefrontContext("acb9f40e6001"),
        shop: {
          metafields: {
            $app: {
              settings: {
                value: {
                  savedItemsLimit: "1",
                  unavailableItems: "hide",
                  heartFootprintWidth: "96",
                  heartFootprintHeight: 40,
                  markets: {
                    acb9f40e6001: { enabled, unavailableItems: "" },
                  },
                },
              },
            },
          },
        },
        block: { settings: {} },
      };
      const embed = await engine.parseAndRender(embedSource, context);
      const pdp = await engine.parseAndRender(pdpSource, context);
      const page = await engine.parseAndRender(pageSource, context);
      const state = readState(embed);
      expect(state.limit).toBe("1");
      expect(state.marketEnabled).toBe(false);
      expect(embed).toContain("--saved-items-heart-width: 0px");
      expect(embed).not.toContain("--saved-items-heart-width: 96px");
      expect(pdp).not.toContain("data-saved-items-toggle");
      expect(page).toContain('data-unavailable-items="show"');
      expect(page).toContain("data-saved-items-market-off");
    }
  });

  it("treats a present non-object market entry as off", async () => {
    const engine = createEngine();
    const context = {
      ...storefrontContext("acb9f40e6001"),
      shop: {
        metafields: {
          $app: {
            settings: {
              value: {
                unavailableItems: "hide",
                markets: { acb9f40e6001: null },
              },
            },
          },
        },
      },
      block: { settings: {} },
    };
    const embed = await engine.parseAndRender(
      stripSchema(
        readFileSync(
          join(root, "extensions/saved-items/blocks/saved-items-embed.liquid"),
          "utf8",
        ),
      ),
      context,
    );
    const pdp = await engine.parseAndRender(
      stripSchema(
        readFileSync(
          join(root, "extensions/saved-items/blocks/save-item.liquid"),
          "utf8",
        ),
      ),
      context,
    );
    const page = await engine.parseAndRender(
      stripSchema(
        readFileSync(
          join(root, "extensions/saved-items/blocks/saved-items-page.liquid"),
          "utf8",
        ),
      ),
      context,
    );
    expect(readState(embed).marketEnabled).toBe(false);
    expect(pdp).not.toContain("data-saved-items-toggle");
    expect(page).toContain('data-unavailable-items="show"');
    expect(page).toContain("data-saved-items-market-off");
  });

  it.each([51, 250, 500])(
    "renders all %s IDs past Liquid's 50-iteration limit, including the last",
    async (count) => {
      const embedSource = readFileSync(
        join(root, "extensions/saved-items/blocks/saved-items-embed.liquid"),
        "utf8",
      );
      expect(embedSource).toMatch(/offset:\s*chunk_offset/);
      expect(embedSource).toMatch(/limit:\s*50/);

      const engine = createEngine();
      const items = Array.from({ length: count }, (_, index) => ({
        p: String(index + 1),
        v: index === count - 1 ? "last-variant" : null,
      }));
      const html = await engine.parseAndRender(
        stripSchema(embedSource),
        storefrontContext("acb9f40e6001", {
          lists: { list_acb9f40e6001: items },
        }),
      );
      const state = readState(html);
      expect(state.count).toBe(count);
      expect(state.items).toHaveLength(count);
      expect((state.items as Array<{ p: string; v: string | null }>).at(-1)).toMatchObject({
        p: String(count),
        v: "last-variant",
      });
    },
  );
});
