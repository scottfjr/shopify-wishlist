export const BASE_SURFACES = [
  "pdp",
  "plp",
  "search",
  "quickview",
  "carousel",
  "bag",
  "bag drawer",
  "saved-page",
  "tile",
] as const;

export const DEFAULT_CAROUSEL_SURFACES = [
  "recommendations",
  "featured-collection",
] as const;

const BASE = new Set<string>(BASE_SURFACES);
const DEFAULT_CAROUSELS = new Set<string>(DEFAULT_CAROUSEL_SURFACES);
const SURFACE_TOKEN = /^[a-z][a-z0-9-]{0,63}$/;

export function carouselNamesFromSettings(settings: unknown): string[] {
  if (!settings || typeof settings !== "object") return [];
  const rules = (settings as { surfaceRules?: unknown }).surfaceRules;
  if (!Array.isArray(rules)) return [];
  const names: string[] = [];
  for (const rule of rules) {
    if (!rule || typeof rule !== "object") continue;
    const value = (rule as { value?: unknown }).value;
    if (typeof value === "string" && SURFACE_TOKEN.test(value) && !BASE.has(value)) {
      names.push(value);
    }
  }
  return names;
}

export function isAllowedSurface(
  value: unknown,
  extraNames: readonly string[] = [],
): value is string {
  if (typeof value !== "string") return false;
  // Drawer saves use the fixed FR-SAVE-09 value, which contains a space.
  if (BASE.has(value) || DEFAULT_CAROUSELS.has(value)) return true;
  if (!SURFACE_TOKEN.test(value)) return false;
  return extraNames.includes(value);
}
