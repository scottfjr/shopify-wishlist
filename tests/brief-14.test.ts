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
import {
  resetExpiryLocksForTests,
  resetExpiryPreviewsForTests,
  runExpiry,
  setExpirySleepForTests,
} from "../app/lib/expiry.server";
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
  resetExpiryLocksForTests();
  resetExpiryPreviewsForTests();
  setExpirySleepForTests(null);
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

    for (const blank of ["", "   ", "\n"]) {
      const empty = parseBackInStockDocument(blank);
      expect(empty.status).toBe("damaged");
      expect(marketAlertsOn(empty, MARKET)).toBeNull();
    }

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

const OTHER_MARKET = "bbbbbbbbbbbb";

function reconcileAdmin(options: {
  marketingState: string;
  alerts?: boolean;
  damaged?: boolean;
  items?: Array<ReturnType<typeof item>>;
  availableForSale?: boolean;
  recorded?: Array<{ variantId: string; createdAt: string }>;
  settings?: Record<string, unknown>;
  markets?: Array<{
    key: string;
    alerts?: boolean;
    items: Array<ReturnType<typeof item>>;
    recorded?: Array<{ variantId: string; createdAt: string }>;
  }>;
  availability?: Record<string, boolean>;
  consentReads?: string[];
  failWriteFor?: string;
}): { admin: AdminGraphqlClient; writes: string[]; stored: () => string | null } {
  const writes: string[] = [];
  const markets = options.markets ?? [
    {
      key: MARKET,
      alerts: options.alerts,
      items: options.items ?? [item("222")],
      recorded: options.recorded,
    },
  ];
  let stored =
    options.damaged
      ? "{bad"
      : markets.every(
            (market) => market.alerts == null && !market.recorded?.length,
          )
        ? null
        : JSON.stringify({
            markets: Object.fromEntries(
              markets.map((market) => [
                market.key,
                {
                  alerts: market.alerts === true,
                  changedAt: "2026-12-24T10:00:00.000Z",
                  subscriptions: market.recorded ?? [],
                },
              ]),
            ),
          });
  let consentReads = 0;
  const admin: AdminGraphqlClient = {
    async graphql(query, request) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      if (query.includes("CustomerBackInStockConsent")) {
        const marketingState =
          options.consentReads?.[consentReads] ?? options.marketingState;
        consentReads += 1;
        return Response.json({
          data: {
            customer: {
              id: "gid://shopify/Customer/42",
              locale: "en",
              defaultEmailAddress: {
                emailAddress: "shopper@example.com",
                marketingState,
              },
            },
          },
        });
      }
      if (query.includes("SetCustomerBackInStockState")) {
        const metafields = (request?.variables?.metafields ?? []) as Array<{
          value: string;
        }>;
        const next = metafields[0]?.value ?? stored;
        if (
          options.failWriteFor &&
          next?.includes(`"variantId":"${options.failWriteFor}"`) &&
          !stored?.includes(`"variantId":"${options.failWriteFor}"`)
        ) {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ message: "record write failed" }],
              },
            },
          });
        }
        stored = next;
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
                  ...options.settings,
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
              nodes: markets.map((market, index) => ({
                id: `gid://shopify/Market/${index + 1}`,
                name: market.key,
                metafield: { value: market.key },
              })),
            },
          },
        });
      }
      if (query.includes("CustomerSavedItemsList")) {
        const key = String(request?.variables?.key ?? "");
        const market = markets.find((entry) => `list_${entry.key}` === key);
        return Response.json({
          data: {
            customer: {
              id: "gid://shopify/Customer/42",
              metafield: {
                value: JSON.stringify(market?.items ?? []),
                compareDigest: "list-1",
              },
            },
          },
        });
      }
      if (query.includes("BackInStockVariantAvailability")) {
        const ids = (request?.variables?.ids ?? []) as string[];
        return Response.json({
          data: {
            nodes: ids.map((id) => {
              const variantId = id.replace("gid://shopify/ProductVariant/", "");
              const available =
                options.availability?.[variantId] ??
                options.availableForSale === true;
              return { id, availableForSale: available };
            }),
          },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
  return { admin, writes, stored: () => stored };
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

  it("AC-8 leaves remote membership unchanged on a second run and restores a consumed subscription", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const remote = new Set<string>();
    const creates: string[] = [];
    setKlaviyoTransportForTests(async (_url, init) => {
      const body = JSON.parse(init.body) as {
        data: { relationships: { variant: { data: { id: string } } } };
      };
      const variantId = body.data.relationships.variant.data.id.replace(
        "$shopify:::$default:::",
        "",
      );
      creates.push(variantId);
      remote.add(variantId);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const { admin } = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      alerts: true,
      availableForSale: false,
    });
    await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
      ok: true,
      created: ["222"],
    });
    expect(creates).toEqual(["222"]);
    expect([...remote]).toEqual(["222"]);

    creates.length = 0;
    await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
      ok: true,
      created: ["222"],
    });
    expect(creates).toEqual(["222"]);
    expect([...remote]).toEqual(["222"]);

    remote.delete("222");
    creates.length = 0;
    await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
      ok: true,
      created: ["222"],
    });
    expect(creates).toEqual(["222"]);
    expect([...remote]).toEqual(["222"]);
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

  it("creates nothing when Klaviyo is off globally, overridden off, or damaged", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const calls: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      calls.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    for (const settings of [
      { klaviyoEnabled: false },
      { markets: { [MARKET]: { klaviyoEnabled: false } } },
      { klaviyoEnabled: "yes" },
    ]) {
      const { admin } = reconcileAdmin({
        marketingState: "SUBSCRIBED",
        alerts: true,
        availableForSale: false,
        settings,
      });
      await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
        ok: true,
        created: [],
      });
    }
    expect(calls).toEqual([]);
  });

  it("still creates a shared variant wanted in another Klaviyo-enabled market", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const creates: string[] = [];
    setKlaviyoTransportForTests(async (_url, init) => {
      creates.push(init.body);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const { admin } = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      settings: { markets: { [MARKET]: { klaviyoEnabled: false } } },
      markets: [
        { key: MARKET, alerts: true, items: [item("222")] },
        { key: OTHER_MARKET, alerts: true, items: [item("222")] },
      ],
      availableForSale: false,
    });
    await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
      ok: true,
      created: ["222"],
    });
    expect(creates).toHaveLength(1);
    expect(creates[0]).toContain("$shopify:::$default:::222");
  });

  it("creates nothing further when consent becomes PENDING or UNSUBSCRIBED between variants", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    for (const later of ["PENDING", "UNSUBSCRIBED"]) {
      const creates: string[] = [];
      setKlaviyoTransportForTests(async (_url, init) => {
        creates.push(init.body);
        return { status: 202, body: "", retryAfterMs: null };
      });
      const { admin, stored } = reconcileAdmin({
        marketingState: "SUBSCRIBED",
        alerts: true,
        items: [item("222"), item("333", "112")],
        availability: { "222": false, "333": false },
        // First read builds the wanted set. The next read is immediately
        // before the first create. The following read is before the second.
        consentReads: ["SUBSCRIBED", "SUBSCRIBED", later],
      });
      await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
        ok: true,
        created: ["222"],
      });
      expect(creates).toHaveLength(1);
      expect(creates[0]).toContain("$shopify:::$default:::222");
      expect(stored()).toContain("222");
      expect(stored()).not.toContain("333");
    }
  });

  it("records B when A is rejected and continues the run", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const creates: string[] = [];
    setKlaviyoTransportForTests(async (_url, init) => {
      creates.push(init.body);
      if (init.body.includes("$shopify:::$default:::222")) {
        return { status: 400, body: "missing variant", retryAfterMs: null };
      }
      return { status: 202, body: "", retryAfterMs: null };
    });
    const { admin, stored } = reconcileAdmin({
      marketingState: "SUBSCRIBED",
      alerts: true,
      items: [item("222"), item("333", "112")],
      availability: { "222": false, "333": false },
    });
    await expect(reconcileBackInStock(admin, "42")).resolves.toMatchObject({
      ok: false,
      created: ["333"],
      failed: ["222"],
    });
    expect(creates).toHaveLength(2);
    expect(stored()).toContain("333");
    expect(stored()).not.toContain('"variantId":"222"');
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
    expect(expiry).toContain("applied.changedCustomers");
    expect(imported).toContain("reconcileBackInStockSafe");
  });

  it("AC-17 reconciles only customers whose expiry writes removed items", async () => {
    setExpirySleepForTests(async () => undefined);
    const reconciled: string[] = [];
    const expired = {
      p: "111",
      v: "222",
      t: "2020-01-01T00:00:00.000Z",
      i: null,
      s: "storefront",
      pr: null,
    };
    const live = new Map([
      [
        "gid://shopify/Customer/1:list_uk",
        { items: [expired], digest: "digest-1" },
      ],
      [
        "gid://shopify/Customer/2:list_uk",
        { items: [expired], digest: "digest-2" },
      ],
    ]);
    const writesByCustomer = new Map<string, number>();
    const admin: AdminGraphqlClient = {
      async graphql(query, request) {
        const existing = existingDefinitionResponse(query);
        if (existing) return existing;
        const cost = {
          throttleStatus: {
            maximumAvailable: 4000,
            currentlyAvailable: 3900,
            restoreRate: 200,
          },
        };
        if (query.includes("ShopSavedItemsSettings")) {
          return Response.json({
            data: {
              shop: {
                id: "gid://shopify/Shop/1",
                metafield: {
                  value: JSON.stringify({
                    retentionDays: 30,
                    expiryEnabled: true,
                  }),
                  compareDigest: "settings",
                },
              },
            },
            extensions: { cost },
          });
        }
        if (query.includes("StartSavedItemsExpiryRead")) {
          return Response.json({
            data: {
              bulkOperationRunQuery: {
                bulkOperation: {
                  id: "gid://shopify/BulkOperation/1",
                  status: "CREATED",
                },
                userErrors: [],
              },
            },
            extensions: { cost },
          });
        }
        if (query.includes("SavedItemsExpiryBulk")) {
          return Response.json({
            data: {
              bulkOperation: {
                id: "gid://shopify/BulkOperation/1",
                status: "COMPLETED",
                errorCode: null,
                url: "https://example.test/bulk.jsonl",
              },
            },
            extensions: { cost },
          });
        }
        if (query.includes("SetCustomerSavedItemsList")) {
          const metafields = (request?.variables?.metafields ?? []) as Array<{
            ownerId: string;
            key: string;
            value: string;
          }>;
          const owners = metafields.map((field) => field.ownerId);
          if (owners.includes("gid://shopify/Customer/2")) {
            return Response.json({
              data: {
                metafieldsSet: {
                  userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
                },
              },
              extensions: { cost },
            });
          }
          for (const field of metafields) {
            const count = (writesByCustomer.get(field.ownerId) ?? 0) + 1;
            writesByCustomer.set(field.ownerId, count);
            if (field.ownerId === "gid://shopify/Customer/1" && count === 1) {
              return Response.json({
                data: {
                  metafieldsSet: {
                    userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
                  },
                },
                extensions: { cost },
              });
            }
            live.set(`${field.ownerId}:${field.key}`, {
              items: JSON.parse(field.value) as typeof expired[],
              digest: "digest-next",
            });
          }
          return Response.json({
            data: { metafieldsSet: { metafields: [], userErrors: [] } },
            extensions: { cost },
          });
        }
        if (query.includes("CustomerSavedItemsList")) {
          const id = String(request?.variables?.id);
          const key = String(request?.variables?.key);
          const current = live.get(`${id}:${key}`);
          return Response.json({
            data: {
              customer: {
                id,
                metafield: current
                  ? {
                      value: JSON.stringify(current.items),
                      compareDigest: current.digest,
                    }
                  : null,
              },
            },
            extensions: { cost },
          });
        }
        if (query.includes("CreateSettingsChange")) {
          return Response.json({
            data: {
              metaobjectCreate: { metaobject: { id: "log" }, userErrors: [] },
            },
            extensions: { cost },
          });
        }
        if (query.includes("CreatePrivacyEntry")) {
          return Response.json({
            data: {
              metaobjectCreate: {
                metaobject: { id: "outcome", handle: "outcome" },
                userErrors: [],
              },
            },
            extensions: { cost },
          });
        }
        if (query.includes("AnalyticsSnapshotKeys")) {
          return Response.json({
            data: {
              shop: {
                metafields: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
              },
            },
            extensions: { cost },
          });
        }
        if (
          query.includes("AnalyticsSnapshot") ||
          query.includes("SetAnalyticsSnapshot")
        ) {
          return Response.json({
            data: {
              shop: {
                id: "gid://shopify/Shop/1",
                metafield: { value: null, compareDigest: null },
              },
              metafieldsSet: { userErrors: [] },
            },
            extensions: { cost },
          });
        }
        if (query.includes("CustomerBackInStockConsent")) {
          reconciled.push(String(request?.variables?.id));
          return Response.json({
            data: {
              customer: {
                id: String(request?.variables?.id),
                locale: "en",
                defaultEmailAddress: {
                  emailAddress: "shopper@example.com",
                  marketingState: "UNSUBSCRIBED",
                },
              },
            },
          });
        }
        if (query.includes("CustomerBackInStockState")) {
          return Response.json({
            data: {
              customer: {
                id: String(request?.variables?.id),
                metafield: null,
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
                    metafield: { value: "uk" },
                  },
                ],
              },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    const report = await runExpiry({
      shop: "shop.myshopify.com",
      admin,
      actor: "42",
      nowMs: Date.parse("2026-12-23T00:00:00.000Z"),
      download: async () =>
        [
          JSON.stringify({ id: "gid://shopify/Customer/1" }),
          JSON.stringify({
            key: "list_uk",
            value: JSON.stringify([expired]),
            compareDigest: "digest-1",
            __parentId: "gid://shopify/Customer/1",
          }),
          JSON.stringify({ id: "gid://shopify/Customer/2" }),
          JSON.stringify({
            key: "list_uk",
            value: JSON.stringify([expired]),
            compareDigest: "digest-2",
            __parentId: "gid://shopify/Customer/2",
          }),
        ].join("\n"),
    });
    expect(report).toMatchObject({ itemsRemoved: 1, listsSkipped: 1 });
    expect(reconciled).toEqual(["gid://shopify/Customer/1"]);
  });
});
