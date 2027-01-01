import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { displayAccountState } from "../app/lib/back-in-stock-account.server";
import { consentFromMarketingState } from "../app/lib/back-in-stock-consent.server";
import {
  computeWantedVariants,
  reconcileBackInStock,
} from "../app/lib/back-in-stock-reconcile.server";
import {
  marketAlertsOn,
  parseBackInStockDocument,
} from "../app/lib/back-in-stock-state.server";
import { adminIssuedToken } from "../app/lib/customer-account-token";
import { customerDataCategories } from "../app/lib/erasure.server";
import { chunkKeys } from "../app/lib/import-records.server";
import { createBackInStockSubscription } from "../app/lib/klaviyo-back-in-stock.server";
import {
  setKlaviyoTransportForTests,
} from "../app/lib/klaviyo-client.server";
import {
  accountBlockWordingFor,
  parseSettingsDocument,
} from "../app/lib/settings-document";
import { validateSettingsForm, defaultMarkerForm } from "../app/lib/settings-validate";
import { existingDefinitionResponse } from "./definition-mocks";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MARKET = "acb9f40e6001";

const WORDING = {
  heading: "Back-in-stock alerts",
  explanation: "Get an email when a saved size is available again.",
  on: "On",
  off: "Off",
  pending: "Waiting for marketing confirmation",
  noConsent: "Off because marketing emails are off",
  noConsentHint: "Turn on marketing emails from your account email settings.",
  turnOn: "Turn alerts on",
  turnOff: "Turn alerts off",
  damaged: "This setting could not be read.",
};

afterEach(() => {
  delete process.env.KLAVIYO_API_KEY;
  setKlaviyoTransportForTests(null);
});

function item(variantId: string | null, productId = "111") {
  return {
    p: productId,
    v: variantId,
    t: "2026-12-24T10:00:00.000Z",
    i: null,
    s: "storefront",
    pr: null,
  };
}

describe("brief 14 state and consent", () => {
  it("AC-1 treats an absent setting as off and a malformed value as damaged", () => {
    const absent = parseBackInStockDocument(null);
    expect(absent.status).toBe("absent");
    expect(marketAlertsOn(absent, MARKET)).toBe(false);

    const damaged = parseBackInStockDocument("{");
    expect(damaged.status).toBe("damaged");
    expect(marketAlertsOn(damaged, MARKET)).toBeNull();

    const wrong = parseBackInStockDocument(
      JSON.stringify({ markets: { [MARKET]: { alerts: "yes" } } }),
    );
    expect(wrong.status).toBe("damaged");
    expect(marketAlertsOn(wrong, MARKET)).toBeNull();
  });

  it("maps Shopify marketing states without mirroring consent", () => {
    expect(consentFromMarketingState("SUBSCRIBED")).toBe("granted");
    expect(consentFromMarketingState("PENDING")).toBe("pending");
    expect(consentFromMarketingState("UNSUBSCRIBED")).toBe("not_granted");
    expect(consentFromMarketingState("NOT_SUBSCRIBED")).toBe("not_granted");
  });

  it("AC-10 keeps pending and no-consent from presenting alerts as active", () => {
    expect(
      displayAccountState({ consent: "granted", alerts: true, damaged: false }),
    ).toBe("on");
    expect(
      displayAccountState({ consent: "granted", alerts: false, damaged: false }),
    ).toBe("off");
    expect(
      displayAccountState({ consent: "pending", alerts: true, damaged: false }),
    ).toBe("pending");
    expect(
      displayAccountState({
        consent: "not_granted",
        alerts: true,
        damaged: false,
      }),
    ).toBe("no_consent");
  });
});

describe("brief 14 wanted set", () => {
  it("AC-2 wants only a saved out-of-stock variant", () => {
    const wanted = computeWantedVariants({
      consentGranted: true,
      markets: [
        {
          marketKey: MARKET,
          alertsOn: true,
          marketEnabled: true,
          items: [item("222"), item("333", "112"), item(null, "113")],
        },
      ],
      outOfStock: new Set(["222"]),
    });
    expect(wanted).toEqual([{ variantId: "222", marketKey: MARKET }]);
  });

  it("AC-3 and AC-18 want nothing when alerts are off, consent is missing, or the market is off", () => {
    const items = [item("222")];
    expect(
      computeWantedVariants({
        consentGranted: true,
        markets: [
          {
            marketKey: MARKET,
            alertsOn: false,
            marketEnabled: true,
            items,
          },
        ],
        outOfStock: new Set(["222"]),
      }),
    ).toEqual([]);
    expect(
      computeWantedVariants({
        consentGranted: false,
        markets: [
          {
            marketKey: MARKET,
            alertsOn: true,
            marketEnabled: true,
            items,
          },
        ],
        outOfStock: new Set(["222"]),
      }),
    ).toEqual([]);
    expect(
      computeWantedVariants({
        consentGranted: true,
        markets: [
          {
            marketKey: MARKET,
            alertsOn: true,
            marketEnabled: false,
            items,
          },
        ],
        outOfStock: new Set(["222"]),
      }),
    ).toEqual([]);
  });

  it("does not keep a block-list writer", () => {
    expect(
      existsSync(join(root, "app/lib/back-in-stock-block-list.server.ts")),
    ).toBe(false);
  });
});

