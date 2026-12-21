import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError, logInfo } from "./log.server";

export const DEFAULT_SETTINGS = {
  savedItemsLimit: 250,
  systemMax: 500,
} as const;

export type AppSettings = {
  savedItemsLimit: number;
  systemMax: number;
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

export async function ensureDefaultSettings(
  admin: AdminGraphqlClient,
): Promise<{ settings: AppSettings; created: boolean }> {
  try {
    const data = await adminJson<{
      shop: { id: string; metafield: { value: string } | null };
    }>(admin, SHOP_SETTINGS_QUERY);

    if (data.shop.metafield?.value) {
      return {
        settings: JSON.parse(data.shop.metafield.value) as AppSettings,
        created: false,
      };
    }

    const result = await adminJson<{
      metafieldsSet: {
        userErrors: Array<{ message: string }>;
      };
    }>(admin, SET_SETTINGS_MUTATION, {
      metafields: [
        {
          ownerId: data.shop.id,
          namespace: "$app",
          key: "settings",
          type: "json",
          value: JSON.stringify(DEFAULT_SETTINGS),
        },
      ],
    });

    if (result.metafieldsSet.userErrors.length) {
      throw new Error(
        result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
      );
    }

    logInfo("settings_defaults_created", { ...DEFAULT_SETTINGS });
    return { settings: { ...DEFAULT_SETTINGS }, created: true };
  } catch (error) {
    logError("settings_ensure_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
