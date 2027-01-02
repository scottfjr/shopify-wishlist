import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { handleAdminExpiryForm } from "../app/lib/admin-expiry.server";
import { loadOperationsPage } from "../app/lib/admin-operations.server";
import { ensureChangeLogDefinition, listChangeLog } from "../app/lib/change-log.server";
import {
  DEFINITION_NAME_IN_USE_PREFIX,
  DefinitionBlockedError,
  classifyDefinitionCreate,
} from "../app/lib/definition-create.server";
import {
  cancelScheduledErasureDrainForTests,
  processErasureJobs,
} from "../app/lib/erasure.server";
import {
  dryRunExpiry,
  resetExpiryLocksForTests,
  runExpiry,
} from "../app/lib/expiry.server";
import { computeHealthSummary } from "../app/lib/health.server";
import { ensureImportBatchDefinition } from "../app/lib/import-records.server";
import {
  cancelScheduledKlaviyoDrainForTests,
  drainKlaviyoOutbox,
} from "../app/lib/klaviyo-drain.server";
import { enqueueSavedItem } from "../app/lib/klaviyo-enqueue.server";
import { ensureOutboxDefinition } from "../app/lib/klaviyo-outbox.server";
import * as log from "../app/lib/log.server";
import {
  ensureMarketKeyDefinition,
  syncMarketKeys,
} from "../app/lib/market-keys.server";
import {
  handleCustomerRedact,
  handleDataRequest,
} from "../app/lib/privacy.server";
import {
  ensureDataRequestDefinition,
  ensureErasureJobDefinition,
  ensureExpiryOutcomeDefinition,
} from "../app/lib/privacy-records.server";
import { signAppProxyQuery } from "../app/lib/proxy-auth.server";
import { hardeningQueryResponse } from "./definition-mocks";
import { handleSaveRequest } from "../app/lib/saved-items-proxy.server";
import { addItem, ensureListDefinition } from "../app/lib/saved-items.server";
import { handleSchedulerExpiry } from "../app/lib/scheduler-expiry.server";
import {
  ensureSettingsDefinition,
  saveSettings,
} from "../app/lib/settings.server";
import { defaultMarkerForm, validateSettingsForm } from "../app/lib/settings-validate";

vi.mock("../app/shopify.server", () => ({
  authenticate: {
    admin: async () => ({
      admin: currentAdmin,
      session: { shop: "sfjr-wishlist-dev-2.myshopify.com" },
      sessionToken: { sub: "staff-1" },
    }),
  },
}));

vi.mock("../app/lib/staff.server", () => ({
  staffIdentity: () => "staff-1",
}));

vi.mock("../app/lib/expiry.server", async () => {
  const actual = await vi.importActual<typeof import("../app/lib/expiry.server")>(
    "../app/lib/expiry.server",
  );
  return {
    ...actual,
    adminFromOfflineShop: async () => currentAdmin,
  };
});

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BLOCKED_MESSAGE =
  "Namespace and key is already in use for a set of your metafields.";
const SECRET = "hush";
const NOW = 1_317_327_555;
const MARKET = "acb9f40e6001";

let currentAdmin: AdminGraphqlClient = {
  graphql: async () => Response.json({ data: {} }),
};

afterEach(() => {
  cancelScheduledKlaviyoDrainForTests();
  cancelScheduledErasureDrainForTests();
  resetExpiryLocksForTests();
  vi.restoreAllMocks();
  delete process.env.KLAVIYO_API_KEY;
});

function json(data: unknown): Response {
  return Response.json({ data });
}

function blockedErrors(fields: string[]) {
  return fields.map((field) => ({
    field: ["definition", field],
    message: BLOCKED_MESSAGE,
    code: "INVALID",
  }));
}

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

function errorLogs() {
  return vi.spyOn(log, "logError");
}

function blockedLogCalls(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.filter((call) => call[0] === "definition_blocked");
}

function logText(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls.map((call) => JSON.stringify(call)).join("\n");
}

describe("definition create classification", () => {
  it("classifies the captured 1 Jan 2027 payload as blocked", () => {
    expect(DEFINITION_NAME_IN_USE_PREFIX).toBe(
      "Namespace and key is already in use",
    );
    expect(
      classifyDefinitionCreate(blockedErrors(["event_id", "payload"])),
    ).toEqual({ kind: "blocked", firstMessage: BLOCKED_MESSAGE });
  });

  it("keeps ok and all-TAKEN results unchanged", () => {
    expect(classifyDefinitionCreate([])).toEqual({ kind: "ok" });
    expect(
      classifyDefinitionCreate([
        { code: "TAKEN", message: "Type has already been taken" },
        { code: "TAKEN", message: "Type has already been taken" },
      ]),
    ).toEqual({ kind: "taken" });
  });

  it("treats a mixed error shape as failed and joins the messages", () => {
    expect(
      classifyDefinitionCreate([
        { code: "INVALID", message: BLOCKED_MESSAGE },
        { code: "INVALID", message: "Name is invalid" },
      ]),
    ).toEqual({
      kind: "failed",
      message: `${BLOCKED_MESSAGE}; Name is invalid`,
    });
  });

  it("does not spell the prefix out again at any ensure site", () => {
    const sites = [
      "app/lib/klaviyo-outbox.server.ts",
      "app/lib/change-log.server.ts",
      "app/lib/import-records.server.ts",
      "app/lib/privacy-records.server.ts",
      "app/lib/settings.server.ts",
      "app/lib/market-keys.server.ts",
      "app/lib/saved-items.server.ts",
    ];
    for (const site of sites) {
      const source = readFileSync(join(root, site), "utf8");
      expect(source).toContain("settleDefinitionCreate");
      expect(source).not.toContain(DEFINITION_NAME_IN_USE_PREFIX);
    }
  });
});

type EnsureCase = {
  name: string;
  type: string;
  lookup: string;
  create: string;
  fields: string[];
  metafield?: boolean;
  run: (admin: AdminGraphqlClient) => Promise<void>;
};

