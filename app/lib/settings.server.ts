import { adminJson, type AdminGraphqlClient } from "./admin";
import { appendChangeLog } from "./change-log.server";
import { logError, logInfo } from "./log.server";
import {
  DEFAULT_SETTINGS,
  MARKER_DEFAULTS,
  SYSTEM_MAX,
  SettingsValidationError,
  footprintPixels,
  markerValue,
  parseSettingsDocument,
  resolveMarketSettings,
  settingsAreDamaged,
  type ParsedSettings,
  type UnavailableItemsSetting,
} from "./settings-document";
import type { ValidatedSettingsWrite } from "./settings-validate";

export {
  DEFAULT_SETTINGS,
  SYSTEM_MAX,
  SettingsValidationError,
  parseSettingsDocument,
  resolveMarketSettings,
  settingsAreDamaged,
};
export type { ParsedSettings, UnavailableItemsSetting };

export type AppSettings = {
  savedItemsLimit: number;
  systemMax: number;
  unavailableItems: UnavailableItemsSetting;
};

export type StoredSettings = {
  shopId: string;
  rawSettings: string | null;
  compareDigest: string | null;
  parsed: ParsedSettings;
};

const SHOP_SETTINGS_QUERY = `#graphql
  query ShopSavedItemsSettings {
    shop {
      id
      metafield(namespace: "$app", key: "settings") {
        value
        compareDigest
      }
    }
  }
`;

