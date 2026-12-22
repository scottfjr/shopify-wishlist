import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("AC-14 gitignore", () => {
  it("ignores .vite/", () => {
    const gitignore = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", ".gitignore"),
      "utf8",
    );
    expect(gitignore).toMatch(/^\.vite\/$/m);
  });
});
