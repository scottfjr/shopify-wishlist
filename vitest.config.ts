import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    exclude: ["tests/**/*.load.test.ts"],
    env: {
      SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET: "test-tombstone-secret",
    },
  },
});
