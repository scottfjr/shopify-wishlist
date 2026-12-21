import type { RouteConfigEntry } from "@react-router/dev/routes";
import { isDevPingEnabled } from "./proxy-auth.server";

export const SEED_ROUTE_FILE = "routes/apps.saved-items.seed.tsx";

export function isSeedRouteFile(file: string): boolean {
  return file.replace(/\\/g, "/").endsWith("apps.saved-items.seed.tsx");
}

export function filterDevOnlyRoutes(
  routes: RouteConfigEntry[],
  nodeEnv: string | undefined = process.env.NODE_ENV,
): RouteConfigEntry[] {
  if (isDevPingEnabled(nodeEnv)) return routes;
  return routes.filter((route) => !isSeedRouteFile(route.file));
}
