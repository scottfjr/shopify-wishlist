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
  return engine;
}

function storefrontContext(marketKey: string | null) {
  return {
    product: { id: 1234567890 },
    localization: {
      market: {
        metafields: {
          $app: {
            saved_items_key: { value: marketKey },
          },
        },
      },
    },
  };
}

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
    expect(blockHtml).toContain("Product 1234567890");
    expect(blockHtml).toContain("Saving is unavailable");
    expect(blockHtml).not.toContain("Market key");

    const jsonMatch = embedHtml.match(
      /<script type="application\/json" data-saved-items-state>([\s\S]*?)<\/script>/,
    );
    expect(jsonMatch?.[1]).toBeTruthy();
    expect(JSON.parse(jsonMatch![1])).toEqual({
      marketKey: null,
      items: {},
      count: 0,
      savingAvailable: false,
      resolutionFailed: true,
    });
  });
});
