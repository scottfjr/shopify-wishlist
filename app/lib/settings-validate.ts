import {
  ACCOUNT_BLOCK_WORDING_KEYS,
  ATTRIBUTE_KEYS,
  MARKER_DEFAULTS,
  SELECTOR_KEYS,
  LANGUAGE_TAG,
  SYSTEM_MAX,
  SettingsValidationError,
  type AccountBlockWording,
  type MarketOverride,
  type ProductIdSource,
  type SurfaceRule,
  type UnavailableItemsSetting,
} from "./settings-document";
import { isValidSelector } from "./selector.server";

const SURFACE_TOKEN = /^[a-z][a-z0-9-]{0,63}$/;

export type MarketFormValue = {
  enabled: boolean;
  unavailableItems: "" | UnavailableItemsSetting;
  retentionDays: string;
  expiryEnabled: "" | "on" | "off";
  klaviyoEnabled: "" | "on" | "off";
};

export type SettingsFormInput = {
  savedItemsLimit: string;
  unavailableItems: string;
  retentionDays: string;
  expiryEnabled: string;
  importBatchRetentionDays?: string;
  sendImportEvents?: string;
  klaviyoEnabled?: string;
  klaviyoOutboxRetentionDays?: string;
  outboxPendingFaultHours?: string;
  accountBlockLive?: string;
  accountBlockWording?: string;
  defaultLanguage?: string | null;
  markets: Record<string, MarketFormValue>;
  tileContainerSelector: string;
  productIdSources: string;
  heartPlaceholderSelector: string;
  heartFootprintWidth: string;
  heartFootprintHeight: string;
  priceSelector: string;
  priceAmountAttribute: string;
  priceCurrencyAttribute: string;
  priceMaxAttribute: string;
  formProductIdSelector: string;
  variantInputSelector: string;
  quickViewSelector: string;
  quickViewProductIdSelector: string;
  quickViewProductIdAttribute: string;
  countMarkerSelector: string;
  tileNameSelector: string;
  surfaceRules: string;
};

export type ValidatedSettingsWrite = {
  savedItemsLimit: number;
  unavailableItems: UnavailableItemsSetting;
  retentionDays: number;
  expiryEnabled: boolean;
  importBatchRetentionDays: number;
  sendImportEvents: boolean;
  klaviyoEnabled: boolean;
  klaviyoOutboxRetentionDays: number;
  outboxPendingFaultHours: number;
  accountBlockLive: boolean;
  accountBlockWording: Record<string, AccountBlockWording>;
  markets: Record<string, MarketOverride>;
  markers: Record<string, unknown>;
};

function wholeNumber(raw: string, label: string, max?: number): number {
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new SettingsValidationError(`${label} must be a whole number`);
  }
  const value = Number(raw.trim());
  if (!Number.isInteger(value)) {
    throw new SettingsValidationError(`${label} must be a whole number`);
  }
  if (value < 1) {
    throw new SettingsValidationError(`${label} must be at least 1`);
  }
  if (max != null && value > max) {
    throw new SettingsValidationError(
      `${label} cannot exceed the system maximum of ${max}`,
    );
  }
  return value;
}

function requireSelector(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new SettingsValidationError(`${label} must be a non-empty selector`);
  }
  if (!isValidSelector(trimmed)) {
    throw new SettingsValidationError(`${label} is not a valid selector`);
  }
  return trimmed;
}

function requireText(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new SettingsValidationError(`${label} must be non-empty`);
  }
  return trimmed;
}

function parseJsonArray(raw: string, label: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new SettingsValidationError(`${label} must be valid JSON`);
  }
  if (!Array.isArray(parsed)) {
    throw new SettingsValidationError(`${label} must be a JSON array`);
  }
  return parsed;
}

function parseProductIdSources(raw: string): ProductIdSource[] {
  const parsed = parseJsonArray(raw, "Product-ID sources");
  if (!parsed.length) {
    throw new SettingsValidationError("Product-ID sources must not be empty");
  }
  return parsed.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new SettingsValidationError(
        `Product-ID source ${index + 1} must be an object`,
      );
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.selector !== "string") {
      throw new SettingsValidationError(
        `Product-ID source ${index + 1} needs a selector`,
      );
    }
    const source: ProductIdSource = {
      selector: requireSelector(
        record.selector,
        `Product-ID source ${index + 1} selector`,
      ),
    };
    if (record.attribute !== undefined) {
      if (typeof record.attribute !== "string") {
        throw new SettingsValidationError(
          `Product-ID source ${index + 1} attribute must be text`,
        );
      }
      source.attribute = requireText(
        record.attribute,
        `Product-ID source ${index + 1} attribute`,
      );
    }
    if (record.pattern !== undefined) {
      if (typeof record.pattern !== "string" || !record.pattern) {
        throw new SettingsValidationError(
          `Product-ID source ${index + 1} pattern must be a non-empty regular expression`,
        );
      }
      try {
        new RegExp(record.pattern);
      } catch {
        throw new SettingsValidationError(
          `Product-ID source ${index + 1} pattern is not a valid regular expression`,
        );
      }
      source.pattern = record.pattern;
    }
    return source;
  });
}

