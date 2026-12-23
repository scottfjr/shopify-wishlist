import { describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  SettingsValidationError,
  writeSettings,
} from "../app/lib/settings.server";
import { existingDefinitionResponse } from "./definition-mocks";

function mockShopAdmin(): {
  admin: AdminGraphqlClient;
  writes: Array<Record<string, unknown>>;
} {
  const writes: Array<Record<string, unknown>> = [];
  const admin: AdminGraphqlClient = {
    async graphql(query, options) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      if (query.includes("SetShopSavedItemsSettings")) {
        const metafields = (options?.variables?.metafields ?? []) as Array<
          Record<string, unknown>
        >;
        writes.push(...metafields);
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
        });
      }
      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: null,
            },
          },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
  return { admin, writes };
}

describe("settings limit validation", () => {
  it("refuses a saved-items limit of 600", async () => {
    const { admin, writes } = mockShopAdmin();
    await expect(writeSettings(admin, { savedItemsLimit: 600 })).rejects.toThrow(
      SettingsValidationError,
    );
    await expect(writeSettings(admin, { savedItemsLimit: 600 })).rejects.toThrow(
      "exceeds the system maximum of 500",
    );
    expect(writes).toHaveLength(0);
  });

  it("accepts a saved-items limit of 500", async () => {
    const { admin, writes } = mockShopAdmin();
    await expect(writeSettings(admin, { savedItemsLimit: 500 })).resolves.toEqual({
      savedItemsLimit: 500,
      systemMax: 500,
      unavailableItems: "show",
    });
    expect(writes).toHaveLength(1);
  });

  it("preserves tile marker keys already stored on the settings document", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const admin: AdminGraphqlClient = {
      async graphql(query, options) {
        const existing = existingDefinitionResponse(query);
        if (existing) return existing;
        if (query.includes("SetShopSavedItemsSettings")) {
          const metafields = (options?.variables?.metafields ?? []) as Array<
            Record<string, unknown>
          >;
          writes.push(...metafields);
          return Response.json({
            data: { metafieldsSet: { metafields: [], userErrors: [] } },
          });
        }
        if (query.includes("ShopSavedItemsSettings")) {
          return Response.json({
            data: {
              shop: {
                id: "gid://shopify/Shop/1",
                metafield: {
                  value: JSON.stringify({
                    savedItemsLimit: 250,
                    systemMax: 500,
                    unavailableItems: "show",
                    tileContainerSelector: ".custom-tile",
                  }),
                },
              },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await writeSettings(admin, { savedItemsLimit: 200 });
    expect(JSON.parse(String(writes[0]?.value))).toMatchObject({
      savedItemsLimit: 200,
      tileContainerSelector: ".custom-tile",
    });
  });

  it("accepts a saved-items limit of 250", async () => {
    const { admin, writes } = mockShopAdmin();
    await expect(writeSettings(admin, { savedItemsLimit: 250 })).resolves.toEqual({
      savedItemsLimit: 250,
      systemMax: 500,
      unavailableItems: "show",
    });
    expect(writes).toHaveLength(1);
  });
});
