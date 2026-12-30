import { describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { saveSettings } from "../app/lib/settings.server";
import {
  defaultMarkerForm,
  validateSettingsForm,
} from "../app/lib/settings-validate";

function launchWrite() {
  return validateSettingsForm({
    savedItemsLimit: "250",
    unavailableItems: "hide",
    retentionDays: "365",
    expiryEnabled: "on",
    markets: {},
    ...defaultMarkerForm(),
  });
}

function mockAdmin(options?: { failDefinitionCreate?: boolean }) {
  let definitionPresent = false;
  const logs: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const created: string[] = [];

  const admin: AdminGraphqlClient = {
    async graphql(query, graphqlOptions) {
      if (query.includes("SettingsChangeLogDefinition")) {
        return Response.json({
          data: {
            metaobjectDefinitionByType: definitionPresent
              ? { id: "gid://shopify/MetaobjectDefinition/1" }
              : null,
          },
        });
      }
      if (query.includes("EnsureSettingsChangeDefinition")) {
        created.push("settings_change_log");
        if (options?.failDefinitionCreate) {
          return Response.json({
            data: {
              metaobjectDefinitionCreate: {
                metaobjectDefinition: null,
                userErrors: [
                  {
                    message: "definition create failed",
                    code: "INVALID",
                  },
                ],
              },
            },
          });
        }
        definitionPresent = true;
        return Response.json({
          data: {
            metaobjectDefinitionCreate: {
              metaobjectDefinition: {
                id: "gid://shopify/MetaobjectDefinition/1",
              },
              userErrors: [],
            },
          },
        });
      }
      if (query.includes("ShopSettingsDefinition")) {
        return Response.json({
          data: {
            metafieldDefinitions: {
              nodes: [{ id: "gid://shopify/MetafieldDefinition/1" }],
            },
          },
        });
      }
      if (query.includes("SetShopSavedItemsSettings")) {
        writes.push(
          ...((graphqlOptions?.variables?.metafields ?? []) as Array<
            Record<string, unknown>
          >),
        );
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
                  retentionDays: 365,
                  expiryEnabled: true,
                }),
                compareDigest: "digest-1",
              },
            },
          },
        });
      }
      if (query.includes("CreateSettingsChange")) {
        if (!definitionPresent) {
          return Response.json({
            data: {
              metaobjectCreate: {
                metaobject: null,
                userErrors: [
                  {
                    message:
                      'No metaobject definition exists for type "app--1--settings_change_log"',
                  },
                ],
              },
            },
          });
        }
        logs.push(
          (graphqlOptions?.variables?.metaobject ?? {}) as Record<
            string,
            unknown
          >,
        );
        return Response.json({
          data: { metaobjectCreate: { metaobject: { id: "1" }, userErrors: [] } },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };

  return { admin, logs, writes, created };
}

describe("fix round 5 definition recovery", () => {
  it("creates a missing change-log definition and completes the settings save", async () => {
    const { admin, logs, writes, created } = mockAdmin();
    const result = await saveSettings({
      admin,
      actor: "42",
      version: "digest-1",
      write: launchWrite(),
    });
    expect(result.changed).toBeGreaterThan(0);
    expect(created).toEqual(["settings_change_log"]);
    expect(logs.length).toBeGreaterThan(0);
    expect(writes).toHaveLength(1);
    const details = JSON.parse(
      (
        (logs[0]?.fields ?? []) as Array<{ key: string; value: string }>
      ).find((field) => field.key === "details")?.value ?? "{}",
    ) as { setting: string; status: string };
    expect(details).toMatchObject({
      setting: "unavailableItems",
      status: "recorded",
    });
  });

  it("fails the save visibly and writes nothing when definition creation fails", async () => {
    const { admin, logs, writes, created } = mockAdmin({
      failDefinitionCreate: true,
    });
    await expect(
      saveSettings({
        admin,
        actor: "42",
        version: "digest-1",
        write: launchWrite(),
      }),
    ).rejects.toThrow(/definition create failed/);
    expect(created).toEqual(["settings_change_log"]);
    expect(logs).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it("treats an already-exists definition create as success", async () => {
    let definitionPresent = false;
    const logs: unknown[] = [];
    const writes: unknown[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
        if (query.includes("SettingsChangeLogDefinition")) {
          return Response.json({
            data: {
              metaobjectDefinitionByType: definitionPresent
                ? { id: "gid://shopify/MetaobjectDefinition/1" }
                : null,
            },
          });
        }
        if (query.includes("EnsureSettingsChangeDefinition")) {
          definitionPresent = true;
          return Response.json({
            data: {
              metaobjectDefinitionCreate: {
                metaobjectDefinition: null,
                userErrors: [{ message: "Type has already been taken", code: "TAKEN" }],
              },
            },
          });
        }
        if (query.includes("ShopSettingsDefinition")) {
          return Response.json({
            data: {
              metafieldDefinitions: {
                nodes: [{ id: "gid://shopify/MetafieldDefinition/1" }],
              },
            },
          });
        }
        if (query.includes("SetShopSavedItemsSettings")) {
          writes.push(graphqlOptions?.variables);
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
                    unavailableItems: "show",
                    retentionDays: 365,
                    expiryEnabled: true,
                  }),
                  compareDigest: "digest-1",
                },
              },
            },
          });
        }
        if (query.includes("CreateSettingsChange")) {
          logs.push(graphqlOptions?.variables?.metaobject);
          return Response.json({
            data: {
              metaobjectCreate: { metaobject: { id: "1" }, userErrors: [] },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };

    await expect(
      saveSettings({
        admin,
        actor: "42",
        version: "digest-1",
        write: launchWrite(),
      }),
    ).resolves.toMatchObject({ changed: 1 });
    expect(logs.length).toBeGreaterThan(0);
    expect(writes).toHaveLength(1);
  });
});
