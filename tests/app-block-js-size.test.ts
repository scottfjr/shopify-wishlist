import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const assets = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "extensions/saved-items/assets",
);
const LIMIT = 10_000;

describe("app block JavaScript size", () => {
  it("keeps every saved-items JavaScript asset under 10,000 bytes", () => {
    const files = readdirSync(assets).filter((name) => name.endsWith(".js"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const bytes = readFileSync(join(assets, file));
      // Theme Check reports the on-disk byte length. Git stores LF, and
      // `.gitattributes` keeps these assets on LF so a CRLF checkout cannot
      // inflate the figure Shopify's check enforces.
      expect(bytes.includes(0x0d)).toBe(false);
      expect(bytes.length).toBeLessThan(LIMIT);
    }
  });
});