const ENSURE_CASES: EnsureCase[] = [
  {
    name: "outbox",
    type: "$app:klaviyo_outbox",
    lookup: "KlaviyoOutboxDefinition",
    create: "EnsureKlaviyoOutboxDefinition",
    fields: ["event_id", "payload"],
    run: (admin) => ensureOutboxDefinition(admin),
  },
  {
    name: "change log",
    type: "$app:settings_change_log",
    lookup: "SettingsChangeLogDefinition",
    create: "EnsureSettingsChangeDefinition",
    fields: ["occurred_at", "actor", "summary", "details"],
    run: (admin) => ensureChangeLogDefinition(admin),
  },
  {
    name: "import batch",
    type: "$app:import_batch",
    lookup: "ImportBatchDefinition",
    create: "EnsureImportBatchDefinition",
    fields: ["status", "created_at"],
    run: (admin) => ensureImportBatchDefinition(admin),
  },
  {
    name: "data request",
    type: "$app:data_request",
    lookup: "PrivacyDefinition",
    create: "EnsurePrivacyDefinition",
    fields: ["shop", "received_at"],
    run: (admin) => ensureDataRequestDefinition(admin),
  },
  {
    name: "erasure job",
    type: "$app:erasure_job",
    lookup: "PrivacyDefinition",
    create: "EnsurePrivacyDefinition",
    fields: ["shop", "status"],
    run: (admin) => ensureErasureJobDefinition(admin),
  },
  {
    name: "expiry outcome",
    type: "$app:expiry_outcome",
    lookup: "PrivacyDefinition",
    create: "EnsurePrivacyDefinition",
    fields: ["occurred_at", "status"],
    run: (admin) => ensureExpiryOutcomeDefinition(admin),
  },
  {
    name: "settings",
    type: "$app:settings",
    lookup: "ShopSettingsDefinition",
    create: "CreateShopSettingsDefinition",
    fields: ["settings"],
    metafield: true,
    run: (admin) => ensureSettingsDefinition(admin),
  },
  {
    name: "market keys",
    type: "$app:saved_items_key",
    lookup: "MarketKeyDefinition",
    create: "CreateMarketKeyDefinition",
    fields: ["saved_items_key"],
    metafield: true,
    run: (admin) => ensureMarketKeyDefinition(admin),
  },
  {
    name: "saved items list",
    type: `list_${MARKET}`,
    lookup: "CustomerSavedItemsDefinition",
    create: "CreateCustomerSavedItemsDefinition",
    fields: [`list_${MARKET}`],
    metafield: true,
    run: (admin) => ensureListDefinition(admin, MARKET),
  },
];

function ensureAdmin(
  testCase: EnsureCase,
  errors: Array<{ code?: string; message: string }>,
): AdminGraphqlClient {
  return {
    async graphql(query) {
      const brief17 = hardeningQueryResponse(query, undefined);
      if (brief17) return brief17;
      if (query.includes(testCase.create)) {
        if (testCase.metafield) {
          return json({
            metafieldDefinitionCreate: {
              createdDefinition: null,
              userErrors: errors,
            },
          });
        }
        return json({
          metaobjectDefinitionCreate: {
            metaobjectDefinition: null,
            userErrors: errors,
          },
        });
      }
      if (query.includes(testCase.lookup)) {
        if (testCase.metafield) {
          return json({ metafieldDefinitions: { nodes: [] } });
        }
        return json({ metaobjectDefinitionByType: null });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
}

describe("every ensure site classifies the captured blocked payload", () => {
  for (const testCase of ENSURE_CASES) {
    it(`classifies a blocked ${testCase.name} create without repeating field messages`, async () => {
      const spy = errorLogs();
      const admin = ensureAdmin(testCase, blockedErrors(testCase.fields));
      await expect(testCase.run(admin)).rejects.toBeInstanceOf(
        DefinitionBlockedError,
      );
      const blocked = blockedLogCalls(spy);
      expect(blocked).toHaveLength(1);
      expect(blocked[0]?.[1]).toEqual({
        type: testCase.type,
        error: BLOCKED_MESSAGE,
      });
      const repeated = `${BLOCKED_MESSAGE}; ${BLOCKED_MESSAGE}`;
      expect(logText(spy)).not.toContain(repeated);
    });

    it(`keeps TAKEN and empty creates successful for ${testCase.name}`, async () => {
      await expect(
        testCase.run(ensureAdmin(testCase, [])),
      ).resolves.toBeUndefined();
      await expect(
        testCase.run(
          ensureAdmin(testCase, [
            { code: "TAKEN", message: "Type has already been taken" },
          ]),
        ),
      ).resolves.toBeUndefined();
    });

    it(`throws the joined messages for any other ${testCase.name} create error`, async () => {
      await expect(
        testCase.run(
          ensureAdmin(testCase, [
            { code: "INVALID", message: BLOCKED_MESSAGE },
            { code: "INVALID", message: "Name is invalid" },
          ]),
        ),
      ).rejects.toThrow(`${BLOCKED_MESSAGE}; Name is invalid`);
    });
  }
});

function healthAdmin(options: {
  blockedOutbox?: boolean;
  blockedImport?: boolean;
  blockedExpiry?: boolean;
  blockedErasure?: boolean;
  blockedDataRequest?: boolean;
  blockedSettings?: boolean;
  blockedMarketKeys?: boolean;
  unqueued?: string;
}): AdminGraphqlClient {
  return {
    async graphql(query, graphqlOptions) {
      const brief17 = hardeningQueryResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
      if (query.includes("EnsureKlaviyoOutboxDefinition")) {
        return json({
          metaobjectDefinitionCreate: {
            userErrors: blockedErrors(["event_id", "payload"]),
          },
        });
      }
      if (query.includes("KlaviyoOutboxDefinition")) {
        return json({
          metaobjectDefinitionByType: options.blockedOutbox
            ? null
            : { id: "def" },
        });
      }
      if (query.includes("ListKlaviyoOutbox")) {
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        });
      }
      if (query.includes("ShopSavedItemsSettings")) {
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: {
              value: JSON.stringify({ outboxPendingFaultHours: 24 }),
              compareDigest: "s",
            },
          },
        });
      }
      if (query.includes("CreateShopSettingsDefinition")) {
        return json({
          metafieldDefinitionCreate: {
            userErrors: blockedErrors(["settings"]),
          },
        });
      }
      if (query.includes("ShopSettingsDefinition")) {
        return json({
          metafieldDefinitions: {
            nodes: options.blockedSettings ? [] : [{ id: "def" }],
          },
        });
      }
      if (query.includes("UnmatchedMarketCount")) {
        return json({
          shop: { id: "gid://shopify/Shop/1", metafield: { value: "0" } },
        });
      }
      if (query.includes("UnqueuedKlaviyoCount")) {
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: { value: options.unqueued ?? "0" },
          },
        });
      }
      if (query.includes("CreateMarketKeyDefinition")) {
        return json({
          metafieldDefinitionCreate: {
            userErrors: blockedErrors(["saved_items_key"]),
          },
        });
      }
      if (query.includes("MarketKeyDefinition")) {
        return json({
          metafieldDefinitions: {
            nodes: options.blockedMarketKeys ? [] : [{ id: "def" }],
          },
        });
      }
      if (query.includes("EnsurePrivacyDefinition")) {
        return json({
          metaobjectDefinitionCreate: {
            userErrors: blockedErrors(["shop", "status"]),
          },
        });
      }
      if (query.includes("PrivacyDefinition")) {
        const type = String(graphqlOptions?.variables?.type ?? "");
        const blocked =
          (type === "$app:expiry_outcome" && options.blockedExpiry) ||
          (type === "$app:erasure_job" && options.blockedErasure) ||
          (type === "$app:data_request" && options.blockedDataRequest);
        return json({
          metaobjectDefinitionByType: blocked ? null : { id: "def" },
        });
      }
      if (query.includes("ListPrivacyEntries")) {
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        });
      }
      if (query.includes("EnsureImportBatchDefinition")) {
        return json({
          metaobjectDefinitionCreate: {
            userErrors: blockedErrors(["status", "created_at"]),
          },
        });
      }
      if (query.includes("ImportBatchDefinition")) {
        return json({
          metaobjectDefinitionByType: options.blockedImport
            ? null
            : {
                id: "def",
                fieldDefinitions: [
                  "status",
                  "created_at",
                  "item_count",
                  "results",
                  "results_2",
                  "results_3",
                  "results_4",
                  "results_5",
                  "results_6",
                  "results_7",
                  "results_8",
                  "caller",
                  "shop",
                  "validate_only",
                  "operations",
                  "operations_2",
                  "operations_3",
                  "operations_4",
                  "operations_5",
                  "operations_6",
                  "operations_7",
                  "operations_8",
                  "progress",
                ].map((key) => ({ key })),
              },
        });
      }
      if (query.includes("ImportBatchStateIndex")) {
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafields: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ key: "imp-1_s", value: "failed" }],
            },
          },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
}