function reconcileAdmin(options: {
  marketingState: string;
  alerts?: boolean;
  damaged?: boolean;
  items?: Array<ReturnType<typeof item>>;
  availableForSale?: boolean;
  recorded?: Array<{ variantId: string; createdAt: string }>;
}): { admin: AdminGraphqlClient; writes: string[] } {
  const writes: string[] = [];
  let stored =
    options.damaged
      ? "{bad"
      : options.alerts == null && !options.recorded
        ? null
        : JSON.stringify({
            markets: {
              [MARKET]: {
                alerts: options.alerts === true,
                changedAt: "2026-12-24T10:00:00.000Z",
                subscriptions: options.recorded ?? [],
              },
            },
          });
  const admin: AdminGraphqlClient = {
    async graphql(query, request) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      if (query.includes("CustomerBackInStockConsent")) {
        return Response.json({
          data: {
            customer: {
              id: "gid://shopify/Customer/42",
              locale: "en",
              defaultEmailAddress: {
                emailAddress: "shopper@example.com",
                marketingState: options.marketingState,
              },
            },
          },
        });
      }
      if (query.includes("SetCustomerBackInStockState")) {
        const metafields = (request?.variables?.metafields ?? []) as Array<{
          value: string;
        }>;
        stored = metafields[0]?.value ?? stored;
        writes.push(stored ?? "");
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
        });
      }
      if (query.includes("CustomerBackInStockState")) {
        return Response.json({
          data: {
            customer: {
              id: "gid://shopify/Customer/42",
              metafield: stored
                ? { value: stored, compareDigest: "bis-1" }
                : null,
            },
          },
        });
      }
      if (query.includes("CustomerBackInStockDefinition")) {
        return Response.json({
          data: { metafieldDefinitions: { nodes: [{ id: "def" }] } },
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
                }),
                compareDigest: "settings-1",
              },
            },
          },
        });
      }
      if (query.includes("MarketsWithSavedItemsKey")) {
        return Response.json({
          data: {
            markets: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "gid://shopify/Market/1",
                  name: "UK",
                  metafield: { value: MARKET },
                },
              ],
            },
          },
        });
      }
      if (query.includes("CustomerSavedItemsList")) {
        return Response.json({
          data: {
            customer: {
              id: "gid://shopify/Customer/42",
              metafield: {
                value: JSON.stringify(options.items ?? [item("222")]),
                compareDigest: "list-1",
              },
            },
          },
        });
      }
      if (query.includes("BackInStockVariantAvailability")) {
        return Response.json({
          data: {
            nodes: [
              {
                id: "gid://shopify/ProductVariant/222",
                availableForSale: options.availableForSale === true,
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
  return { admin, writes };
}

describe("brief 14 reconciliation", () => {
  it("AC-2 creates one subscription for a saved out-of-stock size", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const calls: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      calls.push(url);
      expect(init.body).toContain("$shopify:::$default:::222");
      return { status: 202, body: "", retryAfterMs: null };
    });
    const { admin, writes } = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      alerts: true,
      availableForSale: false,
    });
    const result = await reconcileBackInStock(admin, "42");
    expect(result).toMatchObject({ ok: true, created: ["222"] });
    expect(calls).toEqual([
      "https://a.klaviyo.com/api/back-in-stock-subscriptions",
    ]);
    expect(writes.at(-1)).toContain("222");
  });

  it("AC-2 creates nothing for an in-stock size or a product with no variant", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const calls: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      calls.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const inStock = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      alerts: true,
      availableForSale: true,
    });
    await expect(reconcileBackInStock(inStock.admin, "42")).resolves.toMatchObject({
      ok: true,
      created: [],
    });
    const noVariant = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      alerts: true,
      items: [item(null)],
    });
    await expect(
      reconcileBackInStock(noVariant.admin, "42"),
    ).resolves.toMatchObject({ ok: true, created: [] });
    expect(calls).toEqual([]);
  });

  it("AC-3 and AC-7 create nothing when alerts are off, consent is missing, or consent is pending", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const calls: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      calls.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    for (const options of [
      { marketingState: "SUBSCRIBED", alerts: false },
      { marketingState: "UNSUBSCRIBED", alerts: true },
      { marketingState: "PENDING", alerts: true },
    ]) {
      const { admin } = reconcileAdmin({
        ...options,
        availableForSale: false,
      });
      await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
        ok: true,
        created: [],
      });
    }
    expect(calls).toEqual([]);
  });

  it("AC-8 re-creates a wanted variant already in the record once per run", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const calls: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      calls.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const { admin, writes } = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      alerts: true,
      availableForSale: false,
      recorded: [{ variantId: "222", createdAt: "2026-12-24T10:00:00.000Z" }],
    });
    await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
      ok: true,
      created: ["222"],
    });
    expect(calls).toEqual([
      "https://a.klaviyo.com/api/back-in-stock-subscriptions",
    ]);
    expect(writes).toEqual([]);
  });

  it("does not create a subscription for a variant that is not wanted", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const calls: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      calls.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const { admin } = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      alerts: false,
      availableForSale: false,
      recorded: [{ variantId: "222", createdAt: "2026-12-24T10:00:00.000Z" }],
    });
    await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
      ok: true,
      created: [],
    });
    expect(calls).toEqual([]);
  });

  it("does not call the list-subscribe endpoint", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const calls: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      calls.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const { admin } = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      alerts: true,
      availableForSale: false,
    });
    await reconcileBackInStock(admin, "42");
    expect(calls.some((url) => url.includes("profile-subscription"))).toBe(
      false,
    );
  });
});

