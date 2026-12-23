import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError, logInfo } from "./log.server";

export const SYSTEM_MAX = 500;

export const DEFAULT_SETTINGS = {
  savedItemsLimit: 250,
  systemMax: SYSTEM_MAX,
  unavailableItems: "show",
} as const;

export type UnavailableItemsSetting = "show" | "hide";

export type AppSettings = {
  savedItemsLimit: number;
  systemMax: number;
  unavailableItems: UnavailableItemsSetting;
};

const SHOP_SETTINGS_QUERY = `#graphql
  query ShopSavedItemsSettings {
    shop {
      id
      metafield(namespace: "$app", key: "settings") {
        value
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
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export class SettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsValidationError";
  }
}

export function parseUnavailableItems(
  value: unknown,
): UnavailableItemsSetting {
  return value === "hide" ? "hide" : "show";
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
  return {
    savedItemsLimit: input.savedItemsLimit,
    systemMax: SYSTEM_MAX,
    unavailableItems: parseUnavailableItems(input.unavailableItems),
  };
}

export async function readSettings(
  admin: AdminGraphqlClient,
): Promise<AppSettings> {
  const current = await readShop(admin);
  if (!current.rawSettings) {
    return { ...DEFAULT_SETTINGS };
  }
  return parseStoredSettings(current.rawSettings);
}

export async function readSettingsDocument(
  admin: AdminGraphqlClient,
): Promise<Record<string, unknown>> {
  const current = await readShop(admin);
  if (!current.rawSettings) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(current.rawSettings) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

async function readShop(admin: AdminGraphqlClient): Promise<{
  shopId: string;
  rawSettings: string | null;
}> {
  const data = await adminJson<{
    shop: { id: string; metafield: { value: string } | null };
  }>(admin, SHOP_SETTINGS_QUERY);
  return {
    shopId: data.shop.id,
    rawSettings: data.shop.metafield?.value ?? null,
  };
}

function parseStoredSettings(raw: string): AppSettings {
  const parsed = JSON.parse(raw) as {
    savedItemsLimit?: number;
    systemMax?: number;
    unavailableItems?: unknown;
  };
  return validateSettings({
    savedItemsLimit: Number(parsed.savedItemsLimit),
    systemMax: parsed.systemMax,
    unavailableItems: parsed.unavailableItems,
  });
}

export async function writeSettings(
  admin: AdminGraphqlClient,
  input: {
    savedItemsLimit: number;
    systemMax?: number;
    unavailableItems?: unknown;
  },
): Promise<AppSettings> {
  const current = await readSettings(admin);
  const settings = validateSettings({
    savedItemsLimit: input.savedItemsLimit,
    systemMax: input.systemMax,
    unavailableItems:
      input.unavailableItems === undefined
        ? current.unavailableItems
        : input.unavailableItems,
  });
  const { shopId, rawSettings } = await readShop(admin);
  const previous =
    rawSettings && rawSettings.trim()
      ? (JSON.parse(rawSettings) as Record<string, unknown>)
      : {};
  const stored = { ...previous, ...settings };
  const result = await adminJson<{
    metafieldsSet: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, SET_SETTINGS_MUTATION, {
    metafields: [
      {
        ownerId: shopId,
        namespace: "$app",
        key: "settings",
        type: "json",
        value: JSON.stringify(stored),
      },
    ],
  });

  if (result.metafieldsSet.userErrors.length) {
    throw new Error(
      result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
    );
  }

  logInfo("settings_written", { ...settings });
  return settings;
}

export async function ensureDefaultSettings(
  admin: AdminGraphqlClient,
): Promise<{ settings: AppSettings; created: boolean }> {
  try {
    const current = await readShop(admin);
    if (current.rawSettings) {
      return { settings: parseStoredSettings(current.rawSettings), created: false };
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
