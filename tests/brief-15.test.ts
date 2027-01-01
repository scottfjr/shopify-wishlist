import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  cancelScheduledKlaviyoDrainForTests,
  drainKlaviyoOutbox,
} from "../app/lib/klaviyo-drain.server";
import { setKlaviyoTransportForTests } from "../app/lib/klaviyo-client.server";
import * as log from "../app/lib/log.server";
import { existingDefinitionResponse } from "./definition-mocks";

const MARKET = "acb9f40e6001";

afterEach(() => {
  cancelScheduledKlaviyoDrainForTests();
  delete process.env.KLAVIYO_API_KEY;
  setKlaviyoTransportForTests(null);
  vi.restoreAllMocks();
});

function pendingRow(handle: string, customerId: string) {
  return {
    id: `gid://shopify/Metaobject/${handle}`,
    handle,
    fields: [
      { key: "event_id", value: handle },
      { key: "message_type", value: "event" },
      { key: "event_type", value: "Saved Item" },
      {
        key: "payload",
        value: JSON.stringify({ historical: false, language: "en" }),
      },
      { key: "customer_id", value: customerId },
      { key: "market_key", value: MARKET },
      { key: "occurred_at", value: "2026-12-24T10:00:00.000Z" },
      { key: "enqueued_at", value: "2026-12-24T10:00:00.000Z" },
      { key: "queue_seq", value: "1" },
      { key: "language_source", value: "shopper" },
    ],
  };
}

const pendingState = {
  status: "pending",
  attempts: 0,
  lastError: null,
  sentAt: null,
  nextAttemptAt: null,
  claimedBy: null,
  claimedAt: null,
};

function drainAdmin(options?: {
  rows?: Array<{
    id: string;
    handle: string;
    fields: Array<{ key: string; value: string }>;
  }>;
  states?: Record<string, Record<string, unknown>>;
  failClaimScan?: boolean;
}): {
  admin: AdminGraphqlClient;
  deletedClaimKeys: string[];
} {
  const rows = options?.rows ?? [];
  const states = options?.states ?? {};
  const deletedClaimKeys: string[] = [];
  let claimScanFailed = false;
  const admin: AdminGraphqlClient = {
    async graphql(query, request) {
      const existing = existingDefinitionResponse(query, request?.variables);
      if (existing) return existing;
      if (query.includes("KlaviyoOutboxDefinition")) {
        return Response.json({
          data: { metaobjectDefinitionByType: { id: "def" } },
        });
      }
      if (query.includes("OutboxClaimMetafields")) {
        // drainKlaviyoOutbox repeats drainPass while a pass makes progress.
        // Fail the first scan only, so the pin is one logged failure and a
        // drain that still delivers.
        if (options?.failClaimScan && !claimScanFailed) {
          claimScanFailed = true;
          throw new Error("claim metafields unreadable");
        }
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: Object.entries(states).map(([handle, state]) => ({
                  key: `klaviyo_outbox_${handle}`,
                  value: JSON.stringify(state),
                })),
              },
            },
          },
        });
      }
      if (query.includes("ListKlaviyoOutbox")) {
        return Response.json({
          data: {
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: rows,
            },
          },
        });
      }
      if (query.includes("ReadKlaviyoOutboxEntry")) {
        const handle = String(
          (request?.variables?.handle as { handle?: string } | undefined)
            ?.handle ?? "",
        );
        const row = rows.find((entry) => entry.handle === handle);
        return Response.json({
          data: {
            metaobjectByHandle: row ? { id: row.id, handle: row.handle } : null,
          },
        });
      }
      if (
        query.includes("KlaviyoOutboxShop") ||
        query.includes("KlaviyoFaultShop")
      ) {
        return Response.json({ data: { shop: { id: "gid://shopify/Shop/1" } } });
      }
      if (query.includes("KlaviyoQueueBackoff")) {
        return Response.json({ data: { shop: { metafield: null } } });
      }
      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({ savedItemsLimit: 250 }),
                compareDigest: "s1",
              },
            },
          },
        });
      }
      if (query.includes("SetKlaviyoOutboxState")) {
        const metafields = (request?.variables?.metafields ?? []) as Array<{
          key: string;
          value: string;
        }>;
        const key = metafields[0]!.key;
        if (!key.startsWith("klaviyo_qseq_") && !key.startsWith("klaviyo_del_")) {
          states[key.replace("klaviyo_outbox_", "")] = JSON.parse(
            metafields[0]!.value,
          ) as Record<string, unknown>;
        }
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
        });
      }
      if (query.includes("DeleteKlaviyoOutboxState")) {
        const metafields = (request?.variables?.metafields ?? []) as Array<{
          key: string;
        }>;
        const key = metafields[0]?.key ?? "";
        deletedClaimKeys.push(key);
        if (key.startsWith("klaviyo_outbox_")) {
          delete states[key.replace("klaviyo_outbox_", "")];
        }
        return Response.json({
          data: { metafieldsDelete: { userErrors: [] } },
        });
      }
      if (query.includes("KlaviyoOutboxState")) {
        const key = String(request?.variables?.key ?? "");
        if (key.startsWith("klaviyo_qseq_") || key.startsWith("klaviyo_del_")) {
          return Response.json({ data: { shop: { metafield: null } } });
        }
        const handle = key.replace("klaviyo_outbox_", "");
        const state = states[handle];
        return Response.json({
          data: {
            shop: {
              metafield: state
                ? { value: JSON.stringify(state), compareDigest: "d1" }
                : null,
            },
          },
        });
      }
      if (query.includes("SavedItemsCustomerContact")) {
        const id = String(request?.variables?.id ?? "");
        const decimal = id.replace("gid://shopify/Customer/", "");
        return Response.json({
          data: {
            customer: {
              id,
              locale: "en",
              defaultEmailAddress: { emailAddress: `${decimal}@example.com` },
            },
          },
        });
      }
      if (query.includes("CustomerSavedItemsList")) {
        return Response.json({
          data: {
            customer: {
              id: String(request?.variables?.id ?? "gid://shopify/Customer/42"),
              metafield: { value: "[]", compareDigest: "l1" },
            },
          },
        });
      }
      if (query.includes("SavedItemsMarketLanguages")) {
        return Response.json({
          data: {
            markets: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  metafield: { value: MARKET },
                  webPresences: {
                    nodes: [
                      { defaultLocale: { locale: "en" }, alternateLocales: [] },
                    ],
                  },
                },
              ],
            },
          },
        });
      }
      if (query.includes("ClearKlaviyoConfigurationFault")) {
        return Response.json({
          data: { metafieldsDelete: { userErrors: [] } },
        });
      }
      if (query.includes("DeleteKlaviyoOutboxEntry")) {
        const id = String(request?.variables?.id ?? "");
        const index = rows.findIndex((row) => row.id === id);
        if (index >= 0) rows.splice(index, 1);
        return Response.json({
          data: { metaobjectDelete: { deletedId: id, userErrors: [] } },
        });
      }
      if (query.includes("ListPrivacyEntries")) {
        return Response.json({
          data: {
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          },
        });
      }
      return Response.json({ data: {} });
    },
  };
  return { admin, deletedClaimKeys };
}