describe("health summary blocked faults", () => {
  it("records definition_blocked_outbox and leaves outbox counts null", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ blockedOutbox: true, unqueued: "4" }),
    );
    expect(summary.faults).toContain("definition_blocked_outbox");
    expect(summary.faults).not.toContain("unknown_outbox");
    expect(summary.outbox.pending).toBeNull();
    expect(summary.failedImportBatches).toBe(1);
    expect(summary.unqueuedKlaviyoEvents).toBe(4);
    expect(summary.healthy).toBe(false);
  });

  it("records definition_blocked_import and not unknown_import", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ blockedImport: true }),
    );
    expect(summary.faults).toContain("definition_blocked_import");
    expect(summary.faults).not.toContain("unknown_import");
    expect(summary.failedImportBatches).toBeNull();
    expect(summary.outbox.pending).toBe(0);
  });

  it("records the remaining blocked health faults", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({
        blockedExpiry: true,
        blockedErasure: true,
        blockedDataRequest: true,
        blockedSettings: true,
        blockedMarketKeys: true,
      }),
    );
    expect(summary.faults).toEqual(
      expect.arrayContaining([
        "definition_blocked_expiry",
        "definition_blocked_erasure",
        "definition_blocked_data_request",
        "definition_blocked_settings",
        "definition_blocked_market_keys",
      ]),
    );
    expect(summary.faults).not.toContain("unknown_expiry");
    expect(summary.faults).not.toContain("unknown_erasure");
  });

  it("leaves the damaged-settings count null when the settings definition is blocked", async () => {
    const summary = await computeHealthSummary(
      healthAdmin({ blockedSettings: true }),
    );
    expect(summary.faults).toContain("definition_blocked_settings");
    expect(summary.faults).not.toContain("unknown_settings");
    expect(summary.damagedSettings).toBeNull();
  });
});

describe("operations and drain under a blocked definition", () => {
  it("degrades the import and change-log sections and logs blocked once per read", async () => {
    const spy = errorLogs();
    const admin: AdminGraphqlClient = {
      async graphql(query) {
      const brief17 = hardeningQueryResponse(query, undefined);
      if (brief17) return brief17;
        if (query.includes("EnsureImportBatchDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["status", "created_at"]),
            },
          });
        }
        if (query.includes("ImportBatchDefinition")) {
          return json({ metaobjectDefinitionByType: null });
        }
        if (query.includes("EnsureSettingsChangeDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["occurred_at", "actor"]),
            },
          });
        }
        if (query.includes("SettingsChangeLogDefinition")) {
          return json({ metaobjectDefinitionByType: null });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    const page = await loadOperationsPage(admin);
    expect(page.batches.status).toBe("unreadable");
    expect(page.entries.status).toBe("unreadable");
    expect(page.requests.status).toBe("ok");
    const blocked = blockedLogCalls(spy);
    expect(blocked.length).toBeGreaterThanOrEqual(2);
    expect(logText(spy)).not.toContain(`${BLOCKED_MESSAGE}; ${BLOCKED_MESSAGE}`);
    await expect(listChangeLog(admin)).rejects.toBeInstanceOf(
      DefinitionBlockedError,
    );
  });

  it("stops a drain before any send and does not log klaviyo_drain_failed", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const spy = errorLogs();
    const statuses: string[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query) {
      const brief17 = hardeningQueryResponse(query, undefined);
      if (brief17) return brief17;
        if (query.includes("KlaviyoQueueBackoff")) {
          return json({ shop: { metafield: null } });
        }
        if (query.includes("ShopSavedItemsSettings")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({ klaviyoEnabled: true }),
                compareDigest: "s",
              },
            },
          });
        }
        if (query.includes("OutboxClaimMetafields")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        if (query.includes("EnsureKlaviyoOutboxDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["event_id", "payload"]),
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: null });
        }
        if (query.includes("SetKlaviyoOutboxState")) {
          statuses.push("wrote");
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await drainKlaviyoOutbox(admin);
    expect(statuses).toEqual([]);
    expect(spy.mock.calls.some((call) => call[0] === "klaviyo_drain_failed")).toBe(
      false,
    );
    expect(blockedLogCalls(spy)).toHaveLength(1);
    expect(blockedLogCalls(spy)[0]?.[1]).toMatchObject({
      type: "$app:klaviyo_outbox",
    });
  });
});

