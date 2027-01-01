import { describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  SettingsConflictError,
  SettingsIdentityError,
  saveSettings,
} from "../app/lib/settings.server";
import { validateSettingsForm, defaultMarkerForm } from "../app/lib/settings-validate";
import { existingDefinitionResponse } from "./definition-mocks";

function launchWrite() {
  return validateSettingsForm({
    savedItemsLimit: "200",
    unavailableItems: "show",
    retentionDays: "365",
    expiryEnabled: "on",
    markets: {},
    ...defaultMarkerForm(),
  });
}

function mockAdmin(options?: {
  digest?: string | null;
  value?: Record<string, unknown> | null;
  failWrite?: boolean;
}) {
  const logs: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const admin: AdminGraphqlClient = {
    async graphql(query, graphqlOptions) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      if (query.includes("SetShopSavedItemsSettings")) {
        if (options?.failWrite) {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ message: "write failed" }],
              },
            },
          });
        }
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
              metafield:
                options?.value === null
                  ? null
                  : {
                      value: JSON.stringify(
                        options?.value ?? {
                          savedItemsLimit: 250,
                          systemMax: 500,
                          unavailableItems: "show",
                        },
                      ),
                      compareDigest: options?.digest ?? "digest-1",
                    },
            },
          },
        });
      }
      if (query.includes("CreateSettingsChange")) {
        logs.push(
          (graphqlOptions?.variables?.metaobject ?? {}) as Record<string, unknown>,
        );
        return Response.json({
          data: { metaobjectCreate: { metaobject: { id: "1" }, userErrors: [] } },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
  return { admin, logs, writes };
}

describe("settings save discipline", () => {
  it("AC-25 writes a change log entry before the settings document", async () => {
    const { admin, logs, writes } = mockAdmin();
    const order: string[] = [];
    const wrapped: AdminGraphqlClient = {
      async graphql(query, options) {
        if (query.includes("CreateSettingsChange")) order.push("log");
        if (query.includes("SetShopSavedItemsSettings")) order.push("write");
        return admin.graphql(query, options);
      },
    };
    await saveSettings({
      admin: wrapped,
      actor: "42",
      version: "digest-1",
      write: launchWrite(),
    });
    expect(order[0]).toBe("log");
    expect(order.at(-1)).toBe("write");
    expect(logs.length).toBeGreaterThan(0);
    expect(writes).toHaveLength(1);
  });

  it("AC-26 writes nothing when validation fails", async () => {
    expect(() =>
      validateSettingsForm({
        savedItemsLimit: "600",
        unavailableItems: "show",
        retentionDays: "365",
        expiryEnabled: "on",
        markets: {},
        ...defaultMarkerForm(),
      }),
    ).toThrow();
  });

  it("AC-27 appends a not-applied entry when the settings write fails", async () => {
    const { admin, logs, writes } = mockAdmin({ failWrite: true });
    await expect(
      saveSettings({
        admin,
        actor: "42",
        version: "digest-1",
        write: launchWrite(),
      }),
    ).rejects.toThrow(/did not take effect|write failed/);
    expect(writes).toHaveLength(0);
    const statuses = logs.map((entry) => {
      const fields = (entry.fields ?? []) as Array<{ key: string; value: string }>;
      const details = fields.find((field) => field.key === "details")?.value;
      return details ? (JSON.parse(details) as { status: string }).status : "";
    });
    expect(statuses).toContain("recorded");
    expect(statuses).toContain("not_applied");
  });

  it("AC-28 refuses a submission with no staff identity", async () => {
    const { admin, logs, writes } = mockAdmin();
    await expect(
      saveSettings({
        admin,
        actor: null,
        version: "digest-1",
        write: launchWrite(),
      }),
    ).rejects.toThrow(SettingsIdentityError);
    expect(logs).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it("removes a retired list id on the next settings write", async () => {
    const { admin, logs, writes } = mockAdmin({
      value: {
        savedItemsLimit: 250,
        systemMax: 500,
        unavailableItems: "show",
        klaviyoListId: "LIST1",
      },
    });
    await saveSettings({
      admin,
      actor: "42",
      version: "digest-1",
      write: validateSettingsForm({
        savedItemsLimit: "250",
        unavailableItems: "show",
        retentionDays: "365",
        expiryEnabled: "on",
        markets: {},
        ...defaultMarkerForm(),
      }),
    });
    const details = logs.map((entry) => {
      const fields = (entry.fields ?? []) as Array<{ key: string; value: string }>;
      return fields.find((field) => field.key === "details")?.value ?? "";
    });
    expect(details.some((value) => value.includes("klaviyoListId"))).toBe(true);
    expect(String(writes[0]?.value ?? "")).not.toContain("LIST1");
    expect(String(writes[0]?.value ?? "")).not.toContain("klaviyoListId");
  });

  it("AC-29 refuses a stale form version", async () => {
    const { admin, logs, writes } = mockAdmin({ digest: "digest-2" });
    await expect(
      saveSettings({
        admin,
        actor: "42",
        version: "digest-1",
        write: launchWrite(),
      }),
    ).rejects.toThrow(SettingsConflictError);
    expect(logs).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });
});
