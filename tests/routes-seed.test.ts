import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  filterDevOnlyRoutes,
  isSeedRouteFile,
  SEED_ROUTE_FILE,
} from "../app/lib/dev-routes.server";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("seed route discovery", () => {
  it("includes the seed route only when NODE_ENV is development", () => {
    const routes = [
      { file: "routes/apps.saved-items.ping.tsx" },
      { file: SEED_ROUTE_FILE },
      { file: "routes/apps.saved-items.save.tsx" },
    ];

    expect(
      filterDevOnlyRoutes(routes, "development").some((route) =>
        isSeedRouteFile(route.file),
      ),
    ).toBe(true);
    for (const env of ["production", "staging", "test", undefined] as const) {
      expect(
        filterDevOnlyRoutes(routes, env).some((route) =>
          isSeedRouteFile(route.file),
        ),
      ).toBe(false);
    }

    const routesSource = readFileSync(join(root, "app/routes.ts"), "utf8");
    expect(routesSource).toContain("filterDevOnlyRoutes");
    expect(routesSource).toContain("flatRoutes()");
  });
});
