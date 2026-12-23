import { logError } from "./log.server";

export const SYSTEM_MAX = 500;

export const DEFAULT_SETTINGS = {
  savedItemsLimit: 250,
  systemMax: SYSTEM_MAX,
  unavailableItems: "show" as const,
  retentionDays: 365,
  expiryEnabled: true,
};

export const MARKER_DEFAULTS = {
  tileContainerSelector: ".product-card-wrapper, [data-saved-items-product]",
  productIdSources: [
    {
      selector: "[data-saved-items-product]",
      attribute: "data-saved-items-product",
    },
    {
      selector: "[id^='CardLink-'], [id^='StandardCardNoMediaLink-']",
      attribute: "id",
      pattern: "-([0-9]+)$",
    },
  ],
  heartPlaceholderSelector: "[data-saved-items-heart]",
  heartFootprintWidth: 96,
  heartFootprintHeight: 40,
  priceSelector: "[data-saved-items-price]",
  priceAmountAttribute: "data-saved-items-price",
  priceCurrencyAttribute: "data-saved-items-currency",
  priceMaxAttribute: "data-saved-items-price-max",
  formProductIdSelector: '[name="product-id"]',
  variantInputSelector: '[name="id"]',
  quickViewSelector: "quick-add-modal",
  quickViewProductIdSelector: "product-info[data-product-id]",
  quickViewProductIdAttribute: "data-product-id",
  countMarkerSelector: "[data-saved-items-count]",
  tileNameSelector: "[data-saved-items-name], .card__heading a, .card__heading",
  surfaceRules: [
    { value: "quickview", selector: "quick-add-modal" },
    { value: "recommendations", selector: "product-recommendations" },
    { value: "featured-collection", selector: "slider-component .product-grid" },
    { value: "search", selector: ".template-search" },
    { value: "plp", selector: "#product-grid, .collection" },
  ],
} as const;

export const SELECTOR_KEYS = [
  "tileContainerSelector",
  "heartPlaceholderSelector",
  "priceSelector",
  "formProductIdSelector",
  "variantInputSelector",
  "quickViewSelector",
  "quickViewProductIdSelector",
  "countMarkerSelector",
  "tileNameSelector",
] as const;

export const ATTRIBUTE_KEYS = [
  "priceAmountAttribute",
  "priceCurrencyAttribute",
  "priceMaxAttribute",
  "quickViewProductIdAttribute",
] as const;

const SURFACE_TOKEN = /^[a-z][a-z0-9-]{0,63}$/;
const MARKET_KEY = /^[A-Za-z0-9_-]+$/;

export type UnavailableItemsSetting = "show" | "hide";

export type MarketOverride = {
  enabled?: boolean;
  unavailableItems?: UnavailableItemsSetting;
  retentionDays?: number;
  expiryEnabled?: boolean;
};

export type ProductIdSource = {
  selector: string;
  attribute?: string;
  pattern?: string;
};

export type SurfaceRule = {
  value: string;
  selector: string;
};

export type SettingsDamage = {
  document: boolean;
  savedItemsLimit: boolean;
  unavailableItems: boolean;
  retentionDays: boolean;
  expiryEnabled: boolean;
  markers: boolean;
  footprint: boolean;
  markets: Record<
    string,
    {
      enabled: boolean;
      unavailableItems: boolean;
      retentionDays: boolean;
      expiryEnabled: boolean;
    }
  >;
};

export type ParsedSettings = {
  raw: Record<string, unknown>;
  absent: boolean;
  damage: SettingsDamage;
  savedItemsLimit: number | null;
  unavailableItems: UnavailableItemsSetting | null;
  retentionDays: number | null;
  expiryEnabled: boolean | null;
  markets: Record<string, MarketOverride>;
};

export type ResolvedMarketSettings = {
  enabled: boolean;
  unavailableItems: UnavailableItemsSetting;
  retentionDays: number | null;
  expiryEnabled: boolean | null;
  expirySkip: boolean;
  limit: number | null;
  limitDamaged: boolean;
};

export class SettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsValidationError";
  }
}

function emptyDamage(): SettingsDamage {
  return {
    document: false,
    savedItemsLimit: false,
    unavailableItems: false,
    retentionDays: false,
    expiryEnabled: false,
    markers: false,
    footprint: false,
    markets: {},
  };
}