describe("brief 14 settings and retirement", () => {
  it("AC-11 requires default-language wording and falls back when a shopper language is missing", () => {
    expect(() =>
      validateSettingsForm({
        savedItemsLimit: "250",
        unavailableItems: "show",
        retentionDays: "365",
        expiryEnabled: "on",
        accountBlockWording: JSON.stringify({ fr: WORDING }),
        defaultLanguage: "en",
        markets: {},
        ...defaultMarkerForm(),
      }),
    ).toThrow(/default language/);

    const parsed = parseSettingsDocument(
      JSON.stringify({ accountBlockWording: { en: WORDING } }),
    );
    expect(accountBlockWordingFor(parsed, "de", "en")).toEqual({
      language: "en",
      copy: WORDING,
    });
  });

  it("AC-13 ignores retired consent labels and the retired launch gate", () => {
    const parsed = parseSettingsDocument(
      JSON.stringify({
        backInStockConsentLabels: { en: "Email me" },
        klaviyoListId: "LIST1",
        accountBlockLive: true,
      }),
    );
    expect(parsed.damage).not.toHaveProperty("klaviyoListId");
    expect(parsed.damage).not.toHaveProperty("accountBlockLive");
    const settings = readFileSync(join(root, "app/routes/app.settings.tsx"), "utf8");
    expect(settings).toContain("accountBlockWording");
    expect(settings).not.toContain("accountBlockLive");
    expect(settings).not.toContain("klaviyoListId");
    expect(settings).not.toContain("backInStockConsentLabels");
  });

  it("AC-12 removes the proxy route, notify asset and storefront form", () => {
    expect(
      existsSync(join(root, "app/routes/apps.saved-items.back-in-stock.tsx")),
    ).toBe(false);
    expect(
      existsSync(
        join(root, "extensions/saved-items/assets/saved-items-page-notify.js"),
      ),
    ).toBe(false);
    const page = readFileSync(
      join(root, "extensions/saved-items/blocks/saved-items-page.liquid"),
      "utf8",
    );
    const loader = readFileSync(
      join(root, "extensions/saved-items/assets/saved-items-page.js"),
      "utf8",
    );
    expect(page).not.toMatch(/notify/i);
    expect(loader).not.toContain("saved-items-page-notify");
    expect(page).not.toContain("back-in-stock");
  });

  it("renders the account block without a launch-gate flag", () => {
    const extension = readFileSync(
      join(root, "extensions/back-in-stock-account/src/ProfileBlock.jsx"),
      "utf8",
    );
    const account = readFileSync(
      join(root, "app/lib/back-in-stock-account.server.ts"),
      "utf8",
    );
    expect(extension).toContain("payload?.wording");
    expect(extension).not.toContain("accountBlockLive");
    expect(account).not.toContain("accountBlockLive");
    const toml = readFileSync(
      join(root, "extensions/back-in-stock-account/shopify.extension.toml"),
      "utf8",
    );
    expect(toml).toContain("customer-account.profile.block.render");
    expect(toml).toContain("network_access = true");
  });

  it("rejects admin-issued tokens", async () => {
    expect(adminIssuedToken("https://shop.myshopify.com/admin")).toBe(true);
    expect(adminIssuedToken("https://shopify.com/authentication/1")).toBe(false);
    await createBackInStockSubscription({
      email: "shopper@example.com",
      variantId: "222",
    });
  });

  it("AC-15 records D-110", () => {
    const decisions = readFileSync(join(root, "docs/decisions.md"), "utf8");
    expect(decisions).toContain("## D-110");
    expect(decisions).toContain("FR-KLV-11 is retired");
    expect(decisions).toContain("SavedItemsBlockList property stores as a List");
    expect(decisions).toContain("accept the queued-alert limitation");
    expect(decisions).toContain("considered");
    expect(decisions).toContain("dropped");
  });

  it("AC-14 includes the sub-setting in a data-request record and does not claim emails were blocked", async () => {
    const admin: AdminGraphqlClient = {
      async graphql(query) {
        if (query.includes("CustomerAppMetafields")) {
          return Response.json({
            data: {
              customer: {
                id: "gid://shopify/Customer/42",
                metafields: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [{ namespace: "$app", key: "back_in_stock" }],
                },
              },
            },
          });
        }
        if (query.includes("CustomerBackInStockState")) {
          return Response.json({
            data: {
              customer: {
                id: "gid://shopify/Customer/42",
                metafield: {
                  value: JSON.stringify({
                    markets: {
                      [MARKET]: {
                        alerts: true,
                        changedAt: "2026-12-24T10:00:00.000Z",
                        subscriptions: [
                          {
                            variantId: "222",
                            createdAt: "2026-12-24T10:00:00.000Z",
                          },
                        ],
                      },
                    },
                  }),
                  compareDigest: "bis-1",
                },
              },
            },
          });
        }
        if (
          query.includes("ImportBatchDefinition") ||
          query.includes("KlaviyoOutboxDefinition") ||
          query.includes("PrivacyDefinition")
        ) {
          return Response.json({
            data: {
              metaobjectDefinitionByType: {
                id: "gid://shopify/MetaobjectDefinition/1",
                fieldDefinitions: [
                  { key: "status" },
                  { key: "created_at" },
                  { key: "item_count" },
                  { key: "caller" },
                  { key: "shop" },
                  { key: "validate_only" },
                  { key: "progress" },
                  ...chunkKeys("results").map((key) => ({ key })),
                  ...chunkKeys("operations").map((key) => ({ key })),
                ],
              },
            },
          });
        }
        if (
          query.includes("ImportBatches") ||
          query.includes("ListKlaviyoOutbox") ||
          query.includes("ListPrivacyEntries")
        ) {
          return Response.json({
            data: {
              shop: { id: "gid://shopify/Shop/1" },
              metaobjects: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    const categories = await customerDataCategories(admin, "42");
    expect(categories).toContain(`back-in-stock alerts ${MARKET}: on`);
    expect(categories).toContain(`back-in-stock subscriptions ${MARKET}: 1`);
    expect(categories.join(" ")).not.toMatch(/blocked/i);
    const erasure = readFileSync(join(root, "app/lib/erasure.server.ts"), "utf8");
    expect(erasure).not.toMatch(/emails were blocked/i);
    expect(erasure).not.toContain("block-list");
  });

  it("AC-17 hooks reconciliation after merge, expiry removal and import write", () => {
    const proxy = readFileSync(
      join(root, "app/lib/saved-items-proxy.server.ts"),
      "utf8",
    );
    const expiry = readFileSync(join(root, "app/lib/expiry.server.ts"), "utf8");
    const imported = readFileSync(
      join(root, "app/lib/import-process.server.ts"),
      "utf8",
    );
    expect(proxy).toContain("reconcileBackInStockSafe");
    expect(expiry).toContain("reconcileCustomersSafe");
    expect(imported).toContain("reconcileBackInStockSafe");
  });
});