function orphanScanLogs(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.filter(
    (call) => call[0] === "klaviyo_orphan_claim_scan_failed",
  );
}

describe("brief 15 orphan claim scan", () => {
  it("logs no orphan-scan failure on a normal drain against the brief 15 drain fixture", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const spy = vi.spyOn(log, "logError");
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (url.includes("/api/events")) {
        const body = JSON.parse(init.body) as {
          data: { attributes: { unique_id: string } };
        };
        sent.push(body.data.attributes.unique_id);
      }
      return { status: 202, body: "", retryAfterMs: null };
    });
    const queries: string[] = [];
    const { admin } = drainAdmin({
      rows: [pendingRow("evt-live", "42")],
      states: { "evt-live": { ...pendingState } },
    });
    const graphql = admin.graphql.bind(admin);
    admin.graphql = async (query, request) => {
      queries.push(query);
      return graphql(query, request);
    };
    await drainKlaviyoOutbox(admin);
    expect(queries.some((query) => query.includes("OutboxClaimMetafields"))).toBe(
      true,
    );
    expect(orphanScanLogs(spy)).toEqual([]);
    expect(sent).toEqual(["evt-live"]);
  });

  it("removes an orphaned claim state and still delivers the live entry", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (url.includes("/api/events")) {
        const body = JSON.parse(init.body) as {
          data: { attributes: { unique_id: string } };
        };
        sent.push(body.data.attributes.unique_id);
      }
      return { status: 202, body: "", retryAfterMs: null };
    });
    const states = {
      "evt-live": { ...pendingState },
      "evt-orphan": {
        ...pendingState,
        claimedBy: "drain",
        claimedAt: "2026-12-24T10:00:00.000Z",
      },
    };
    const { admin, deletedClaimKeys } = drainAdmin({
      rows: [pendingRow("evt-live", "42")],
      states,
    });
    await drainKlaviyoOutbox(admin);
    expect(deletedClaimKeys).toContain("klaviyo_outbox_evt-orphan");
    expect(states["evt-orphan"]).toBeUndefined();
    expect(sent).toEqual(["evt-live"]);
  });

  it("logs a thrown orphan scan once and still drains pending entries", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const spy = vi.spyOn(log, "logError");
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url, init) => {
      if (url.includes("/api/events")) {
        const body = JSON.parse(init.body) as {
          data: { attributes: { unique_id: string } };
        };
        sent.push(body.data.attributes.unique_id);
      }
      return { status: 202, body: "", retryAfterMs: null };
    });
    const { admin } = drainAdmin({
      rows: [pendingRow("evt-live", "42")],
      states: { "evt-live": { ...pendingState } },
      failClaimScan: true,
    });
    await drainKlaviyoOutbox(admin);
    expect(orphanScanLogs(spy)).toHaveLength(1);
    expect(orphanScanLogs(spy)[0]?.[1]).toMatchObject({
      error: "claim metafields unreadable",
    });
    expect(sent).toEqual(["evt-live"]);
    expect(consoleSpy).toHaveBeenCalled();
  });
});