const SET_SETTINGS_MUTATION = `#graphql
  mutation SetShopSavedItemsSettings($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        key
        value
        compareDigest
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export class SettingsConflictError extends Error {
  constructor() {
    super("settings changed since you opened this page");
    this.name = "SettingsConflictError";
  }
}

export class SettingsIdentityError extends Error {
  constructor() {
    super("This session has no staff identity, so settings cannot be changed");
    this.name = "SettingsIdentityError";
  }
}

export class SettingsWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsWriteError";
  }
}

async function readShop(admin: AdminGraphqlClient): Promise<{
  shopId: string;
  rawSettings: string | null;
  compareDigest: string | null;
}> {
  const data = await adminJson<{
    shop: {
      id: string;
      metafield: { value: string; compareDigest: string } | null;
    };
  }>(admin, SHOP_SETTINGS_QUERY);
  return {
    shopId: data.shop.id,
    rawSettings: data.shop.metafield?.value ?? null,
    compareDigest: data.shop.metafield?.compareDigest ?? null,
  };
}

export async function readStoredSettings(
  admin: AdminGraphqlClient,
): Promise<StoredSettings> {
  const current = await readShop(admin);
  return {
    ...current,
    parsed: parseSettingsDocument(current.rawSettings),
  };
}

export async function readSettings(
  admin: AdminGraphqlClient,
): Promise<AppSettings> {
  const current = await readStoredSettings(admin);
  if (current.parsed.damage.savedItemsLimit || current.parsed.savedItemsLimit == null) {
    throw new SettingsValidationError("savedItemsLimit is damaged");
  }
  return {
    savedItemsLimit: current.parsed.savedItemsLimit,
    systemMax: SYSTEM_MAX,
    unavailableItems:
      current.parsed.unavailableItems ?? DEFAULT_SETTINGS.unavailableItems,
  };
}

export async function readSettingsDocument(
  admin: AdminGraphqlClient,
): Promise<Record<string, unknown>> {
  const current = await readStoredSettings(admin);
  if (current.parsed.absent) return { ...DEFAULT_SETTINGS };
  if (current.parsed.damage.document) {
    throw new SettingsValidationError("settings document is damaged");
  }
  return current.parsed.raw;
}

export function validateSettings(input: {
  savedItemsLimit: number;
  systemMax?: number;
  unavailableItems?: unknown;
}): AppSettings {
  if (!Number.isInteger(input.savedItemsLimit)) {
    throw new SettingsValidationError(
      "savedItemsLimit must be an integer number of items",
    );
  }
  if (input.savedItemsLimit > SYSTEM_MAX) {
    throw new SettingsValidationError(
      `savedItemsLimit ${input.savedItemsLimit} exceeds the system maximum of ${SYSTEM_MAX}`,
    );
  }
  if (input.savedItemsLimit < 1) {
    throw new SettingsValidationError("savedItemsLimit must be at least 1");
  }
  const unavailableItems =
    input.unavailableItems === undefined
      ? DEFAULT_SETTINGS.unavailableItems
      : input.unavailableItems;
  if (unavailableItems !== "show" && unavailableItems !== "hide") {
    throw new SettingsValidationError(
      "unavailableItems must be exactly show or hide",
    );
  }
  return {
    savedItemsLimit: input.savedItemsLimit,
    systemMax: SYSTEM_MAX,
    unavailableItems,
  };
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function currentComparable(parsed: ParsedSettings): Record<string, unknown> {
  return {
    savedItemsLimit:
      parsed.savedItemsLimit ?? DEFAULT_SETTINGS.savedItemsLimit,
    unavailableItems:
      parsed.unavailableItems ?? DEFAULT_SETTINGS.unavailableItems,
    retentionDays: parsed.retentionDays ?? DEFAULT_SETTINGS.retentionDays,
    expiryEnabled: parsed.expiryEnabled ?? DEFAULT_SETTINGS.expiryEnabled,
    markets: parsed.markets,
    tileContainerSelector: markerValue(parsed.raw, "tileContainerSelector"),
    productIdSources: markerValue(parsed.raw, "productIdSources"),
    heartPlaceholderSelector: markerValue(parsed.raw, "heartPlaceholderSelector"),
    heartFootprintWidth: footprintPixels(parsed).width || MARKER_DEFAULTS.heartFootprintWidth,
    heartFootprintHeight:
      footprintPixels(parsed).height || MARKER_DEFAULTS.heartFootprintHeight,
    priceSelector: markerValue(parsed.raw, "priceSelector"),
    priceAmountAttribute: markerValue(parsed.raw, "priceAmountAttribute"),
    priceCurrencyAttribute: markerValue(parsed.raw, "priceCurrencyAttribute"),
    priceMaxAttribute: markerValue(parsed.raw, "priceMaxAttribute"),
    formProductIdSelector: markerValue(parsed.raw, "formProductIdSelector"),
    variantInputSelector: markerValue(parsed.raw, "variantInputSelector"),
    quickViewSelector: markerValue(parsed.raw, "quickViewSelector"),
    quickViewProductIdSelector: markerValue(parsed.raw, "quickViewProductIdSelector"),
    quickViewProductIdAttribute: markerValue(
      parsed.raw,
      "quickViewProductIdAttribute",
    ),
    countMarkerSelector: markerValue(parsed.raw, "countMarkerSelector"),
    tileNameSelector: markerValue(parsed.raw, "tileNameSelector"),
    surfaceRules: markerValue(parsed.raw, "surfaceRules"),
  };
}

type PendingChange = {
  setting: string;
  market: string | null;
  oldValue: unknown;
  newValue: unknown;
};

function collectChanges(
  parsed: ParsedSettings,
  next: ValidatedSettingsWrite,
): PendingChange[] {
  const current = currentComparable(parsed);
  const changes: PendingChange[] = [];
  const globals: Array<[string, unknown, unknown]> = [
    ["savedItemsLimit", current.savedItemsLimit, next.savedItemsLimit],
    ["unavailableItems", current.unavailableItems, next.unavailableItems],
    ["retentionDays", current.retentionDays, next.retentionDays],
    ["expiryEnabled", current.expiryEnabled, next.expiryEnabled],
  ];
  for (const [setting, oldValue, newValue] of globals) {
    if (!sameValue(oldValue, newValue)) {
      changes.push({ setting, market: null, oldValue, newValue });
    }
  }

  const marketKeys = new Set([
    ...Object.keys(parsed.markets),
    ...Object.keys(next.markets),
  ]);
  for (const marketKey of marketKeys) {
    const before = parsed.markets[marketKey] ?? {};
    const after = next.markets[marketKey] ?? {};
    for (const field of [
      "enabled",
      "unavailableItems",
      "retentionDays",
      "expiryEnabled",
    ] as const) {
      const oldValue = before[field] ?? null;
      const newValue = after[field] ?? null;
      if (!sameValue(oldValue, newValue)) {
        changes.push({
          setting: field,
          market: marketKey,
          oldValue,
          newValue,
        });
      }
    }
  }

  for (const [setting, newValue] of Object.entries(next.markers)) {
    const oldValue = current[setting];
    if (!sameValue(oldValue, newValue)) {
      changes.push({ setting, market: null, oldValue, newValue });
    }
  }
  return changes;
}

function nextDocument(
  previous: Record<string, unknown>,
  next: ValidatedSettingsWrite,
): Record<string, unknown> {
  const stored: Record<string, unknown> = {
    ...previous,
    savedItemsLimit: next.savedItemsLimit,
    systemMax: SYSTEM_MAX,
    unavailableItems: next.unavailableItems,
    retentionDays: next.retentionDays,
    expiryEnabled: next.expiryEnabled,
    ...next.markers,
  };
  if (Object.keys(next.markets).length) stored.markets = next.markets;
  else delete stored.markets;
  return stored;
}

async function writeShopSettings(
  admin: AdminGraphqlClient,
  shopId: string,
  value: Record<string, unknown>,
  compareDigest: string | null,
): Promise<void> {
  const result = await adminJson<{
    metafieldsSet: {
      userErrors: Array<{ message: string; code?: string | null }>;
    };
  }>(admin, SET_SETTINGS_MUTATION, {
    metafields: [
      {
        ownerId: shopId,
        namespace: "$app",
        key: "settings",
        type: "json",
        value: JSON.stringify(value),
        compareDigest,
      },
    ],
  });
  if (!result.metafieldsSet.userErrors.length) return;
  if (
    result.metafieldsSet.userErrors.some((error) => error.code === "STALE_OBJECT")
  ) {
    throw new SettingsConflictError();
  }
  throw new SettingsWriteError(
    result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

export async function saveSettings(input: {
  admin: AdminGraphqlClient;
  actor: string | null | undefined;
  version: string | null;
  write: ValidatedSettingsWrite;
}): Promise<{ changed: number }> {
  if (!input.actor) {
    throw new SettingsIdentityError();
  }

  const current = await readStoredSettings(input.admin);
  if ((current.compareDigest ?? null) !== (input.version || null)) {
    throw new SettingsConflictError();
  }

  const changes = collectChanges(current.parsed, input.write);
  if (!changes.length) return { changed: 0 };

  const occurredAt = new Date().toISOString();
  for (const change of changes) {
    await appendChangeLog(input.admin, {
      actor: input.actor,
      occurredAt,
      summary: change.market
        ? `${change.setting} for market ${change.market}`
        : change.setting,
      details: {
        setting: change.setting,
        market: change.market,
        oldValue: change.oldValue,
        newValue: change.newValue,
        status: "recorded",
      },
    });
  }

  const previous =
    current.rawSettings && current.rawSettings.trim()
      ? current.parsed.raw
      : {};
  try {
    await writeShopSettings(
      input.admin,
      current.shopId,
      nextDocument(previous, input.write),
      current.compareDigest,
    );
  } catch (error) {
    for (const change of changes) {
      await appendChangeLog(input.admin, {
        actor: input.actor,
        summary: `${change.setting} not applied`,
        details: {
          setting: change.setting,
          market: change.market,
          oldValue: change.oldValue,
          newValue: change.newValue,
          status: "not_applied",
        },
      });
    }
    logError("settings_write_failed_after_log", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  logInfo("settings_written", { changes: changes.length });
  return { changed: changes.length };
}

export async function writeSettings(
  admin: AdminGraphqlClient,
  input: {
    savedItemsLimit: number;
    systemMax?: number;
    unavailableItems?: unknown;
  },
): Promise<AppSettings> {
  const current = await readStoredSettings(admin);
  const settings = validateSettings({
    savedItemsLimit: input.savedItemsLimit,
    systemMax: input.systemMax,
    unavailableItems:
      input.unavailableItems === undefined
        ? current.parsed.unavailableItems ?? DEFAULT_SETTINGS.unavailableItems
        : input.unavailableItems,
  });
  const previous =
    current.rawSettings && current.rawSettings.trim() ? current.parsed.raw : {};
  await writeShopSettings(
    admin,
    current.shopId,
    { ...previous, ...settings },
    current.compareDigest,
  );
  logInfo("settings_written", { ...settings });
  return settings;
}

export async function ensureDefaultSettings(
  admin: AdminGraphqlClient,
): Promise<{ settings: AppSettings; created: boolean }> {
  try {
    const current = await readShop(admin);
    if (current.rawSettings) {
      return { settings: await readSettings(admin), created: false };
    }
    const settings = await writeSettings(admin, DEFAULT_SETTINGS);
    logInfo("settings_defaults_created", { ...settings });
    return { settings, created: true };
  } catch (error) {
    logError("settings_ensure_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
