import { logError } from "./log.server";
import { isValidSelector } from "./selector.server";

export { isValidSelector };

export const SYSTEM_MAX = 500;

export const DEFAULT_SETTINGS = {
  savedItemsLimit: 250,
  systemMax: SYSTEM_MAX,
  unavailableItems: "show" as const,
  retentionDays: 365,
  expiryEnabled: true,
  importBatchRetentionDays: 90,
  sendImportEvents: false,
  klaviyoEnabled: true,
  klaviyoOutboxRetentionDays: 7,
  outboxPendingFaultHours: 24,
  accountBlockLive: false,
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
  klaviyoEnabled?: boolean;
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
  importBatchRetentionDays: boolean;
  sendImportEvents: boolean;
  klaviyoEnabled: boolean;
  klaviyoOutboxRetentionDays: boolean;
  outboxPendingFaultHours: boolean;
  accountBlockLive: boolean;
  accountBlockWording: boolean;
  markers: boolean;
  footprint: boolean;
  markets: Record<
    string,
    {
      enabled: boolean;
      unavailableItems: boolean;
      retentionDays: boolean;
      expiryEnabled: boolean;
      klaviyoEnabled: boolean;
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
  importBatchRetentionDays: number | null;
  sendImportEvents: boolean | null;
  klaviyoEnabled: boolean | null;
  klaviyoOutboxRetentionDays: number | null;
  outboxPendingFaultHours: number | null;
  accountBlockLive: boolean;
  accountBlockWording: Record<string, AccountBlockWording>;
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
  klaviyoEnabled: boolean;
  klaviyoDamaged: boolean;
};

export const ACCOUNT_BLOCK_WORDING_KEYS = [
  "heading",
  "explanation",
  "on",
  "off",
  "pending",
  "noConsent",
  "noConsentHint",
  "turnOn",
  "turnOff",
  "damaged",
] as const;

export type AccountBlockWording = {
  heading: string;
  explanation: string;
  on: string;
  off: string;
  pending: string;
  noConsent: string;
  noConsentHint: string;
  turnOn: string;
  turnOff: string;
  damaged: string;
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
    importBatchRetentionDays: false,
    sendImportEvents: false,
    klaviyoEnabled: false,
    klaviyoOutboxRetentionDays: false,
    outboxPendingFaultHours: false,
    accountBlockLive: false,
    accountBlockWording: false,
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
      klaviyoEnabled: false,
    };
  }
  return damage.markets[marketKey]!;
}

export const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function parseWordingEntry(value: unknown): AccountBlockWording | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const copy = {} as AccountBlockWording;
  for (const key of ACCOUNT_BLOCK_WORDING_KEYS) {
    if (typeof record[key] !== "string" || !record[key].trim()) return null;
    copy[key] = record[key].trim();
  }
  return copy;
}

export function parseAccountBlockWording(
  value: unknown,
  onDamage: () => void,
): Record<string, AccountBlockWording> | null {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    onDamage();
    return null;
  }
  const wording: Record<string, AccountBlockWording> = {};
  for (const [language, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!LANGUAGE_TAG.test(language)) {
      onDamage();
      return null;
    }
    const parsed = parseWordingEntry(entry);
    if (!parsed) {
      onDamage();
      return null;
    }
    wording[language] = parsed;
  }
  return wording;
}

function wordingForLanguage(
  wording: Record<string, AccountBlockWording>,
  language: string | null,
): AccountBlockWording | null {
  if (!language) return null;
  const exact = wording[language] ?? wording[language.toLowerCase()];
  if (exact) return exact;
  const match = Object.entries(wording).find(
    ([key]) => key.toLowerCase() === language.toLowerCase(),
  );
  return match ? match[1] : null;
}

export function accountBlockWordingFor(
  parsed: ParsedSettings,
  shopperLanguage: string | null,
  defaultLanguage: string | null,
): { language: string; copy: AccountBlockWording } | null {
  if (parsed.damage.accountBlockWording) return null;
  const shopper = wordingForLanguage(parsed.accountBlockWording, shopperLanguage);
  if (shopper && shopperLanguage) {
    return { language: shopperLanguage, copy: shopper };
  }
  const fallback = wordingForLanguage(parsed.accountBlockWording, defaultLanguage);
  if (fallback && defaultLanguage) {
    return { language: defaultLanguage, copy: fallback };
  }
  return null;
}