function marketDamage(damage: SettingsDamage, marketKey: string) {
  if (!damage.markets[marketKey]) {
    damage.markets[marketKey] = {
      enabled: false,
      unavailableItems: false,
      retentionDays: false,
      expiryEnabled: false,
    };
  }
  return damage.markets[marketKey]!;
}

export function isPositiveWholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

export function isValidSelector(selector: string): boolean {
  const text = selector.trim();
  if (!text) return false;
  if (/[{}]/.test(text)) return false;
  let quote = "";
  let square = 0;
  let round = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "[") square += 1;
    if (ch === "]") square -= 1;
    if (ch === "(") round += 1;
    if (ch === ")") round -= 1;
    if (square < 0 || round < 0) return false;
  }
  if (quote || square !== 0 || round !== 0) return false;
  const parts = splitSelectorList(text);
  return (
    parts.length > 0 &&
    parts.every((part) => {
      const branch = part.trim();
      if (!branch) return false;
      if (/:{3,}/.test(branch)) return false;
      if (/^[>+~]/.test(branch) || /[>+~]$/.test(branch)) return false;
      return /[[A-Za-z0-9_#.:*\]]/.test(branch);
    })
  );
}

function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let quote = "";
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector.charAt(i);
    if (quote) {
      current += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "(") depth += 1;
    if (ch === "]" || ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

function parseUnavailable(
  value: unknown,
  onDamage: () => void,
): UnavailableItemsSetting | null {
  if (value === undefined) return DEFAULT_SETTINGS.unavailableItems;
  if (value === "show" || value === "hide") return value;
  onDamage();
  return null;
}

function parseBoolean(
  value: unknown,
  fallback: boolean,
  onDamage: () => void,
): boolean | null {
  if (value === undefined) return fallback;
  if (value === true || value === false) return value;
  onDamage();
  return null;
}

function parseRetention(
  value: unknown,
  fallback: number,
  onDamage: () => void,
): number | null {
  if (value === undefined) return fallback;
  if (isPositiveWholeNumber(value)) return value;
  onDamage();
  return null;
}

function markerDamaged(raw: Record<string, unknown>): boolean {
  for (const key of SELECTOR_KEYS) {
    if (!(key in raw) || raw[key] === undefined) continue;
    if (typeof raw[key] !== "string" || !isValidSelector(raw[key])) return true;
  }
  for (const key of ATTRIBUTE_KEYS) {
    if (!(key in raw) || raw[key] === undefined) continue;
    if (typeof raw[key] !== "string" || !raw[key].trim()) return true;
  }
  if ("productIdSources" in raw && raw.productIdSources !== undefined) {
    if (!Array.isArray(raw.productIdSources) || raw.productIdSources.length === 0) {
      return true;
    }
    for (const source of raw.productIdSources) {
      if (!source || typeof source !== "object" || Array.isArray(source)) return true;
      const record = source as Record<string, unknown>;
      if (typeof record.selector !== "string" || !isValidSelector(record.selector)) {
        return true;
      }
      if (
        record.attribute !== undefined &&
        (typeof record.attribute !== "string" || !record.attribute.trim())
      ) {
        return true;
      }
      if (record.pattern !== undefined) {
        if (typeof record.pattern !== "string" || !record.pattern) return true;
        try {
          new RegExp(record.pattern);
        } catch {
          return true;
        }
      }
    }
  }
  if ("surfaceRules" in raw && raw.surfaceRules !== undefined) {
    if (!Array.isArray(raw.surfaceRules)) return true;
    for (const rule of raw.surfaceRules) {
      if (!rule || typeof rule !== "object" || Array.isArray(rule)) return true;
      const record = rule as Record<string, unknown>;
      if (typeof record.value !== "string" || !SURFACE_TOKEN.test(record.value)) {
        return true;
      }
      if (typeof record.selector !== "string" || !isValidSelector(record.selector)) {
        return true;
      }
    }
  }
  return false;
}

function footprintDamaged(raw: Record<string, unknown>): boolean {
  for (const key of ["heartFootprintWidth", "heartFootprintHeight"] as const) {
    if (!(key in raw) || raw[key] === undefined) continue;
    if (!isPositiveWholeNumber(raw[key])) return true;
  }
  return false;
}

export function parseSettingsDocument(rawValue: string | null): ParsedSettings {
  const damage = emptyDamage();
  if (rawValue == null || rawValue.trim() === "") {
    return {
      raw: {},
      absent: true,
      damage,
      savedItemsLimit: DEFAULT_SETTINGS.savedItemsLimit,
      unavailableItems: DEFAULT_SETTINGS.unavailableItems,
      retentionDays: DEFAULT_SETTINGS.retentionDays,
      expiryEnabled: DEFAULT_SETTINGS.expiryEnabled,
      markets: {},
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue) as unknown;
  } catch {
    damage.document = true;
    logError("settings_damaged", { reason: "unparseable_document" });
    return damagedDocument(damage);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    damage.document = true;
    logError("settings_damaged", { reason: "document_not_object" });
    return damagedDocument(damage);
  }

  const raw = parsed as Record<string, unknown>;
  let savedItemsLimit: number | null = DEFAULT_SETTINGS.savedItemsLimit;
  if ("savedItemsLimit" in raw && raw.savedItemsLimit !== undefined) {
    if (
      !isPositiveWholeNumber(raw.savedItemsLimit) ||
      raw.savedItemsLimit > SYSTEM_MAX
    ) {
      damage.savedItemsLimit = true;
      savedItemsLimit = null;
      logError("settings_damaged", { setting: "savedItemsLimit" });
    } else {
      savedItemsLimit = raw.savedItemsLimit;
    }
  }

  const unavailableItems = parseUnavailable(raw.unavailableItems, () => {
    damage.unavailableItems = true;
    logError("settings_damaged", { setting: "unavailableItems" });
  });
  const retentionDays = parseRetention(
    raw.retentionDays,
    DEFAULT_SETTINGS.retentionDays,
    () => {
      damage.retentionDays = true;
      logError("settings_damaged", { setting: "retentionDays" });
    },
  );
  const expiryEnabled = parseBoolean(
    raw.expiryEnabled,
    DEFAULT_SETTINGS.expiryEnabled,
    () => {
      damage.expiryEnabled = true;
      logError("settings_damaged", { setting: "expiryEnabled" });
    },
  );

  const markets: Record<string, MarketOverride> = {};
  if ("markets" in raw && raw.markets !== undefined) {
    if (!raw.markets || typeof raw.markets !== "object" || Array.isArray(raw.markets)) {
      damage.document = true;
      logError("settings_damaged", { setting: "markets" });
    } else {
      for (const [marketKey, entry] of Object.entries(
        raw.markets as Record<string, unknown>,
      )) {
        if (!MARKET_KEY.test(marketKey)) {
          damage.document = true;
          logError("settings_damaged", { setting: "markets", marketKey });
          continue;
        }
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          const flags = marketDamage(damage, marketKey);
          flags.enabled = true;
          flags.unavailableItems = true;
          flags.retentionDays = true;
          flags.expiryEnabled = true;
          logError("settings_damaged", { setting: "markets", marketKey });
          continue;
        }
        const record = entry as Record<string, unknown>;
        const override: MarketOverride = {};
        if ("enabled" in record && record.enabled !== undefined) {
          if (record.enabled === true || record.enabled === false) {
            override.enabled = record.enabled;
          } else {
            marketDamage(damage, marketKey).enabled = true;
            logError("settings_damaged", { setting: "enabled", marketKey });
          }
        }
        if ("unavailableItems" in record && record.unavailableItems !== undefined) {
          if (record.unavailableItems === "show" || record.unavailableItems === "hide") {
            override.unavailableItems = record.unavailableItems;
          } else {
            marketDamage(damage, marketKey).unavailableItems = true;
            logError("settings_damaged", {
              setting: "unavailableItems",
              marketKey,
            });
          }
        }
        if ("retentionDays" in record && record.retentionDays !== undefined) {
          if (isPositiveWholeNumber(record.retentionDays)) {
            override.retentionDays = record.retentionDays;
          } else {
            marketDamage(damage, marketKey).retentionDays = true;
            logError("settings_damaged", { setting: "retentionDays", marketKey });
          }
        }
        if ("expiryEnabled" in record && record.expiryEnabled !== undefined) {
          if (record.expiryEnabled === true || record.expiryEnabled === false) {
            override.expiryEnabled = record.expiryEnabled;
          } else {
            marketDamage(damage, marketKey).expiryEnabled = true;
            logError("settings_damaged", { setting: "expiryEnabled", marketKey });
          }
        }
        markets[marketKey] = override;
      }
    }
  }

  if (markerDamaged(raw)) {
    damage.markers = true;
    logError("settings_damaged", { setting: "markers" });
  }
  if (footprintDamaged(raw)) {
    damage.footprint = true;
    logError("settings_damaged", { setting: "footprint" });
  }

  return {
    raw,
    absent: false,
    damage,
    savedItemsLimit,
    unavailableItems:
      unavailableItems ??
      (damage.unavailableItems ? DEFAULT_SETTINGS.unavailableItems : null),
    retentionDays,
    expiryEnabled,
    markets,
  };
}

function damagedDocument(damage: SettingsDamage): ParsedSettings {
  damage.savedItemsLimit = true;
  damage.unavailableItems = true;
  damage.retentionDays = true;
  damage.expiryEnabled = true;
  damage.markers = true;
  damage.footprint = true;
  return {
    raw: {},
    absent: false,
    damage,
    savedItemsLimit: null,
    unavailableItems: DEFAULT_SETTINGS.unavailableItems,
    retentionDays: null,
    expiryEnabled: null,
    markets: {},
  };
}

export function settingsAreDamaged(damage: SettingsDamage): boolean {
  if (
    damage.document ||
    damage.savedItemsLimit ||
    damage.unavailableItems ||
    damage.retentionDays ||
    damage.expiryEnabled ||
    damage.markers ||
    damage.footprint
  ) {
    return true;
  }
  return Object.values(damage.markets).some(
    (entry) =>
      entry.enabled ||
      entry.unavailableItems ||
      entry.retentionDays ||
      entry.expiryEnabled,
  );
}

export function resolveMarketSettings(
  parsed: ParsedSettings,
  marketKey: string,
): ResolvedMarketSettings {
  const override = parsed.markets[marketKey] ?? {};
  const marketFlags = parsed.damage.markets[marketKey];

  let enabled = true;
  if (marketFlags?.enabled) {
    enabled = false;
  } else if (override.enabled !== undefined) {
    enabled = override.enabled;
  }

  let unavailableItems: UnavailableItemsSetting = DEFAULT_SETTINGS.unavailableItems;
  if (marketFlags?.unavailableItems) {
    unavailableItems = "show";
  } else if (override.unavailableItems) {
    unavailableItems = override.unavailableItems;
  } else if (parsed.damage.unavailableItems) {
    unavailableItems = "show";
  } else if (parsed.unavailableItems) {
    unavailableItems = parsed.unavailableItems;
  }

  let retentionDays: number | null = parsed.retentionDays;
  let expiryEnabled: boolean | null = parsed.expiryEnabled;
  let expirySkip = parsed.damage.retentionDays || parsed.damage.expiryEnabled;
  if (marketFlags?.retentionDays || marketFlags?.expiryEnabled) {
    expirySkip = true;
    retentionDays = null;
    expiryEnabled = null;
  } else {
    if (override.retentionDays !== undefined) retentionDays = override.retentionDays;
    if (override.expiryEnabled !== undefined) expiryEnabled = override.expiryEnabled;
  }

  return {
    enabled,
    unavailableItems,
    retentionDays,
    expiryEnabled,
    expirySkip: expirySkip || retentionDays == null || expiryEnabled == null,
    limit: parsed.savedItemsLimit,
    limitDamaged: parsed.damage.savedItemsLimit || parsed.savedItemsLimit == null,
  };
}

export function markerValue(
  raw: Record<string, unknown>,
  key: keyof typeof MARKER_DEFAULTS,
): unknown {
  if (!(key in raw) || raw[key] === undefined) return MARKER_DEFAULTS[key];
  return raw[key];
}

export function footprintPixels(
  parsed: ParsedSettings,
): { width: number; height: number } {
  if (parsed.damage.footprint) return { width: 0, height: 0 };
  const width = parsed.raw.heartFootprintWidth;
  const height = parsed.raw.heartFootprintHeight;
  return {
    width: isPositiveWholeNumber(width)
      ? width
      : MARKER_DEFAULTS.heartFootprintWidth,
    height: isPositiveWholeNumber(height)
      ? height
      : MARKER_DEFAULTS.heartFootprintHeight,
  };
}
