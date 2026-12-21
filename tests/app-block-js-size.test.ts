import { readdirSync, statSync } from "node:fs";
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
      expect(statSync(join(assets, file)).size).toBeLessThanOrEqual(LIMIT);
    }
  });
});
