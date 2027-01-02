import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function readSection(toml: string, name: string): string {
  const match =
    toml.match(new RegExp(`^\\[${name}\\]\\r?\\n([\\s\\S]*?)(?=\\n\\[)`, "m")) ??
    toml.match(new RegExp(`^\\[${name}\\]\\r?\\n([\\s\\S]*)$`, "m"));
  if (!match) {
    throw new Error(`shopify.app.toml is missing a [${name}] section`);
  }
  return match[1];
}

function readAppProxySection(toml: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of readSection(toml, "app_proxy").split("\n")) {
    const pair = line.match(/^\s*(url|prefix|subpath)\s*=\s*"([^"]+)"\s*$/);
    if (pair) values[pair[1]] = pair[2];
  }
  return values;
}

function readRedirectUrls(authSection: string): string[] {
  const match = authSection.match(
    /redirect_urls\s*=\s*\[([\s\S]*?)\]/,
  );
  if (!match) {
    throw new Error("[auth] is missing redirect_urls");
  }
  return [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
}

describe("app proxy configuration", () => {
  it("declares the storefront proxy and matching in-app route root", () => {
    const toml = readFileSync(join(root, "shopify.app.toml"), "utf8");
    const proxy = readAppProxySection(toml);
    const auth = readSection(toml, "auth");
    const webhooks = readSection(toml, "webhooks");

    expect(proxy).toEqual({
      url: "https://example.com/apps/saved-items",
      prefix: "apps",
      subpath: "saved-items",
    });
    expect(toml).toMatch(/write_app_proxy/);
    expect(readRedirectUrls(auth)).toEqual(["https://example.com/api/auth"]);
    expect(webhooks).toMatch(/^\s*api_version\s*=\s*"2027-01"\s*$/m);

    for (const route of [
      "save",
      "remove",
      "remove-many",
      "size",
      "merge",
      "moved-to-bag",
    ]) {
      expect(
        existsSync(join(root, `app/routes/apps.saved-items.${route}.tsx`)),
      ).toBe(true);
    }
    expect(existsSync(join(root, "app/routes/apps.saved-items.ping.tsx"))).toBe(
      false,
    );
    expect(existsSync(join(root, "app/routes/apps.saved-items.seed.tsx"))).toBe(
      false,
    );
    expect(
      existsSync(join(root, "app/routes/apps.saved-items.back-in-stock.tsx")),
    ).toBe(false);
    expect(toml).toMatch(/customers\/data_request/);
    expect(toml).toMatch(/customers\/redact/);
    expect(toml).toMatch(/shop\/redact/);
    expect(toml).toMatch(/allowed_sources\s*=\s*\[\]/);
    expect(toml).toMatch(/allowed_navigation_hosts\s*=\s*\[\]/);
  });

  it("keeps the import routes off the storefront proxy", () => {
    const toml = readFileSync(join(root, "shopify.app.toml"), "utf8");
    expect(toml).toMatch(/read_products/);
    expect(toml).toMatch(/read_publications/);
    expect(toml).not.toMatch(/internal\/import/);
    expect(
      existsSync(join(root, "app/routes/internal.import.batches.tsx")),
    ).toBe(true);
    expect(
      existsSync(join(root, "app/routes/internal.import.batches.$id.tsx")),
    ).toBe(true);
    expect(
      existsSync(join(root, "app/routes/apps.saved-items.internal.tsx")),
    ).toBe(false);
  });
});