export function isPositiveWholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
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
      importBatchRetentionDays: DEFAULT_SETTINGS.importBatchRetentionDays,
      sendImportEvents: DEFAULT_SETTINGS.sendImportEvents,
      klaviyoEnabled: DEFAULT_SETTINGS.klaviyoEnabled,
      klaviyoOutboxRetentionDays: DEFAULT_SETTINGS.klaviyoOutboxRetentionDays,
      outboxPendingFaultHours: DEFAULT_SETTINGS.outboxPendingFaultHours,
      accountBlockLive: DEFAULT_SETTINGS.accountBlockLive,
      accountBlockWording: {},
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
  const importBatchRetentionDays = parseRetention(
    raw.importBatchRetentionDays,
    DEFAULT_SETTINGS.importBatchRetentionDays,
    () => {
      damage.importBatchRetentionDays = true;
      logError("settings_damaged", { setting: "importBatchRetentionDays" });
    },
  );
  const sendImportEvents = parseBoolean(
    raw.sendImportEvents,
    DEFAULT_SETTINGS.sendImportEvents,
    () => {
      damage.sendImportEvents = true;
      logError("settings_damaged", { setting: "sendImportEvents" });
    },
  );
  const klaviyoEnabled = parseBoolean(
    raw.klaviyoEnabled,
    DEFAULT_SETTINGS.klaviyoEnabled,
    () => {
      damage.klaviyoEnabled = true;
      logError("settings_damaged", { setting: "klaviyoEnabled" });
    },
  );
  const klaviyoOutboxRetentionDays = parseRetention(
    raw.klaviyoOutboxRetentionDays,
    DEFAULT_SETTINGS.klaviyoOutboxRetentionDays,
    () => {
      damage.klaviyoOutboxRetentionDays = true;
      logError("settings_damaged", { setting: "klaviyoOutboxRetentionDays" });
    },
  );
  const outboxPendingFaultHours = parseRetention(
    raw.outboxPendingFaultHours,
    DEFAULT_SETTINGS.outboxPendingFaultHours,
    () => {
      damage.outboxPendingFaultHours = true;
      logError("settings_damaged", { setting: "outboxPendingFaultHours" });
    },
  );
  const accountBlockLive = parseBoolean(
    raw.accountBlockLive,
    DEFAULT_SETTINGS.accountBlockLive,
    () => {
      damage.accountBlockLive = true;
      logError("settings_damaged", { setting: "accountBlockLive" });
    },
  );
  const accountBlockWording =
    parseAccountBlockWording(raw.accountBlockWording, () => {
      damage.accountBlockWording = true;
      logError("settings_damaged", { setting: "accountBlockWording" });
    }) ?? {};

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
          flags.klaviyoEnabled = true;
          logError("settings_damaged", { setting: "markets", marketKey });
          continue;
        }
        const record = entry as Record<string, unknown>;
        const override: MarketOverride = {};
        if ("enabled" in record) {
          if (record.enabled === true || record.enabled === false) {
            override.enabled = record.enabled;
          } else {
            marketDamage(damage, marketKey).enabled = true;
            logError("settings_damaged", { setting: "enabled", marketKey });
          }
        }
        if ("unavailableItems" in record) {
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
        if ("retentionDays" in record) {
          if (isPositiveWholeNumber(record.retentionDays)) {
            override.retentionDays = record.retentionDays;
          } else {
            marketDamage(damage, marketKey).retentionDays = true;
            logError("settings_damaged", { setting: "retentionDays", marketKey });
          }
        }
        if ("expiryEnabled" in record) {
          if (record.expiryEnabled === true || record.expiryEnabled === false) {
            override.expiryEnabled = record.expiryEnabled;
          } else {
            marketDamage(damage, marketKey).expiryEnabled = true;
            logError("settings_damaged", { setting: "expiryEnabled", marketKey });
          }
        }
        if ("klaviyoEnabled" in record) {
          if (record.klaviyoEnabled === true || record.klaviyoEnabled === false) {
            override.klaviyoEnabled = record.klaviyoEnabled;
          } else {
            marketDamage(damage, marketKey).klaviyoEnabled = true;
            logError("settings_damaged", { setting: "klaviyoEnabled", marketKey });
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
    importBatchRetentionDays,
    sendImportEvents,
    klaviyoEnabled,
    klaviyoOutboxRetentionDays,
    outboxPendingFaultHours,
    accountBlockLive:
      accountBlockLive ??
      (damage.accountBlockLive ? DEFAULT_SETTINGS.accountBlockLive : false),
    accountBlockWording,
    markets,
  };
}

function damagedDocument(damage: SettingsDamage): ParsedSettings {
  damage.savedItemsLimit = true;
  damage.unavailableItems = true;
  damage.retentionDays = true;
  damage.expiryEnabled = true;
  damage.importBatchRetentionDays = true;
  damage.sendImportEvents = true;
  damage.klaviyoEnabled = true;
  damage.klaviyoOutboxRetentionDays = true;
  damage.outboxPendingFaultHours = true;
  damage.accountBlockLive = true;
  damage.accountBlockWording = true;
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
    importBatchRetentionDays: null,
    sendImportEvents: null,
    klaviyoEnabled: null,
    klaviyoOutboxRetentionDays: null,
    outboxPendingFaultHours: null,
    accountBlockLive: false,
    accountBlockWording: {},
    markets: {},
  };
}