function parseSurfaceRules(raw: string): SurfaceRule[] {
  const parsed = parseJsonArray(raw, "Surface rules");
  return parsed.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new SettingsValidationError(`Surface rule ${index + 1} must be an object`);
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.value !== "string" || !SURFACE_TOKEN.test(record.value)) {
      throw new SettingsValidationError(
        `Surface rule ${index + 1} name must match ${SURFACE_TOKEN}`,
      );
    }
    if (typeof record.selector !== "string") {
      throw new SettingsValidationError(
        `Surface rule ${index + 1} needs a selector`,
      );
    }
    return {
      value: record.value,
      selector: requireSelector(
        record.selector,
        `Surface rule ${index + 1} selector`,
      ),
    };
  });
}

export function validateSettingsForm(input: SettingsFormInput): ValidatedSettingsWrite {
  const savedItemsLimit = wholeNumber(
    input.savedItemsLimit,
    "Saved items limit",
    SYSTEM_MAX,
  );
  if (input.unavailableItems !== "show" && input.unavailableItems !== "hide") {
    throw new SettingsValidationError(
      "Unavailable items must be show labelled or hide",
    );
  }
  const retentionDays = wholeNumber(input.retentionDays, "Retention period");
  if (input.expiryEnabled !== "on" && input.expiryEnabled !== "off") {
    throw new SettingsValidationError("Expiry must be on or off");
  }
  const importBatchRetentionDays = wholeNumber(
    input.importBatchRetentionDays?.trim()
      ? input.importBatchRetentionDays
      : "90",
    "Import batch retention period",
  );
  const sendImportEvents = input.sendImportEvents?.trim()
    ? input.sendImportEvents
    : "off";
  const klaviyoEnabled = input.klaviyoEnabled?.trim()
    ? input.klaviyoEnabled
    : "on";
  if (sendImportEvents !== "on" && sendImportEvents !== "off") {
    throw new SettingsValidationError("Import events must be on or off");
  }
  if (klaviyoEnabled !== "on" && klaviyoEnabled !== "off") {
    throw new SettingsValidationError("Klaviyo integration must be on or off");
  }
  const klaviyoOutboxRetentionDays = wholeNumber(
    input.klaviyoOutboxRetentionDays?.trim()
      ? input.klaviyoOutboxRetentionDays
      : "7",
    "Klaviyo outbox retention period",
  );
  const accountBlockLive = input.accountBlockLive?.trim()
    ? input.accountBlockLive
    : "off";
  if (accountBlockLive !== "on" && accountBlockLive !== "off") {
    throw new SettingsValidationError(
      "Account block launch gate must be on or off",
    );
  }
  const accountBlockWording = parseAccountBlockWordingJson(
    input.accountBlockWording ?? "{}",
  );
  if (input.defaultLanguage) {
    const language = input.defaultLanguage.trim();
    const match = Object.entries(accountBlockWording).find(
      ([key]) => key.toLowerCase() === language.toLowerCase(),
    );
    if (!match) {
      throw new SettingsValidationError(
        `Account block wording is required in the store default language (${language})`,
      );
    }
  }
  const outboxPendingFaultHours = wholeNumber(
    input.outboxPendingFaultHours?.trim()
      ? input.outboxPendingFaultHours
      : "24",
    "Outbox pending fault threshold in hours",
  );

  const markets: Record<string, MarketOverride> = {};
  for (const [marketKey, market] of Object.entries(input.markets)) {
    const override: MarketOverride = {};
    if (!market.enabled) override.enabled = false;
    if (market.unavailableItems === "show" || market.unavailableItems === "hide") {
      override.unavailableItems = market.unavailableItems;
    } else if (market.unavailableItems !== "") {
      throw new SettingsValidationError(
        `Unavailable items for market ${marketKey} must be inherit, show, or hide`,
      );
    }
    if (market.retentionDays.trim()) {
      override.retentionDays = wholeNumber(
        market.retentionDays,
        `Retention period for market ${marketKey}`,
      );
    }
    if (market.expiryEnabled === "on") override.expiryEnabled = true;
    else if (market.expiryEnabled === "off") override.expiryEnabled = false;
    else if (market.expiryEnabled !== "") {
      throw new SettingsValidationError(
        `Expiry for market ${marketKey} must be inherit, on, or off`,
      );
    }
    const marketKlaviyo = market.klaviyoEnabled ?? "";
    if (marketKlaviyo === "on") override.klaviyoEnabled = true;
    else if (marketKlaviyo === "off") override.klaviyoEnabled = false;
    else if (marketKlaviyo !== "") {
      throw new SettingsValidationError(
        `Klaviyo for market ${marketKey} must be inherit, on, or off`,
      );
    }
    if (Object.keys(override).length) markets[marketKey] = override;
  }

  const markers: Record<string, unknown> = {};
  for (const key of SELECTOR_KEYS) {
    markers[key] = requireSelector(input[key], key);
  }
  for (const key of ATTRIBUTE_KEYS) {
    markers[key] = requireText(input[key], key);
  }
  markers.productIdSources = parseProductIdSources(input.productIdSources);
  markers.surfaceRules = parseSurfaceRules(input.surfaceRules);
  markers.heartFootprintWidth = wholeNumber(
    input.heartFootprintWidth,
    "Reserved footprint width",
  );
  markers.heartFootprintHeight = wholeNumber(
    input.heartFootprintHeight,
    "Reserved footprint height",
  );

  return {
    savedItemsLimit,
    unavailableItems: input.unavailableItems,
    retentionDays,
    expiryEnabled: input.expiryEnabled === "on",
    importBatchRetentionDays,
    sendImportEvents: sendImportEvents === "on",
    klaviyoEnabled: klaviyoEnabled === "on",
    klaviyoOutboxRetentionDays,
    outboxPendingFaultHours,
    accountBlockLive: accountBlockLive === "on",
    accountBlockWording,
    markets,
    markers,
  };
}