describe("settings save and change log", () => {
  it("fails the save, writes no settings, and leaves change log unreadable", async () => {
    const spy = errorLogs();
    const writes: unknown[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query) {
      const brief17 = hardeningQueryResponse(query, undefined);
      if (brief17) return brief17;
        if (query.includes("ShopSavedItemsSettings")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({
                  savedItemsLimit: 250,
                  systemMax: 500,
                  unavailableItems: "show",
                }),
                compareDigest: "digest-1",
              },
            },
          });
        }
        if (query.includes("EnsureSettingsChangeDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["occurred_at", "actor"]),
            },
          });
        }
        if (query.includes("SettingsChangeLogDefinition")) {
          return json({ metaobjectDefinitionByType: null });
        }
        if (query.includes("SetShopSavedItemsSettings")) {
          writes.push(query);
          return json({ metafieldsSet: { userErrors: [] } });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await expect(
      saveSettings({
        admin,
        actor: "staff-1",
        version: "digest-1",
        write: launchWrite(),
      }),
    ).rejects.toBeInstanceOf(DefinitionBlockedError);
    expect(writes).toHaveLength(0);
    const page = await loadOperationsPage(admin, {
      requests: async () => [],
      jobs: async () => [],
      outcomes: async () => [],
      batches: async () => [],
    });
    expect(page.entries.status).toBe("unreadable");
    expect(logText(spy)).toContain("$app:settings_change_log");
    expect(logText(spy)).not.toContain(`${BLOCKED_MESSAGE}; ${BLOCKED_MESSAGE}`);
    const summary = await computeHealthSummary(healthAdmin({}));
    expect(summary.faults).not.toContain("definition_blocked_change_log");
  });
});

