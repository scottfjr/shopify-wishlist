import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function readAppProxySection(toml: string): Record<string, string> {
  const match = toml.match(/^\[app_proxy\]\r?\n([\s\S]*?)(?=\n\[)/m)
    ?? toml.match(/^\[app_proxy\]\r?\n([\s\S]*)$/m);
  if (!match) {
    throw new Error("shopify.app.toml is missing an [app_proxy] section");
  }
  const values: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const pair = line.match(/^\s*(url|prefix|subpath)\s*=\s*"([^"]+)"\s*$/);
    if (pair) values[pair[1]] = pair[2];
  }
  return values;
}

describe("app proxy configuration", () => {
  it("declares the storefront proxy and matching in-app route root", () => {
    const toml = readFileSync(join(root, "shopify.app.toml"), "utf8");
    const proxy = readAppProxySection(toml);

    expect(proxy).toEqual({
      url: "https://example.com/apps/saved-items",
      prefix: "apps",
      subpath: "saved-items",
    });
    expect(toml).toMatch(/write_app_proxy/);
    expect(toml).toMatch(/api_version = "2027-01"/);
    expect(toml).toMatch(/https:\/\/example.com\/api\/auth/);

    for (const route of ["ping", "seed", "save", "remove"]) {
      expect(
        existsSync(join(root, `app/routes/apps.saved-items.${route}.tsx`)),
      ).toBe(true);
    }
  });
});