export function settingsDamageCount(damage: SettingsDamage): number {
  let count = 0;
  const flags: Array<keyof Omit<SettingsDamage, "markets">> = [
    "document",
    "savedItemsLimit",
    "unavailableItems",
    "retentionDays",
    "expiryEnabled",
    "importBatchRetentionDays",
    "sendImportEvents",
    "klaviyoEnabled",
    "klaviyoOutboxRetentionDays",
    "outboxPendingFaultHours",
    "accountBlockLive",
    "accountBlockWording",
    "markers",
    "footprint",
  ];
  for (const flag of flags) {
    if (damage[flag]) count += 1;
  }
  for (const entry of Object.values(damage.markets)) {
    if (entry.enabled) count += 1;
    if (entry.unavailableItems) count += 1;
    if (entry.retentionDays) count += 1;
    if (entry.expiryEnabled) count += 1;
    if (entry.klaviyoEnabled) count += 1;
  }
  return count;
}

export function settingsAreDamaged(damage: SettingsDamage): boolean {
  return settingsDamageCount(damage) > 0;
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
  let expirySkip = false;
  if (marketFlags?.retentionDays) {
    expirySkip = true;
    retentionDays = null;
  } else if (override.retentionDays !== undefined) {
    retentionDays = override.retentionDays;
  } else if (parsed.damage.retentionDays) {
    expirySkip = true;
    retentionDays = null;
  }
  if (marketFlags?.expiryEnabled) {
    expirySkip = true;
    expiryEnabled = null;
  } else if (override.expiryEnabled !== undefined) {
    expiryEnabled = override.expiryEnabled;
  } else if (parsed.damage.expiryEnabled) {
    expirySkip = true;
    expiryEnabled = null;
  }

  let klaviyoEnabled = DEFAULT_SETTINGS.klaviyoEnabled;
  let klaviyoDamaged = false;
  if (marketFlags?.klaviyoEnabled) {
    klaviyoEnabled = false;
    klaviyoDamaged = true;
  } else if (override.klaviyoEnabled !== undefined) {
    klaviyoEnabled = override.klaviyoEnabled;
  } else if (parsed.damage.klaviyoEnabled || parsed.klaviyoEnabled == null) {
    klaviyoEnabled = false;
    klaviyoDamaged = true;
  } else {
    klaviyoEnabled = parsed.klaviyoEnabled;
  }

  return {
    enabled,
    unavailableItems,
    retentionDays,
    expiryEnabled,
    expirySkip: expirySkip || retentionDays == null || expiryEnabled == null,
    limit: parsed.savedItemsLimit,
    limitDamaged: parsed.damage.savedItemsLimit || parsed.savedItemsLimit == null,
    klaviyoEnabled,
    klaviyoDamaged,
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