describe("compliance webhooks and erasure", () => {
  it("returns 5xx and writes nothing when the data-request definition is blocked", async () => {
    const spy = errorLogs();
    const created: unknown[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query) {
      const brief17 = hardeningQueryResponse(query, undefined);
      if (brief17) return brief17;
        if (query.includes("EnsurePrivacyDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["shop", "received_at"]),
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: null });
        }
        if (query.includes("CreatePrivacyEntry")) {
          created.push(query);
          return json({
            metaobjectCreate: {
              metaobject: { id: "req", handle: "req" },
              userErrors: [],
            },
          });
        }
        if (query.includes("CustomerAppMetafields")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    const response = await handleDataRequest({
      shop: "shop.myshopify.com",
      topic: "customers/data_request",
      payload: {
        shop_domain: "shop.myshopify.com",
        customer: { id: 9, email: "a@example.com" },
      },
      admin,
    });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(created).toHaveLength(0);
    expect(blockedLogCalls(spy)).toHaveLength(1);
  });

  it("returns 5xx and writes nothing when the erasure-job definition is blocked", async () => {
    const created: unknown[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query) {
      const brief17 = hardeningQueryResponse(query, undefined);
      if (brief17) return brief17;
        if (query.includes("EnsurePrivacyDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["shop", "status"]),
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: null });
        }
        if (query.includes("CreatePrivacyEntry")) {
          created.push(query);
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    const response = await handleCustomerRedact({
      shop: "shop.myshopify.com",
      topic: "customers/redact",
      payload: {
        shop_domain: "shop.myshopify.com",
        customer: { id: 9, email: "a@example.com" },
      },
      admin,
    });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(created).toHaveLength(0);
  });

  it("returns 5xx and writes nothing when admin is unavailable", async () => {
    const dataRequest = await handleDataRequest({
      shop: "shop.myshopify.com",
      topic: "customers/data_request",
      payload: {
        shop_domain: "shop.myshopify.com",
        customer: { id: 9, email: "a@example.com" },
      },
      admin: null,
    });
    expect(dataRequest.status).toBeGreaterThanOrEqual(500);

    const redact = await handleCustomerRedact({
      shop: "shop.myshopify.com",
      topic: "customers/redact",
      payload: {
        shop_domain: "shop.myshopify.com",
        customer: { id: 9, email: "a@example.com" },
      },
      admin: null,
    });
    expect(redact.status).toBeGreaterThanOrEqual(500);
  });

  it("leaves an erasure job pending when the outbox is blocked", async () => {
    const updates: string[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
      const brief17 = hardeningQueryResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("ListPrivacyEntries")) {
          return json({
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "job",
                  handle: "job",
                  fields: [
                    { key: "shop", value: "shop.myshopify.com" },
                    { key: "received_at", value: "2026-12-01T00:00:00.000Z" },
                    { key: "customer_id", value: "9" },
                    { key: "email", value: "" },
                    { key: "status", value: "pending" },
                    { key: "last_error", value: "" },
                  ],
                },
              ],
            },
          });
        }
        if (query.includes("CustomerAppMetafields")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/9",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          });
        }
        if (query.includes("EnsureKlaviyoOutboxDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["event_id", "payload"]),
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          return json({ metaobjectDefinitionByType: null });
        }
        if (query.includes("ImportBatchDefinition")) {
          return json({
            metaobjectDefinitionByType: {
              id: "def",
              fieldDefinitions: [{ key: "status" }],
            },
          });
        }
        if (query.includes("ImportBatches")) {
          return json({
            shop: { id: "gid://shopify/Shop/1" },
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("UpdatePrivacyEntry")) {
          const fields = (graphqlOptions?.variables?.metaobject as {
            fields?: Array<{ key: string; value: string }>;
          })?.fields;
          updates.push(
            fields?.find((field) => field.key === "status")?.value ?? "",
          );
          return json({
            metaobjectUpdate: { userErrors: [] },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await processErasureJobs(admin, "shop.myshopify.com");
    expect(updates).toEqual(["pending"]);
    expect(updates).not.toContain("complete");
  });
});

describe("expiry does not start when a required definition is blocked", () => {
  function expiryAdmin(blocked: "expiry" | "change-log"): {
    admin: AdminGraphqlClient;
    scanned: { count: number };
  } {
    const scanned = { count: 0 };
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
      const brief17 = hardeningQueryResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
        if (query.includes("StartSavedItemsExpiryRead")) {
          scanned.count += 1;
        }
        if (query.includes("EnsurePrivacyDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["occurred_at", "status"]),
            },
          });
        }
        if (query.includes("PrivacyDefinition")) {
          const type = String(graphqlOptions?.variables?.type ?? "");
          return json({
            metaobjectDefinitionByType:
              blocked === "expiry" && type === "$app:expiry_outcome"
                ? null
                : { id: "def" },
          });
        }
        if (query.includes("EnsureSettingsChangeDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["occurred_at", "actor"]),
            },
          });
        }
        if (query.includes("SettingsChangeLogDefinition")) {
          return json({
            metaobjectDefinitionByType:
              blocked === "change-log" ? null : { id: "def" },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    return { admin, scanned };
  }

  it("refuses a manual run and a scheduler run without scanning customers", async () => {
    for (const blocked of ["expiry", "change-log"] as const) {
      const { admin, scanned } = expiryAdmin(blocked);
      currentAdmin = admin;
      await expect(
        runExpiry({
          shop: "sfjr-wishlist-dev-2.myshopify.com",
          admin,
          actor: "staff-1",
        }),
      ).rejects.toBeInstanceOf(DefinitionBlockedError);
      expect(scanned.count).toBe(0);

      const form = new FormData();
      form.set("intent", "run");
      const manual = await handleAdminExpiryForm(
        { request: new Request("https://app.example/app/settings") } as never,
        form,
      );
      expect(manual.ok).toBe(false);
      if (!manual.ok) {
        expect(manual.error).toContain("did not start");
      }

      process.env.SAVED_ITEMS_SCHEDULER_SECRET = "secret";
      const scheduled = await handleSchedulerExpiry(
        new Request("https://app.example/scheduler/expiry", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer secret",
          },
          body: JSON.stringify({ shop: "sfjr-wishlist-dev-2.myshopify.com" }),
        }),
        "secret",
      );
      expect(scheduled.status).toBeGreaterThanOrEqual(500);
      expect(scanned.count).toBe(0);
    }
  });

  it("does not start a preview bulk read when the gate is blocked", async () => {
    const { admin, scanned } = expiryAdmin("expiry");
    currentAdmin = admin;
    await expect(
      dryRunExpiry(admin, {
        shop: "sfjr-wishlist-dev-2.myshopify.com",
        actor: "staff-1",
      }),
    ).rejects.toBeInstanceOf(DefinitionBlockedError);
    expect(scanned.count).toBe(0);

    const form = new FormData();
    form.set("intent", "dry-run");
    const preview = await handleAdminExpiryForm(
      { request: new Request("https://app.example/app/settings") } as never,
      form,
    );
    expect(preview.ok).toBe(false);
    if (!preview.ok) {
      expect(preview.error).toContain("did not start");
    }
    expect(scanned.count).toBe(0);
  });

  it("records a failed run when a list definition blocks after the start gate", async () => {
    const outcomes: string[] = [];
    const scanned = { count: 0 };
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
      const brief17 = hardeningQueryResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
        if (query.includes("StartSavedItemsExpiryRead")) {
          scanned.count += 1;
          return json({
            bulkOperationRunQuery: {
              bulkOperation: {
                id: "gid://shopify/BulkOperation/1",
                status: "CREATED",
              },
              userErrors: [],
            },
          });
        }
        if (query.includes("SavedItemsExpiryBulk")) {
          return json({
            bulkOperation: {
              id: "gid://shopify/BulkOperation/1",
              status: "COMPLETED",
              errorCode: null,
              url: "https://example.test/bulk.jsonl",
            },
          });
        }
        if (query.includes("ShopSavedItemsSettings")) {
          return json({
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
          });
        }
        if (query.includes("PrivacyDefinition") || query.includes("SettingsChangeLogDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("CreateCustomerSavedItemsDefinition")) {
          return json({
            metafieldDefinitionCreate: {
              userErrors: blockedErrors(["list_uk"]),
            },
          });
        }
        if (query.includes("CustomerSavedItemsDefinition")) {
          return json({ metafieldDefinitions: { nodes: [] } });
        }
        if (query.includes("CreatePrivacyEntry")) {
          const fields = (
            graphqlOptions?.variables?.metaobject as {
              fields?: Array<{ key: string; value: string }>;
            }
          )?.fields;
          outcomes.push(
            fields?.find((field) => field.key === "status")?.value ?? "",
          );
          return json({
            metaobjectCreate: {
              metaobject: { id: "outcome", handle: "outcome" },
              userErrors: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    currentAdmin = admin;
    await expect(
      runExpiry({
        shop: "sfjr-wishlist-dev-2.myshopify.com",
        admin,
        actor: "staff-1",
        nowMs: Date.parse("2026-12-24T00:00:00.000Z"),
        download: async () =>
          [
            JSON.stringify({ id: "gid://shopify/Customer/1" }),
            JSON.stringify({
              key: "list_uk",
              value: JSON.stringify([
                {
                  p: "1",
                  v: "1",
                  t: "2020-01-01T00:00:00.000Z",
                  i: null,
                  s: "product",
                  w: "https://example.test",
                  pr: null,
                },
              ]),
              compareDigest: "digest-list_uk",
              __parentId: "gid://shopify/Customer/1",
            }),
          ].join("\n"),
      }),
    ).rejects.toThrow("definition blocked: list_uk");
    expect(scanned.count).toBe(1);
    expect(outcomes).toContain("failed");

    const jsonl = [
      JSON.stringify({ id: "gid://shopify/Customer/1" }),
      JSON.stringify({
        key: "list_uk",
        value: JSON.stringify([
          {
            p: "1",
            v: "1",
            t: "2020-01-01T00:00:00.000Z",
            i: null,
            s: "product",
            w: "https://example.test",
            pr: null,
          },
        ]),
        compareDigest: "digest-list_uk",
        __parentId: "gid://shopify/Customer/1",
      }),
    ].join("\n");
    vi.stubGlobal(
      "fetch",
      async () => new Response(jsonl, { status: 200 }),
    );
    const previewForm = new FormData();
    previewForm.set("intent", "dry-run");
    const preview = await handleAdminExpiryForm(
      { request: new Request("https://app.example/app/settings") } as never,
      previewForm,
    );
    expect(preview.ok).toBe(true);
    const form = new FormData();
    form.set("intent", "run");
    if (preview.ok && "preview" in preview && preview.preview) {
      form.set("previewId", String(preview.preview.previewId ?? ""));
    }
    const manual = await handleAdminExpiryForm(
      { request: new Request("https://app.example/app/settings") } as never,
      form,
    );
    expect(manual.ok).toBe(false);
    if (!manual.ok) {
      expect(manual.error).not.toContain("did not start");
      expect(manual.error).toContain("definition blocked: list_uk");
    }
    vi.unstubAllGlobals();
  });

  it("reports a failed run when the change log blocks after a customer write", async () => {
    const outcomes: string[] = [];
    const writes: unknown[] = [];
    let changeLogLookups = 0;
    const itemValue = JSON.stringify([
      {
        p: "1",
        v: "1",
        t: "2020-01-01T00:00:00.000Z",
        i: null,
        s: "product",
        w: "https://example.test",
        pr: null,
      },
    ]);
    const jsonl = [
      JSON.stringify({ id: "gid://shopify/Customer/1" }),
      JSON.stringify({
        key: "list_uk",
        value: itemValue,
        compareDigest: "digest-list_uk",
        __parentId: "gid://shopify/Customer/1",
      }),
    ].join("\n");
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
      const brief17 = hardeningQueryResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
        if (query.includes("StartSavedItemsExpiryRead")) {
          return json({
            bulkOperationRunQuery: {
              bulkOperation: {
                id: "gid://shopify/BulkOperation/1",
                status: "CREATED",
              },
              userErrors: [],
            },
          });
        }
        if (query.includes("SavedItemsExpiryBulk")) {
          return json({
            bulkOperation: {
              id: "gid://shopify/BulkOperation/1",
              status: "COMPLETED",
              errorCode: null,
              url: "https://example.test/bulk.jsonl",
            },
          });
        }
        if (query.includes("ShopSavedItemsSettings")) {
          return json({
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
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("EnsureSettingsChangeDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["occurred_at", "actor"]),
            },
          });
        }
        if (query.includes("SettingsChangeLogDefinition")) {
          changeLogLookups += 1;
          return json({
            metaobjectDefinitionByType:
              changeLogLookups <= 2 ? { id: "def" } : null,
          });
        }
        if (query.includes("CustomerSavedItemsDefinition")) {
          return json({
            metafieldDefinitions: { nodes: [{ id: "list-def" }] },
          });
        }
        if (query.includes("SetCustomerSavedItemsList")) {
          writes.push(query);
          return json({
            metafieldsSet: { metafields: [], userErrors: [] },
          });
        }
        if (query.includes("CustomerSavedItemsList")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/1",
              metafield: {
                value: itemValue,
                compareDigest: "digest-list_uk",
              },
            },
          });
        }
        if (query.includes("CreatePrivacyEntry")) {
          const fields = (
            graphqlOptions?.variables?.metaobject as {
              fields?: Array<{ key: string; value: string }>;
            }
          )?.fields;
          outcomes.push(
            fields?.find((field) => field.key === "status")?.value ?? "",
          );
          return json({
            metaobjectCreate: {
              metaobject: { id: "outcome", handle: "outcome" },
              userErrors: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    currentAdmin = admin;
    vi.stubGlobal("fetch", async () => new Response(jsonl, { status: 200 }));
    const previewForm = new FormData();
    previewForm.set("intent", "dry-run");
    const preview = await handleAdminExpiryForm(
      { request: new Request("https://app.example/app/settings") } as never,
      previewForm,
    );
    expect(preview.ok).toBe(true);
    const form = new FormData();
    form.set("intent", "run");
    if (preview.ok && "preview" in preview && preview.preview) {
      form.set("previewId", String(preview.preview.previewId ?? ""));
    }
    const manual = await handleAdminExpiryForm(
      { request: new Request("https://app.example/app/settings") } as never,
      form,
    );
    expect(writes.length).toBeGreaterThan(0);
    expect(outcomes).toContain("failed");
    expect(manual.ok).toBe(false);
    if (!manual.ok) {
      expect(manual.error).not.toContain("did not start");
    }
    vi.unstubAllGlobals();
  });

  it("keeps an incomplete bulk result when the change log blocks while recording it", async () => {
    const outcomes: string[] = [];
    let changeLogLookups = 0;
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
      const brief17 = hardeningQueryResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
        if (query.includes("StartSavedItemsExpiryRead")) {
          return json({
            bulkOperationRunQuery: {
              bulkOperation: {
                id: "gid://shopify/BulkOperation/1",
                status: "CREATED",
              },
              userErrors: [],
            },
          });
        }
        if (query.includes("SavedItemsExpiryBulk")) {
          return json({
            bulkOperation: {
              id: "gid://shopify/BulkOperation/1",
              status: "FAILED",
              errorCode: "INTERNAL_SERVER_ERROR",
              url: null,
            },
          });
        }
        if (query.includes("ShopSavedItemsSettings")) {
          return json({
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
          });
        }
        if (query.includes("PrivacyDefinition")) {
          return json({ metaobjectDefinitionByType: { id: "def" } });
        }
        if (query.includes("EnsureSettingsChangeDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["occurred_at", "actor"]),
            },
          });
        }
        if (query.includes("SettingsChangeLogDefinition")) {
          changeLogLookups += 1;
          return json({
            metaobjectDefinitionByType:
              changeLogLookups === 1 ? { id: "def" } : null,
          });
        }
        if (query.includes("CreatePrivacyEntry")) {
          const fields = (
            graphqlOptions?.variables?.metaobject as {
              fields?: Array<{ key: string; value: string }>;
            }
          )?.fields;
          outcomes.push(
            fields?.find((field) => field.key === "status")?.value ?? "",
          );
          return json({
            metaobjectCreate: {
              metaobject: { id: "outcome", handle: "outcome" },
              userErrors: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await expect(
      runExpiry({
        shop: "sfjr-wishlist-dev-2.myshopify.com",
        admin,
        actor: "staff-1",
      }),
    ).resolves.toEqual({ incomplete: true });
    expect(outcomes).toContain("incomplete");
  });
});

describe("shopper saves and the unqueued-event count", () => {
  function saveAdmin(options?: { summaryOnly?: boolean }): {
    admin: AdminGraphqlClient;
    listWrites: unknown[];
    counterWrites: string[];
    ensureCalls: { count: number };
  } {
    const listWrites: unknown[] = [];
    const counterWrites: string[] = [];
    const ensureCalls = { count: 0 };
    let listValue: string | null = null;
    let counter = "0";
    const admin: AdminGraphqlClient = {
      async graphql(query, graphqlOptions) {
      const brief17 = hardeningQueryResponse(query, graphqlOptions?.variables);
      if (brief17) return brief17;
        if (query.includes("ShopSavedItemsSettings")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({
                  savedItemsLimit: 250,
                  systemMax: 500,
                  unavailableItems: "show",
                  klaviyoEnabled: true,
                }),
                compareDigest: "s",
              },
            },
          });
        }
        if (query.includes("CustomerSavedItemsDefinition")) {
          return json({
            metafieldDefinitions: { nodes: [{ id: "list-def" }] },
          });
        }
        if (query.includes("SetCustomerSavedItemsList")) {
          const metafields = (graphqlOptions?.variables?.metafields ??
            []) as Array<{ value: string }>;
          listValue = metafields[0]?.value ?? null;
          listWrites.push(metafields[0]);
          return json({
            metafieldsSet: { metafields: [], userErrors: [] },
          });
        }
        if (query.includes("CustomerSavedItemsList")) {
          return json({
            customer: {
              id: "gid://shopify/Customer/42",
              metafield: listValue
                ? { value: listValue, compareDigest: "d1" }
                : null,
            },
          });
        }
        if (query.includes("EnsureKlaviyoOutboxDefinition")) {
          return json({
            metaobjectDefinitionCreate: {
              userErrors: blockedErrors(["event_id", "payload"]),
            },
          });
        }
        if (query.includes("KlaviyoOutboxDefinition")) {
          ensureCalls.count += 1;
          if (options?.summaryOnly && ensureCalls.count === 1) {
            return json({ metaobjectDefinitionByType: { id: "def" } });
          }
          return json({ metaobjectDefinitionByType: null });
        }
        if (query.includes("CreateKlaviyoOutboxEntry")) {
          const handle = String(
            (graphqlOptions?.variables?.metaobject as { handle?: string })
              ?.handle ?? "e",
          );
          return json({
            metaobjectCreate: {
              metaobject: { id: "e", handle },
              userErrors: [],
            },
          });
        }
        if (query.includes("KlaviyoOutboxShop")) {
          return json({ shop: { id: "gid://shopify/Shop/1" } });
        }
        if (query.includes("SetKlaviyoOutboxState")) {
          return json({
            metafieldsSet: {
              metafields: [{ key: "k", compareDigest: "q2" }],
              userErrors: [],
            },
          });
        }
        if (query.includes("KlaviyoOutboxState")) {
          return json({
            shop: {
              metafield: { value: '{"seq":0,"open":[]}', compareDigest: "q" },
            },
          });
        }
        if (query.includes("ReadKlaviyoOutboxEntry")) {
          return json({
            metaobjectByHandle: { id: "e", handle: "e" },
          });
        }
        if (query.includes("SavedItemsProductTitle")) {
          return json({ product: { id: "p", title: "Hat" } });
        }
        if (query.includes("SavedItemsMarketLanguages")) {
          return json({
            markets: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          });
        }
        if (query.includes("SetUnqueuedKlaviyoCount")) {
          const metafields = (graphqlOptions?.variables?.metafields ??
            []) as Array<{ value: string }>;
          counter = metafields[0]?.value ?? counter;
          counterWrites.push(counter);
          return json({ metafieldsSet: { userErrors: [] } });
        }
        if (query.includes("UnqueuedKlaviyoCount")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: { value: counter, compareDigest: "c" },
            },
          });
        }
        if (query.includes("UnmatchedMarketCount")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: { value: "0", compareDigest: "u" },
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    return { admin, listWrites, counterWrites, ensureCalls };
  }

  it("keeps the save, increments the counter once, and exposes it on health", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const { admin, listWrites, counterWrites } = saveAdmin();
    currentAdmin = admin;
    const query = signAppProxyQuery(
      {
        shop: "shop-name.myshopify.com",
        logged_in_customer_id: "42",
        path_prefix: "/apps/saved-items",
        timestamp: String(NOW),
      },
      SECRET,
    );
    const response = await handleSaveRequest(
      new Request(`https://app.example/apps/saved-items/save?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: MARKET,
          productId: "111",
          variantId: "222",
        }),
      }),
      SECRET,
      async () => admin,
      NOW,
    );
    expect(response.status).toBe(200);
    expect(listWrites).toHaveLength(1);
    expect(counterWrites).toEqual(["1"]);
    const summary = await computeHealthSummary(
      healthAdmin({ blockedOutbox: true, unqueued: "1" }),
    );
    expect(summary.unqueuedKlaviyoEvents).toBe(1);
  });

  it("logs the blocked Shopify message once on the enqueue path", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const spy = errorLogs();
    const { admin } = saveAdmin();
    await enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        languageSource: "shopper",
      },
      {
        p: "111",
        v: "222",
        t: "2026-12-24T10:00:00.000Z",
        i: null,
        s: "storefront",
        w: "pdp",
        pr: null,
      },
    );
    expect(blockedLogCalls(spy)).toHaveLength(1);
    const enqueueLines = spy.mock.calls.filter(
      (call) => call[0] === "klaviyo_enqueue_failed",
    );
    expect(enqueueLines.length).toBeGreaterThan(0);
    for (const line of enqueueLines) {
      expect(JSON.stringify(line)).not.toContain(BLOCKED_MESSAGE);
      expect(JSON.stringify(line)).toContain("definition_blocked");
      expect(JSON.stringify(line)).toContain("envelope");
    }
  });

  it("does not count a profile-summary enqueue failure under blocked", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const { admin, counterWrites } = saveAdmin({ summaryOnly: true });
    await enqueueSavedItem(
      {
        admin,
        customerId: "42",
        marketKey: MARKET,
        languageSource: "shopper",
      },
      {
        p: "111",
        v: "222",
        t: "2026-12-24T10:00:00.000Z",
        i: null,
        s: "storefront",
        w: "pdp",
        pr: null,
      },
    );
    expect(counterWrites).toEqual([]);
  });
});

describe("storefront paths under blocked definitions", () => {
  it("refuses a save when the settings limit is unreadable", async () => {
    const query = signAppProxyQuery(
      {
        shop: "shop-name.myshopify.com",
        logged_in_customer_id: "42",
        path_prefix: "/apps/saved-items",
        timestamp: String(NOW),
      },
      SECRET,
    );
    const response = await handleSaveRequest(
      new Request(`https://app.example/apps/saved-items/save?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: MARKET,
          productId: "111",
          variantId: "222",
        }),
      }),
      SECRET,
      async () => ({
        graphql: async (graphqlQuery: string) => {
          if (graphqlQuery.includes("ShopSettingsDefinition")) {
            return json({ metafieldDefinitions: { nodes: [] } });
          }
          if (graphqlQuery.includes("CreateShopSettingsDefinition")) {
            return json({
              metafieldDefinitionCreate: {
                userErrors: blockedErrors(["settings"]),
              },
            });
          }
          throw new Error("settings unreadable");
        },
      }),
      NOW,
    );
    expect(response.status).toBe(503);
  });

  it("takes the unmatched-market path when the market key is missing", async () => {
    const keyWrites: unknown[] = [];
    await expect(
      syncMarketKeys({
        async graphql(query) {
      const brief17 = hardeningQueryResponse(query, undefined);
      if (brief17) return brief17;
          if (query.includes("CreateMarketKeyDefinition")) {
            return json({
              metafieldDefinitionCreate: {
                userErrors: blockedErrors(["saved_items_key"]),
              },
            });
          }
          if (query.includes("MarketKeyDefinition")) {
            return json({ metafieldDefinitions: { nodes: [] } });
          }
          if (query.includes("metafieldsSet") || query.includes("SetMarket")) {
            keyWrites.push(query);
          }
          throw new Error(`Unexpected query: ${query}`);
        },
      }),
    ).rejects.toBeInstanceOf(DefinitionBlockedError);
    expect(keyWrites).toHaveLength(0);

    const writes: unknown[] = [];
    const query = signAppProxyQuery(
      {
        shop: "shop-name.myshopify.com",
        logged_in_customer_id: "42",
        path_prefix: "/apps/saved-items",
        timestamp: String(NOW),
      },
      SECRET,
    );
    const response = await handleSaveRequest(
      new Request(`https://app.example/apps/saved-items/save?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: "",
          productId: "111",
          variantId: "222",
        }),
      }),
      SECRET,
      async () => ({
        graphql: async (graphqlQuery: string) => {
          if (graphqlQuery.includes("SetUnmatchedMarketCount")) {
            writes.push(graphqlQuery);
            return json({ metafieldsSet: { userErrors: [] } });
          }
          if (graphqlQuery.includes("UnmatchedMarketCount")) {
            return json({
              shop: {
                id: "gid://shopify/Shop/1",
                metafield: { value: "0", compareDigest: "u" },
              },
            });
          }
          throw new Error(`Unexpected query: ${graphqlQuery}`);
        },
      }),
      NOW,
    );
    expect(response.status).toBe(400);
    expect(writes.length).toBeGreaterThan(0);
  });

  it("refuses a save rather than writing the list blind", async () => {
    const writes: unknown[] = [];
    const admin: AdminGraphqlClient = {
      async graphql(query) {
      const brief17 = hardeningQueryResponse(query, undefined);
      if (brief17) return brief17;
        if (query.includes("ShopSavedItemsSettings")) {
          return json({
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({
                  savedItemsLimit: 250,
                  systemMax: 500,
                  unavailableItems: "show",
                }),
                compareDigest: "s",
              },
            },
          });
        }
        if (query.includes("CreateCustomerSavedItemsDefinition")) {
          return json({
            metafieldDefinitionCreate: {
              userErrors: blockedErrors([`list_${MARKET}`]),
            },
          });
        }
        if (query.includes("CustomerSavedItemsDefinition")) {
          return json({ metafieldDefinitions: { nodes: [] } });
        }
        if (query.includes("SetCustomerSavedItemsList")) {
          writes.push(query);
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };
    await expect(
      addItem(admin, "42", MARKET, {
        p: "111",
        v: "222",
        t: "2026-12-24T10:00:00.000Z",
        i: null,
        s: "storefront",
        w: "pdp",
        pr: null,
      }),
    ).rejects.toBeInstanceOf(DefinitionBlockedError);
    expect(writes).toHaveLength(0);
  });
});

describe("Download CSV and decisions", () => {
  it("fetches the CSV with an App Bridge token and saves the file", async () => {
    const { downloadAuthenticatedCsv, SAVED_ITEMS_COUNTS_FILENAME } =
      await import("../app/lib/download-csv");
    const savedProducts = readFileSync(
      join(root, "app/routes/app.saved-products.tsx"),
      "utf8",
    );
    expect(savedProducts).not.toContain('target="_blank"');
    expect(savedProducts).toContain("shopify.idToken()");
    expect(savedProducts).toContain("downloadAuthenticatedCsv");
    expect(savedProducts).toContain("SAVED_PRODUCTS_CSV_PATH");
    expect(savedProducts).toContain("market=${encodeURIComponent(marketKey)}");
    expect(savedProducts).toContain('tone="critical"');

    const token = "session-token-not-in-the-url";
    const href = "/app/saved-products/csv?market=uk";
    const fetches: Array<{ url: string; init?: RequestInit }> = [];
    const clicks: string[] = [];
    const removed: string[] = [];
    const revoked: string[] = [];
    const anchor = {
      href: "",
      download: "",
      click() {
        clicks.push(this.download);
      },
      remove() {
        removed.push(this.download);
      },
    };
    const documentImpl = {
      body: { append() {} },
      createElement() {
        return anchor;
      },
    } as unknown as Document;
    vi.stubGlobal("URL", {
      createObjectURL: () => "blob:saved-items",
      revokeObjectURL: (url: string) => {
        revoked.push(url);
      },
    });
    try {
      await downloadAuthenticatedCsv({
        href,
        token,
        documentImpl,
        fetchImpl: async (url, init) => {
          fetches.push({ url: String(url), init });
          return new Response("product,count\nHat,1\n", { status: 200 });
        },
      });
      expect(fetches).toHaveLength(1);
      expect(fetches[0]?.url).toBe(href);
      expect(fetches[0]?.url).not.toContain(token);
      expect(new Headers(fetches[0]?.init?.headers).get("Authorization")).toBe(
        `Bearer ${token}`,
      );
      expect(clicks).toEqual([SAVED_ITEMS_COUNTS_FILENAME]);
      expect(removed).toEqual([SAVED_ITEMS_COUNTS_FILENAME]);
      expect(revoked).toEqual(["blob:saved-items"]);

      await expect(
        downloadAuthenticatedCsv({
          href,
          token,
          fetchImpl: async () => new Response("no", { status: 404 }),
        }),
      ).rejects.toThrow("The CSV download failed.");
    } finally {
      vi.unstubAllGlobals();
    }
    const overview = readFileSync(
      join(root, "app/components/admin/HealthSummary.tsx"),
      "utf8",
    );
    expect(overview).toContain("unqueuedKlaviyoEvents");
    expect(overview).toContain("Events that could not be queued");
  });

  it("records D-109 in the decisions log", () => {
    const decisions = readFileSync(join(root, "docs/decisions.md"), "utf8");
    expect(decisions).toContain("## D-109");
    expect(decisions).toContain("sfjr-wishlist-dev-2");
    expect(decisions).toContain("definition_blocked_");
    expect(decisions).toContain("unqueued_klaviyo_count");
    expect(decisions).toContain("Never deploy while a dev session is running");
  });
});
