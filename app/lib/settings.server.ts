import { adminJson, type AdminGraphqlClient } from "./admin";
import {
  adminJsonWithCost,
  type ThrottleStatus,
} from "./admin-cost.server";
import { appendChangeLog } from "./change-log.server";
import { settleDefinitionCreate } from "./definition-create.server";
import { logError, logInfo } from "./log.server";
import {
  DEFAULT_SETTINGS,
  MARKER_DEFAULTS,
  SYSTEM_MAX,
  SettingsValidationError,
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

const SETTINGS_DEFINITION_QUERY = `#graphql
  query ShopSettingsDefinition {
    metafieldDefinitions(
      first: 1
      ownerType: SHOP
      namespace: "$app"
      key: "settings"
    ) {
      nodes {
        id
      }
    }
  }
`;

const CREATE_SETTINGS_DEFINITION_MUTATION = `#graphql
  mutation CreateShopSettingsDefinition(
    $definition: MetafieldDefinitionInput!
  ) {
    metafieldDefinitionCreate(definition: $definition) {
      createdDefinition {
        id
      }
      userErrors {
        field
        message
        code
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

type SettingsRequest = <T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
) => Promise<T>;

async function readShop(
  admin: AdminGraphqlClient,
  request: SettingsRequest = adminJson,
): Promise<{
  shopId: string;
  rawSettings: string | null;
  compareDigest: string | null;
}> {
  const data = await request<{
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
  request: SettingsRequest = adminJson,
): Promise<StoredSettings> {
  const current = await readShop(admin, request);
  return {
    ...current,
    parsed: parseSettingsDocument(current.rawSettings),
  };
}

export async function readStoredSettingsWithCost(
  admin: AdminGraphqlClient,
): Promise<StoredSettings & { throttleStatus: ThrottleStatus | null }> {
  const result = await adminJsonWithCost<{
    shop: {
      id: string;
      metafield: { value: string; compareDigest: string } | null;
    };
  }>(admin, SHOP_SETTINGS_QUERY);
  const current = {
    shopId: result.data.shop.id,
    rawSettings: result.data.shop.metafield?.value ?? null,
    compareDigest: result.data.shop.metafield?.compareDigest ?? null,
  };
  return {
    ...current,
    parsed: parseSettingsDocument(current.rawSettings),
    throttleStatus: result.throttleStatus,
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
  request: SettingsRequest = adminJson,
): Promise<Record<string, unknown>> {
  const current = await readStoredSettings(admin, request);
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

function storedOrDefault(
  raw: Record<string, unknown>,
  key: string,
  fallback: unknown,
): unknown {
  return key in raw ? raw[key] : fallback;
}

function currentComparable(parsed: ParsedSettings): Record<string, unknown> {
  const raw = parsed.absent ? {} : parsed.raw;
  return {
    savedItemsLimit: storedOrDefault(
      raw,
      "savedItemsLimit",
      DEFAULT_SETTINGS.savedItemsLimit,
    ),
    unavailableItems: storedOrDefault(
      raw,
      "unavailableItems",
      DEFAULT_SETTINGS.unavailableItems,
    ),
    retentionDays: storedOrDefault(
      raw,
      "retentionDays",
      DEFAULT_SETTINGS.retentionDays,
    ),
    expiryEnabled: storedOrDefault(
      raw,
      "expiryEnabled",
      DEFAULT_SETTINGS.expiryEnabled,
    ),
    importBatchRetentionDays: storedOrDefault(
      raw,
      "importBatchRetentionDays",
      DEFAULT_SETTINGS.importBatchRetentionDays,
    ),
    sendImportEvents: storedOrDefault(
      raw,
      "sendImportEvents",
      DEFAULT_SETTINGS.sendImportEvents,
    ),
    klaviyoEnabled: storedOrDefault(
      raw,
      "klaviyoEnabled",
      DEFAULT_SETTINGS.klaviyoEnabled,
    ),
    klaviyoOutboxRetentionDays: storedOrDefault(
      raw,
      "klaviyoOutboxRetentionDays",
      DEFAULT_SETTINGS.klaviyoOutboxRetentionDays,
    ),
    outboxPendingFaultHours: storedOrDefault(
      raw,
      "outboxPendingFaultHours",
      DEFAULT_SETTINGS.outboxPendingFaultHours,
    ),
    accountBlockWording: storedOrDefault(raw, "accountBlockWording", {}),
    markets: raw.markets,
    tileContainerSelector: storedOrDefault(
      raw,
      "tileContainerSelector",
      MARKER_DEFAULTS.tileContainerSelector,
    ),
    productIdSources: storedOrDefault(
      raw,
      "productIdSources",
      MARKER_DEFAULTS.productIdSources,
    ),
    heartPlaceholderSelector: storedOrDefault(
      raw,
      "heartPlaceholderSelector",
      MARKER_DEFAULTS.heartPlaceholderSelector,
    ),
    heartFootprintWidth: storedOrDefault(
      raw,
      "heartFootprintWidth",
      MARKER_DEFAULTS.heartFootprintWidth,
    ),
    heartFootprintHeight: storedOrDefault(
      raw,
      "heartFootprintHeight",
      MARKER_DEFAULTS.heartFootprintHeight,
    ),
    priceSelector: storedOrDefault(
      raw,
      "priceSelector",
      MARKER_DEFAULTS.priceSelector,
    ),
    priceAmountAttribute: storedOrDefault(
      raw,
      "priceAmountAttribute",
      MARKER_DEFAULTS.priceAmountAttribute,
    ),
    priceCurrencyAttribute: storedOrDefault(
      raw,
      "priceCurrencyAttribute",
      MARKER_DEFAULTS.priceCurrencyAttribute,
    ),
    priceMaxAttribute: storedOrDefault(
      raw,
      "priceMaxAttribute",
      MARKER_DEFAULTS.priceMaxAttribute,
    ),
    formProductIdSelector: storedOrDefault(
      raw,
      "formProductIdSelector",
      MARKER_DEFAULTS.formProductIdSelector,
    ),
    variantInputSelector: storedOrDefault(
      raw,
      "variantInputSelector",
      MARKER_DEFAULTS.variantInputSelector,
    ),
    quickViewSelector: storedOrDefault(
      raw,
      "quickViewSelector",
      MARKER_DEFAULTS.quickViewSelector,
    ),
    quickViewProductIdSelector: storedOrDefault(
      raw,
      "quickViewProductIdSelector",
      MARKER_DEFAULTS.quickViewProductIdSelector,
    ),
    quickViewProductIdAttribute: storedOrDefault(
      raw,
      "quickViewProductIdAttribute",
      MARKER_DEFAULTS.quickViewProductIdAttribute,
    ),
    countMarkerSelector: storedOrDefault(
      raw,
      "countMarkerSelector",
      MARKER_DEFAULTS.countMarkerSelector,
    ),
    tileNameSelector: storedOrDefault(
      raw,
      "tileNameSelector",
      MARKER_DEFAULTS.tileNameSelector,
    ),
    surfaceRules: storedOrDefault(
      raw,
      "surfaceRules",
      MARKER_DEFAULTS.surfaceRules,
    ),
  };
}

type PendingChange = {
  setting: string;
  market: string | null;
  oldValue: unknown;
  newValue: unknown;
  oldPresent?: boolean;
  newPresent?: boolean;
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
    [
      "importBatchRetentionDays",
      current.importBatchRetentionDays,
      next.importBatchRetentionDays,
    ],
    ["sendImportEvents", current.sendImportEvents, next.sendImportEvents],
    ["klaviyoEnabled", current.klaviyoEnabled, next.klaviyoEnabled],
    [
      "klaviyoOutboxRetentionDays",
      current.klaviyoOutboxRetentionDays,
      next.klaviyoOutboxRetentionDays,
    ],
    [
      "outboxPendingFaultHours",
      current.outboxPendingFaultHours,
      next.outboxPendingFaultHours,
    ],
    [
      "accountBlockWording",
      current.accountBlockWording,
      next.accountBlockWording,
    ],
  ];
  if ("klaviyoListId" in parsed.raw) {
    changes.push({
      setting: "klaviyoListId",
      market: null,
      oldValue: parsed.raw.klaviyoListId,
      newValue: null,
      oldPresent: true,
      newPresent: false,
    });
  }
  if ("backInStockConsentLabels" in parsed.raw) {
    changes.push({
      setting: "backInStockConsentLabels",
      market: null,
      oldValue: parsed.raw.backInStockConsentLabels,
      newValue: null,
      oldPresent: true,
      newPresent: false,
    });
  }
  if ("accountBlockLive" in parsed.raw) {
    changes.push({
      setting: "accountBlockLive",
      market: null,
      oldValue: parsed.raw.accountBlockLive,
      newValue: null,
      oldPresent: true,
      newPresent: false,
    });
  }
  for (const [setting, oldValue, newValue] of globals) {
    if (!sameValue(oldValue, newValue)) {
      changes.push({ setting, market: null, oldValue, newValue });
    }
  }

  const rawMarketsValue = parsed.raw.markets;
  const rawMarkets =
    rawMarketsValue &&
    typeof rawMarketsValue === "object" &&
    !Array.isArray(rawMarketsValue)
      ? (rawMarketsValue as Record<string, unknown>)
      : null;
  if ("markets" in parsed.raw && rawMarketsValue !== undefined && !rawMarkets) {
    changes.push({
      setting: "markets",
      market: null,
      oldValue: rawMarketsValue,
      newValue: Object.keys(next.markets).length ? next.markets : null,
      oldPresent: true,
      newPresent: Object.keys(next.markets).length > 0,
    });
  }
  const marketKeys = new Set([
    ...Object.keys(rawMarkets ?? {}),
    ...Object.keys(parsed.markets),
    ...Object.keys(next.markets),
  ]);
  for (const marketKey of marketKeys) {
    const storedEntry = rawMarkets ? rawMarkets[marketKey] : undefined;
    const entryPresent = Boolean(rawMarkets && marketKey in rawMarkets);
    const entryIsObject = Boolean(
      storedEntry &&
        typeof storedEntry === "object" &&
        !Array.isArray(storedEntry),
    );
    if (entryPresent && !entryIsObject) {
      const nextEntry = next.markets[marketKey];
      changes.push({
        setting: "markets",
        market: marketKey,
        oldValue: storedEntry ?? null,
        newValue: nextEntry ?? null,
        oldPresent: true,
        newPresent: nextEntry !== undefined,
      });
      continue;
    }
    const rawEntry = entryIsObject
      ? (storedEntry as Record<string, unknown>)
      : {};
    const after = next.markets[marketKey] ?? {};
    for (const field of [
      "enabled",
      "unavailableItems",
      "retentionDays",
      "expiryEnabled",
      "klaviyoEnabled",
    ] as const) {
      const oldPresent = field in rawEntry;
      const newPresent = field in after;
      const oldValue = oldPresent ? rawEntry[field] : null;
      const newValue = newPresent ? after[field] : null;
      if (oldPresent !== newPresent || !sameValue(oldValue, newValue)) {
        changes.push({
          setting: field,
          market: marketKey,
          oldValue,
          newValue,
          oldPresent,
          newPresent,
        });
      }
    }
    if ("backInStockConsentLabels" in rawEntry) {
      changes.push({
        setting: "backInStockConsentLabels",
        market: marketKey,
        oldValue: rawEntry.backInStockConsentLabels,
        newValue: null,
        oldPresent: true,
        newPresent: false,
      });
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
    importBatchRetentionDays: next.importBatchRetentionDays,
    sendImportEvents: next.sendImportEvents,
    klaviyoEnabled: next.klaviyoEnabled,
    klaviyoOutboxRetentionDays: next.klaviyoOutboxRetentionDays,
    outboxPendingFaultHours: next.outboxPendingFaultHours,
    accountBlockWording: next.accountBlockWording,
    ...next.markers,
  };
  delete stored.klaviyoListId;
  delete stored.backInStockConsentLabels;
  delete stored.accountBlockLive;
  if (Object.keys(next.markets).length) stored.markets = next.markets;
  else delete stored.markets;
  return stored;
}

export const SETTINGS_DEFINITION_TYPE = "$app:settings";

export async function ensureSettingsDefinition(
  admin: AdminGraphqlClient,
): Promise<void> {
  const existing = await adminJson<{
    metafieldDefinitions: { nodes: Array<{ id: string }> };
  }>(admin, SETTINGS_DEFINITION_QUERY);
  if (existing.metafieldDefinitions.nodes.length > 0) return;

  const created = await adminJson<{
    metafieldDefinitionCreate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CREATE_SETTINGS_DEFINITION_MUTATION, {
    definition: {
      name: "Saved items settings",
      namespace: "$app",
      key: "settings",
      type: "json",
      ownerType: "SHOP",
      description: "App settings document: launch limit and system maximum",
      access: {
        admin: "MERCHANT_READ",
      },
    },
  });

  settleDefinitionCreate(
    SETTINGS_DEFINITION_TYPE,
    created.metafieldDefinitionCreate.userErrors,
    (message) => new SettingsWriteError(message),
  );
}

async function writeShopSettings(
  admin: AdminGraphqlClient,
  shopId: string,
  value: Record<string, unknown>,
  compareDigest: string | null,
): Promise<void> {
  await ensureSettingsDefinition(admin);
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
        oldPresent: change.oldPresent,
        newPresent: change.newPresent,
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
          oldPresent: change.oldPresent,
          newPresent: change.newPresent,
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
    try {
      await writeShopSettings(
        admin,
        current.shopId,
        { ...DEFAULT_SETTINGS },
        current.compareDigest,
      );
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        return { settings: await readSettings(admin), created: false };
      }
      throw error;
    }
    logInfo("settings_defaults_created", { ...DEFAULT_SETTINGS });
    return {
      settings: {
        savedItemsLimit: DEFAULT_SETTINGS.savedItemsLimit,
        systemMax: SYSTEM_MAX,
        unavailableItems: DEFAULT_SETTINGS.unavailableItems,
      },
      created: true,
    };
  } catch (error) {
    logError("settings_ensure_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