function parseAccountBlockWordingJson(
  raw: string,
): Record<string, AccountBlockWording> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new SettingsValidationError("Account block wording must be valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SettingsValidationError("Account block wording must be a JSON object");
  }
  const wording: Record<string, AccountBlockWording> = {};
  for (const [language, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!LANGUAGE_TAG.test(language)) {
      throw new SettingsValidationError(
        "Account block wording keys must be language tags such as en or en-GB",
      );
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new SettingsValidationError(
        `Account block wording for ${language} must be an object`,
      );
    }
    const record = value as Record<string, unknown>;
    const copy = {} as AccountBlockWording;
    for (const key of ACCOUNT_BLOCK_WORDING_KEYS) {
      if (typeof record[key] !== "string" || !record[key].trim()) {
        throw new SettingsValidationError(
          `Account block wording for ${language} needs ${key}`,
        );
      }
      copy[key] = record[key].trim();
    }
    wording[language] = copy;
  }
  return wording;
}

export function defaultMarkerForm(): Pick<
  SettingsFormInput,
  | "tileContainerSelector"
  | "productIdSources"
  | "heartPlaceholderSelector"
  | "heartFootprintWidth"
  | "heartFootprintHeight"
  | "priceSelector"
  | "priceAmountAttribute"
  | "priceCurrencyAttribute"
  | "priceMaxAttribute"
  | "formProductIdSelector"
  | "variantInputSelector"
  | "quickViewSelector"
  | "quickViewProductIdSelector"
  | "quickViewProductIdAttribute"
  | "countMarkerSelector"
  | "tileNameSelector"
  | "surfaceRules"
> {
  return {
    tileContainerSelector: MARKER_DEFAULTS.tileContainerSelector,
    productIdSources: JSON.stringify(MARKER_DEFAULTS.productIdSources, null, 2),
    heartPlaceholderSelector: MARKER_DEFAULTS.heartPlaceholderSelector,
    heartFootprintWidth: String(MARKER_DEFAULTS.heartFootprintWidth),
    heartFootprintHeight: String(MARKER_DEFAULTS.heartFootprintHeight),
    priceSelector: MARKER_DEFAULTS.priceSelector,
    priceAmountAttribute: MARKER_DEFAULTS.priceAmountAttribute,
    priceCurrencyAttribute: MARKER_DEFAULTS.priceCurrencyAttribute,
    priceMaxAttribute: MARKER_DEFAULTS.priceMaxAttribute,
    formProductIdSelector: MARKER_DEFAULTS.formProductIdSelector,
    variantInputSelector: MARKER_DEFAULTS.variantInputSelector,
    quickViewSelector: MARKER_DEFAULTS.quickViewSelector,
    quickViewProductIdSelector: MARKER_DEFAULTS.quickViewProductIdSelector,
    quickViewProductIdAttribute: MARKER_DEFAULTS.quickViewProductIdAttribute,
    countMarkerSelector: MARKER_DEFAULTS.countMarkerSelector,
    tileNameSelector: MARKER_DEFAULTS.tileNameSelector,
    surfaceRules: JSON.stringify(MARKER_DEFAULTS.surfaceRules, null, 2),
  };
}
