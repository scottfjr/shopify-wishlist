import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  cancelScheduledErasureDrainForTests,
  processErasureJobs,
} from "../app/lib/erasure.server";
import {
  erasureTombstoneHash,
  markErasureTombstoneCompleted,
  deleteAllErasureTombstones,
  pauseErasureTombstoneCandidateForTests,
  pauseErasureTombstoneHoldForTests,
  pauseErasureTombstoneSweepForTests,
  sweepExpiredErasureTombstones,
  writeErasureTombstone,
} from "../app/lib/erasure-tombstone.server";
import { computeHealthSummary } from "../app/lib/health.server";
import {
  cancelScheduledKlaviyoDrainForTests,
  drainKlaviyoOutbox,
  pauseKlaviyoTombstoneHitForTests,
} from "../app/lib/klaviyo-drain.server";
import { setKlaviyoTransportForTests } from "../app/lib/klaviyo-client.server";
import {
  enqueueOutboxEntry,
  canonicalCustomerId,
} from "../app/lib/klaviyo-outbox.server";
import { existingDefinitionResponse } from "./definition-mocks";

const MARKET = "acb9f40e6001";
const SHOP = "shop.myshopify.com";
const SECRET = "test-tombstone-secret";

type Row = {
  id: string;
  handle: string;
  type: string;
  fields: Array<{ key: string; value: string }>;
  createdAt: string;
};

function json(data: unknown): Response {
  return Response.json({ data });
}

function fieldMap(fields: Array<{ key: string; value: string }>) {
  return Object.fromEntries(fields.map((field) => [field.key, field.value]));
}

function hardeningAdmin(options?: {
  rows?: Row[];
  jobs?: Row[];
  failTombstoneWrite?: boolean;
  failTombstoneRead?: boolean;
  failHandleRead?: boolean;
  loseCreateReply?: boolean;
  hideOutbox?: boolean;
  failOutboxDelete?: boolean;
  failDeletingMark?: boolean;
  failDeletingMarkReadOnce?: boolean;
  failJobUpdates?: boolean;
  failTombstoneUpdate?: boolean;
  persistIdAfterFirstJobList?: boolean;
  createUserErrors?: boolean;
  handleReads?: Array<"hit" | "miss" | "fail">;
  customerDeleted?: boolean;
  tombstoneFields?: string[];
}): AdminGraphqlClient & {
  rows: Row[];
  jobs: Row[];
  metafields: Record<string, string>;
  tombstones: Row[];
  hideOutbox: boolean;
  failOutboxDelete: boolean;
  failDeletingMark: boolean;
  failDeletingMarkReadOnce: boolean;
  deletingMarkWrites: number;
  failTombstoneRead: boolean;
  shopDomainReads: number;
  failShopDomainAfter: number | null;
  tombstoneCreates: number;
  failTombstoneUpdate: boolean;
} {
  const rows = options?.rows ?? [];
  const jobs = options?.jobs ?? [];
  const tombstones: Row[] = [];
  const metafields: Record<string, string> = {
    settings: JSON.stringify({
      klaviyoEnabled: true,
      markets: { [MARKET]: { enabled: true } },
    }),
  };
  const digests: Record<string, string> = { settings: "s" };
  let nextId = 1;
  const handleReads = [...(options?.handleReads ?? [])];
  let jobLists = 0;
  const admin: AdminGraphqlClient & {
    rows: Row[];
    jobs: Row[];
    metafields: Record<string, string>;
    tombstones: Row[];
    hideOutbox: boolean;
    failOutboxDelete: boolean;
    failDeletingMark: boolean;
    failDeletingMarkReadOnce: boolean;
    deletingMarkWrites: number;
    failTombstoneRead: boolean;
    shopDomainReads: number;
    failShopDomainAfter: number | null;
    tombstoneCreates: number;
    failTombstoneUpdate: boolean;
  } = {
    rows,
    jobs,
    metafields,
    tombstones,
    hideOutbox: Boolean(options?.hideOutbox),
    failOutboxDelete: Boolean(options?.failOutboxDelete),
    failDeletingMark: Boolean(options?.failDeletingMark),
    failDeletingMarkReadOnce: Boolean(options?.failDeletingMarkReadOnce),
    deletingMarkWrites: 0,
    failTombstoneRead: Boolean(options?.failTombstoneRead),
    shopDomainReads: 0,
    failShopDomainAfter: null,
    tombstoneCreates: 0,
    failTombstoneUpdate: Boolean(options?.failTombstoneUpdate),
    async graphql(query, request) {
      const existing = existingDefinitionResponse(query, request?.variables);
      if (
        existing &&
        !query.includes("CreateErasureTombstone") &&
        !query.includes("ReadErasureTombstone") &&
        !query.includes("ListErasureTombstones") &&
        !query.includes("EnsureErasureTombstoneDefinition") &&
        !query.includes("ErasureTombstoneDefinition") &&
        !query.includes("UnresolvedCreateTimes") &&
        !query.includes("SetUnresolvedCreateTimes") &&
        !query.includes("UpdateErasureTombstone") &&
        !query.includes("DeleteErasureTombstone")
      ) {
        return existing;
      }
      if (query.includes("ErasureTombstoneDefinition")) {
        return json({
          metaobjectDefinitionByType: {
            id: "def",
            fieldDefinitions: (
              options?.tombstoneFields ?? ["customer_hash", "completed_at"]
            ).map((key) => ({ key })),
          },
        });
      }
      if (query.includes("PrivacyDefinition") || query.includes("KlaviyoOutboxDefinition")) {
        return json({ metaobjectDefinitionByType: { id: "def" } });
      }
      if (query.includes("EnsureErasureTombstoneDefinition")) {
        return json({
          metaobjectDefinitionCreate: {
            metaobjectDefinition: { id: "def" },
            userErrors: [],
          },
        });
      }
      if (query.includes("ErasureTombstoneShop") || query.includes("KlaviyoOutboxShop") || query.includes("KlaviyoFaultShop")) {
        if (query.includes("ErasureTombstoneShop")) {
          admin.shopDomainReads += 1;
          if (
            admin.failShopDomainAfter != null &&
            admin.shopDomainReads > admin.failShopDomainAfter
          ) {
            throw new Error("shop domain unreadable");
          }
        }
        return json({
          shop: { id: "gid://shopify/Shop/1", myshopifyDomain: SHOP },
        });
      }
      if (query.includes("CreateErasureTombstone")) {
        if (options?.failTombstoneWrite) {
          throw new Error("tombstone write failed");
        }
        const metaobject = request?.variables?.metaobject as {
          handle: string;
          fields: Array<{ key: string; value: string }>;
        };
        admin.tombstoneCreates += 1;
        const row: Row = {
          id: `gid://shopify/Metaobject/t${nextId++}`,
          handle: metaobject.handle,
          type: "$app:erasure_tombstone",
          fields: metaobject.fields,
          createdAt: new Date().toISOString(),
        };
        tombstones.push(row);
        return json({
          metaobjectCreate: {
            metaobject: { id: row.id, handle: row.handle },
            userErrors: [],
          },
        });
      }
      if (query.includes("ReadErasureTombstone")) {
        if (admin.failTombstoneRead) throw new Error("tombstone unreadable");
        const handle = String(
          (request?.variables?.handle as { handle?: string } | undefined)?.handle ?? "",
        );
        const row = tombstones.find((entry) => entry.handle === handle);
        return json({
          metaobjectByHandle: row
            ? { id: row.id, handle: row.handle, fields: row.fields }
            : null,
        });
      }
      if (query.includes("ListErasureTombstones")) {
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: tombstones,
          },
        });
      }
      if (query.includes("ListPrivacyEntries")) {
        const type = String(request?.variables?.type ?? "");
        const nodes = type === "$app:erasure_job" ? jobs : [];
        const response = json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes,
          },
        });
        if (type === "$app:erasure_job") {
          jobLists += 1;
          if (options?.persistIdAfterFirstJobList && jobLists === 1) {
            for (const job of jobs) {
              const customer = job.fields.find((field) => field.key === "customer_id");
              if (customer) customer.value = "42";
            }
          }
        }
        return response;
      }
      if (query.includes("UpdatePrivacyEntry")) {
        if (options?.failJobUpdates) {
          return json({
            metaobjectUpdate: { userErrors: [{ message: "job update failed" }] },
          });
        }
        const id = String(request?.variables?.id ?? "");
        const fields = ((request?.variables?.metaobject as { fields?: Array<{ key: string; value: string }> })
          ?.fields ?? []) as Array<{ key: string; value: string }>;
        const job = jobs.find((entry) => entry.id === id);
        if (job) {
          for (const field of fields) {
            const current = job.fields.find((entry) => entry.key === field.key);
            if (current) current.value = field.value;
            else job.fields.push(field);
          }
        }
        return json({ metaobjectUpdate: { userErrors: [] } });
      }
      if (query.includes("ListKlaviyoOutbox")) {
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: admin.hideOutbox
              ? []
              : rows.filter((row) => row.type === "$app:klaviyo_outbox"),
          },
        });
      }
      if (query.includes("CreateKlaviyoOutboxEntry")) {
        const metaobject = request?.variables?.metaobject as {
          handle: string;
          fields: Array<{ key: string; value: string }>;
        };
        const row: Row = {
          id: `gid://shopify/Metaobject/${nextId++}`,
          handle: metaobject.handle,
          type: "$app:klaviyo_outbox",
          fields: metaobject.fields,
          createdAt: new Date().toISOString(),
        };
        rows.push(row);
        if (options?.loseCreateReply) throw new Error("create timed out");
        if (options?.createUserErrors) {
          return json({
            metaobjectCreate: {
              metaobject: null,
              userErrors: [{ message: "create refused" }],
            },
          });
        }
        return json({
          metaobjectCreate: {
            metaobject: { id: row.id, handle: row.handle },
            userErrors: [],
          },
        });
      }
      if (query.includes("ReadKlaviyoOutboxEntry")) {
        const planned = handleReads.shift();
        if (planned === "fail" || options?.failHandleRead) {
          throw new Error("handle unreadable");
        }
        const handle = String(
          (request?.variables?.handle as { handle?: string } | undefined)?.handle ?? "",
        );
        const row = planned === "miss" ? undefined : rows.find((entry) => entry.handle === handle);
        return json({
          metaobjectByHandle: row ? { id: row.id, handle: row.handle } : null,
        });
      }
      if (query.includes("DeleteKlaviyoOutboxState")) {
        return json({ metafieldsDelete: { userErrors: [] } });
      }
      if (query.includes("UpdateErasureTombstone")) {
        if (options?.failTombstoneUpdate || admin.failTombstoneUpdate) {
          throw new Error("tombstone completion refresh failed");
        }
        const id = String(request?.variables?.id ?? "");
        const fields = ((request?.variables?.metaobject as { fields?: Array<{ key: string; value: string }> })
          ?.fields ?? []) as Array<{ key: string; value: string }>;
        const row = tombstones.find((entry) => entry.id === id);
        if (row) {
          for (const field of fields) {
            const current = row.fields.find((entry) => entry.key === field.key);
            if (current) current.value = field.value;
            else row.fields.push(field);
          }
        }
        return json({ metaobjectUpdate: { metaobject: { id }, userErrors: [] } });
      }
      if (query.includes("DeleteErasureTombstone")) {
        const id = String(request?.variables?.id ?? "");
        const index = tombstones.findIndex((row) => row.id === id);
        if (index >= 0) tombstones.splice(index, 1);
        return json({ metaobjectDelete: { deletedId: id, userErrors: [] } });
      }
      if (query.includes("DeleteKlaviyoOutboxEntry")) {
        if (admin.failOutboxDelete) {
          throw new Error("outbox delete failed");
        }
        const id = String(request?.variables?.id ?? "");
        const index = rows.findIndex((row) => row.id === id);
        if (index >= 0) rows.splice(index, 1);
        return json({ metaobjectDelete: { deletedId: id, userErrors: [] } });
      }
      if (query.includes("SetKlaviyoOutboxState") || query.includes("SetUnresolvedCreateTimes")) {
        const fields = (request?.variables?.metafields ?? []) as Array<{
          key: string;
          value: string;
        }>;
        if (fields.some((field) => field.key.startsWith("klaviyo_del_"))) {
          admin.deletingMarkWrites += 1;
        }
        if (
          admin.failDeletingMark &&
          fields.some((field) => field.key.startsWith("klaviyo_del_"))
        ) {
          return json({
            metafieldsSet: {
              metafields: [],
              userErrors: [{ message: "deleting mark failed" }],
            },
          });
        }
        for (const field of fields) {
          metafields[field.key] = field.value;
          digests[field.key] = "d2";
        }
        return json({ metafieldsSet: { metafields: [], userErrors: [] } });
      }
      if (
        query.includes("KlaviyoOutboxState") ||
        query.includes("KlaviyoQueueBackoff") ||
        query.includes("ShopSavedItemsSettings") ||
        query.includes("KlaviyoConfigurationFault") ||
        query.includes("UnresolvedCreateTimes") ||
        query.includes("UnmatchedMarketCount") ||
        query.includes("UnqueuedKlaviyoCount")
      ) {
        const key = query.includes("ShopSavedItemsSettings")
          ? "settings"
          : query.includes("UnresolvedCreateTimes")
            ? "unresolved_create_times"
            : query.includes("UnmatchedMarketCount")
              ? "unmatched_market_count"
              : query.includes("UnqueuedKlaviyoCount")
                ? "unqueued_klaviyo_count"
                : query.includes("KlaviyoQueueBackoff")
                  ? "klaviyo_queue_backoff_until"
                  : String(request?.variables?.key ?? "");
        if (
          admin.failDeletingMarkReadOnce &&
          key.startsWith("klaviyo_del_")
        ) {
          admin.failDeletingMarkReadOnce = false;
          throw new Error("deleting mark unreadable");
        }
        const value = metafields[key] ?? null;
        return json({
          shop: {
            id: "gid://shopify/Shop/1",
            metafield: value
              ? { value, compareDigest: digests[key] ?? "d" }
              : null,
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
      if (query.includes("SavedItemsCustomerContact")) {
        if (options?.customerDeleted) {
          return json({ customer: null });
        }
        return json({
          customer: {
            id: "gid://shopify/Customer/42",
            locale: "en",
            defaultEmailAddress: { emailAddress: "pat@example.com" },
          },
        });
      }
      if (query.includes("CustomersByExactEmail")) {
        return json({
          customers: {
            nodes: [
              {
                id: "gid://shopify/Customer/42",
                defaultEmailAddress: { emailAddress: "pat@example.com" },
              },
            ],
          },
        });
      }
      if (query.includes("ErasureShopId")) {
        return json({ shop: { id: "gid://shopify/Shop/1" } });
      }
      if (query.includes("CustomerSavedItemsList")) {
        return json({
          customer: {
            id: "gid://shopify/Customer/42",
            metafield: { value: "[]", compareDigest: "l" },
          },
        });
      }
      if (query.includes("SavedItemsMarketLanguages")) {
        return json({
          markets: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                metafield: { value: MARKET },
                webPresences: {
                  nodes: [{ defaultLocale: { locale: "en" }, alternateLocales: [] }],
                },
              },
            ],
          },
        });
      }
      if (query.includes("ClearKlaviyoConfigurationFault")) {
        return json({ metafieldsDelete: { userErrors: [] } });
      }
      if (
        query.includes("ShopSettingsDefinition") ||
        query.includes("MarketKeyDefinition")
      ) {
        return json({ metafieldDefinitions: { nodes: [{ id: "def" }] } });
      }
      if (query.includes("ImportBatchDefinition")) {
        return json({
          metaobjectDefinitionByType: {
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
              nodes: [],
            },
          },
        });
      }
      if (query.includes("CustomerAppMetafields")) {
        return json({
          customer: {
            id: "gid://shopify/Customer/42",
            metafields: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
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
      if (query.includes("DeleteShopMetafield") || query.includes("DeleteCustomerAppMetafields")) {
        return json({ metafieldsDelete: { userErrors: [] } });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
  return admin;
}

function pendingRow(handle: string, messageType: "event" | "profile_summary"): Row {
  return {
    id: `gid://shopify/Metaobject/${handle}`,
    handle,
    type: "$app:klaviyo_outbox",
    createdAt: "2026-12-24T10:00:00.000Z",
    fields: [
      { key: "event_id", value: handle },
      { key: "message_type", value: messageType },
      { key: "event_type", value: messageType === "event" ? "Saved Item" : "profile_summary" },
      { key: "payload", value: JSON.stringify({ historical: false, language: "en" }) },
      { key: "customer_id", value: "42" },
      { key: "market_key", value: MARKET },
      { key: "occurred_at", value: "2026-12-24T10:00:00.000Z" },
      { key: "enqueued_at", value: "2026-12-24T10:00:00.000Z" },
      { key: "queue_seq", value: "1" },
      { key: "language_source", value: "shopper" },
    ],
  };
}

afterEach(() => {
  cancelScheduledKlaviyoDrainForTests();
  cancelScheduledErasureDrainForTests();
  setKlaviyoTransportForTests(null);
  delete process.env.KLAVIYO_API_KEY;
  process.env.SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET = SECRET;
  vi.useRealTimers();
  pauseErasureTombstoneSweepForTests(null);
  pauseErasureTombstoneCandidateForTests(null);
  pauseErasureTombstoneHoldForTests(null);
  pauseKlaviyoTombstoneHitForTests(null);
});

describe("Brief #17 hardening", () => {
  async function lateVisibilityLifecycle(messageType: "event" | "profile_summary") {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const handle = messageType === "event" ? "evt-late" : "sum-late";
    const job: Row = {
      id: "job-late",
      handle: "job-late",
      type: "$app:erasure_job",
      createdAt: new Date().toISOString(),
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: new Date().toISOString() },
        { key: "customer_id", value: "42" },
        { key: "email", value: "" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    const admin = hardeningAdmin({
      rows: [pendingRow(handle, messageType)],
      jobs: [job],
      hideOutbox: true,
    });
    await processErasureJobs(admin, SHOP);
    expect(fieldMap(job.fields).status).toBe("complete");
    expect(admin.tombstones).toHaveLength(1);
    admin.hideOutbox = false;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
  }

  it("never sends an event that becomes visible only after erasure completes", async () => {
    await lateVisibilityLifecycle("event");
  });

  it("never sends a profile summary that becomes visible only after erasure completes", async () => {
    await lateVisibilityLifecycle("profile_summary");
  });

  it("sends nothing when the tombstone check cannot be read", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-unread", "event")],
      failTombstoneRead: true,
    });
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
  });

  it("leaves a never-erased customer unaffected", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({ rows: [pendingRow("evt-ok", "event")] });
    await drainKlaviyoOutbox(admin);
    expect(sent.some((url) => url.includes("/api/events"))).toBe(true);
  });

  it("does not mark erasure complete or send when the tombstone write fails", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const job: Row = {
      id: "job-1",
      handle: "job-1",
      type: "$app:erasure_job",
      createdAt: new Date().toISOString(),
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: new Date().toISOString() },
        { key: "customer_id", value: "42" },
        { key: "email", value: "" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-pending", "event")],
      jobs: [job],
      failTombstoneWrite: true,
    });
    await processErasureJobs(admin, SHOP);
    expect(fieldMap(job.fields).status).toBe("pending");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
  });

  it("hashes the same customer from a numeric ID and a GID", () => {
    const numeric = erasureTombstoneHash(SECRET, SHOP, "42");
    const gid = erasureTombstoneHash(
      SECRET,
      SHOP,
      "gid://shopify/Customer/42",
    );
    expect(numeric).toBe(gid);
    expect(canonicalCustomerId("gid://shopify/Customer/42")).toBe("42");
    expect(numeric).toMatch(/^[0-9a-f]{64}$/);
  });

  it("shows at least three unresolved creates from the last 24 hours with the last-occurred time", async () => {
    const admin = hardeningAdmin({
      loseCreateReply: true,
      failHandleRead: true,
    });
    for (let i = 0; i < 3; i += 1) {
      await enqueueOutboxEntry(admin, {
        messageType: i === 2 ? "profile_summary" : "event",
        eventType: i === 2 ? "profile_summary" : "Saved Item",
        payload: { n: i },
        customerId: "42",
        marketKey: MARKET,
        occurredAt: new Date().toISOString(),
        languageSource: "shopper",
        eventId: `unresolved-${i}`,
      });
    }
    await vi.waitFor(async () => {
      const summary = await computeHealthSummary(admin);
      expect(summary.unresolvedCreates.count).toBeGreaterThanOrEqual(3);
    });
    const summary = await computeHealthSummary(admin);
    expect(summary.unresolvedCreates.minimum).toBe(true);
    expect(summary.unresolvedCreates.count).toBeGreaterThanOrEqual(3);
    expect(summary.unresolvedCreates.lastOccurredAt).toBeTruthy();
  });

  it("persists an email-only erasure customer before a failed tombstone write and blocks the drain", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const job: Row = {
      id: "job-email",
      handle: "job-email",
      type: "$app:erasure_job",
      createdAt: new Date().toISOString(),
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: new Date().toISOString() },
        { key: "customer_id", value: "" },
        { key: "email", value: "pat@example.com" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-email", "event")],
      jobs: [job],
      failTombstoneWrite: true,
    });
    await processErasureJobs(admin, SHOP);
    expect(fieldMap(job.fields).status).toBe("pending");
    expect(fieldMap(job.fields).customer_id).toBe("42");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
  });

  it("keeps a tombstone for 30 days after a completion 29 days after creation", async () => {
    const admin = hardeningAdmin();
    await writeErasureTombstone(admin, "42");
    const created = Date.parse(admin.tombstones[0]!.createdAt);
    const completedAt = new Date(created + 29 * 24 * 60 * 60 * 1000).toISOString();
    await markErasureTombstoneCompleted(admin, "42", completedAt);
    await sweepExpiredErasureTombstones(
      admin,
      Date.parse(completedAt) + 29 * 24 * 60 * 60 * 1000,
    );
    expect(admin.tombstones).toHaveLength(1);
    await sweepExpiredErasureTombstones(
      admin,
      Date.parse(completedAt) + 30 * 24 * 60 * 60 * 1000 + 1,
    );
    expect(admin.tombstones).toHaveLength(0);
  });

  it("never sweeps a tombstone before completion plus 30 days", async () => {
    const admin = hardeningAdmin();
    await writeErasureTombstone(admin, "42");
    await sweepExpiredErasureTombstones(
      admin,
      Date.now() + 40 * 24 * 60 * 60 * 1000,
    );
    expect(admin.tombstones).toHaveLength(1);
  });

  it("deletes a late entry for a deleted customer when a tombstone exists", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-gone", "event")],
      customerDeleted: true,
    });
    await writeErasureTombstone(admin, "42");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
    expect(Object.values(admin.metafields).join(" ")).not.toContain("evt-gone");
  });

  it("retries a tombstone-hit deletion that failed after the deleting mark", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-retry", "event")],
      failOutboxDelete: true,
    });
    await writeErasureTombstone(admin, "42");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
    admin.failOutboxDelete = false;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
  });

  it("does not count an explicit create error as unresolved", async () => {
    const admin = hardeningAdmin({
      createUserErrors: true,
      failHandleRead: true,
    });
    await expect(
      enqueueOutboxEntry(admin, {
        messageType: "event",
        eventType: "Saved Item",
        payload: { n: 1 },
        customerId: "42",
        marketKey: MARKET,
        occurredAt: new Date().toISOString(),
        languageSource: "shopper",
        eventId: "explicit-error",
      }),
    ).rejects.toThrow(/create refused/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(admin.metafields.unresolved_create_times).toBeUndefined();
  });

  it("does not flip a confirmed publication to unresolved after a later failed read", async () => {
    const admin = hardeningAdmin({
      loseCreateReply: true,
      handleReads: ["hit", "fail"],
    });
    await enqueueOutboxEntry(admin, {
      messageType: "event",
      eventType: "Saved Item",
      payload: { n: 1 },
      customerId: "42",
      marketKey: MARKET,
      occurredAt: new Date().toISOString(),
      languageSource: "shopper",
      eventId: "confirmed-then-fail",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(admin.metafields.unresolved_create_times).toBeUndefined();
  });

  it("sends nothing for an ID-less pending job whose email matches", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const job: Row = {
      id: "job-email-only",
      handle: "job-email-only",
      type: "$app:erasure_job",
      createdAt: new Date().toISOString(),
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: new Date().toISOString() },
        { key: "customer_id", value: "" },
        { key: "email", value: "pat@example.com" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-email-barrier", "event")],
      jobs: [job],
    });
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
  });

  it("sends nothing when both worker ID writes fail", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const job: Row = {
      id: "job-id-writes",
      handle: "job-id-writes",
      type: "$app:erasure_job",
      createdAt: new Date().toISOString(),
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: new Date().toISOString() },
        { key: "customer_id", value: "" },
        { key: "email", value: "pat@example.com" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-id-writes", "event")],
      jobs: [job],
      failJobUpdates: true,
    });
    await expect(processErasureJobs(admin, SHOP)).rejects.toThrow(/job update failed/);
    expect(fieldMap(job.fields).customer_id).toBe("");
    expect(fieldMap(job.fields).status).toBe("pending");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
  });

  it("anchors retention at durable completion on day 29", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));
    const admin = hardeningAdmin();
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(
      admin,
      "42",
      "2027-01-01T00:00:00.000Z",
    );
    const job: Row = {
      id: "job-day-29",
      handle: "job-day-29",
      type: "$app:erasure_job",
      createdAt: "2027-01-01T00:00:00.000Z",
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: "2027-01-01T00:00:00.000Z" },
        { key: "customer_id", value: "42" },
        { key: "email", value: "" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    admin.jobs.push(job);
    vi.setSystemTime(new Date("2027-01-30T00:00:00.000Z"));
    await processErasureJobs(admin, SHOP);
    expect(fieldMap(job.fields).status).toBe("complete");
    expect(fieldMap(admin.tombstones[0]!.fields).completed_at).toBe(
      "2027-01-30T00:00:00.000Z",
    );
    await sweepExpiredErasureTombstones(
      admin,
      Date.parse("2027-02-28T00:00:00.000Z"),
    );
    expect(admin.tombstones).toHaveLength(1);
    await sweepExpiredErasureTombstones(
      admin,
      Date.parse("2027-03-01T00:00:00.000Z") + 1,
    );
    expect(admin.tombstones).toHaveLength(0);
    vi.useRealTimers();
  });

  it("re-anchors completed_at on a second erasure for the same customer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));
    const first: Row = {
      id: "job-first",
      handle: "job-first",
      type: "$app:erasure_job",
      createdAt: "2027-01-01T00:00:00.000Z",
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: "2027-01-01T00:00:00.000Z" },
        { key: "customer_id", value: "42" },
        { key: "email", value: "" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    const admin = hardeningAdmin({ jobs: [first] });
    await processErasureJobs(admin, SHOP);
    expect(fieldMap(admin.tombstones[0]!.fields).completed_at).toBe(
      "2027-01-01T00:00:00.000Z",
    );
    const second: Row = {
      id: "job-second",
      handle: "job-second",
      type: "$app:erasure_job",
      createdAt: "2027-01-10T00:00:00.000Z",
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: "2027-01-10T00:00:00.000Z" },
        { key: "customer_id", value: "42" },
        { key: "email", value: "" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    admin.jobs.push(second);
    vi.setSystemTime(new Date("2027-01-10T00:00:00.000Z"));
    await processErasureJobs(admin, SHOP);
    expect(fieldMap(admin.tombstones[0]!.fields).completed_at).toBe(
      "2027-01-10T00:00:00.000Z",
    );
    vi.useRealTimers();
  });

  it("finishes a deleting row after the tombstone has expired", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-expire", "event")],
      failOutboxDelete: true,
    });
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(admin, "42");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
    const completed = admin.tombstones[0]!.fields.find(
      (field) => field.key === "completed_at",
    );
    completed!.value = new Date(
      Date.now() - 31 * 24 * 60 * 60 * 1000,
    ).toISOString();
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
    expect(admin.tombstones).toHaveLength(1);
    admin.failOutboxDelete = false;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
    expect(JSON.stringify(admin.rows)).not.toContain("evt-expire");
    await sweepExpiredErasureTombstones(admin);
    expect(admin.tombstones).toHaveLength(0);
  });

  it("returns from the drain when the deleting mark write always fails", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-mark", "event")],
      failDeletingMark: true,
    });
    await writeErasureTombstone(admin, "42");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
    expect(admin.rows[0]?.handle).toBe("evt-mark");
  });

  it("blocks a tombstone definition that lacks completed_at", async () => {
    const admin = hardeningAdmin({
      tombstoneFields: ["customer_hash"],
    });
    const summary = await computeHealthSummary(admin);
    expect(summary.faults).toContain("definition_blocked_erasure_tombstone");
    await expect(writeErasureTombstone(admin, "42")).rejects.toThrow(
      /definition blocked/,
    );
    expect(admin.tombstoneCreates).toBe(0);
    expect(admin.tombstones).toHaveLength(0);
  });

  it("blocks when a job gains its customer ID between the two drain listings", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const job: Row = {
      id: "job-transition",
      handle: "job-transition",
      type: "$app:erasure_job",
      createdAt: new Date().toISOString(),
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: new Date().toISOString() },
        { key: "customer_id", value: "" },
        { key: "email", value: "other@example.com" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-transition", "event")],
      jobs: [job],
      persistIdAfterFirstJobList: true,
    });
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
  });

  it("keeps a second erasure pending when the completion refresh fails", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const first: Row = {
      id: "job-refresh-1",
      handle: "job-refresh-1",
      type: "$app:erasure_job",
      createdAt: new Date().toISOString(),
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: new Date().toISOString() },
        { key: "customer_id", value: "42" },
        { key: "email", value: "" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    const admin = hardeningAdmin({
      jobs: [first],
    });
    await processErasureJobs(admin, SHOP);
    const firstCompleted = fieldMap(admin.tombstones[0]!.fields).completed_at;
    const second: Row = {
      id: "job-refresh-2",
      handle: "job-refresh-2",
      type: "$app:erasure_job",
      createdAt: new Date().toISOString(),
      fields: [
        { key: "shop", value: SHOP },
        { key: "received_at", value: new Date().toISOString() },
        { key: "customer_id", value: "42" },
        { key: "email", value: "" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    };
    admin.jobs.push(second);
    admin.rows.push(pendingRow("evt-refresh-2", "event"));
    admin.hideOutbox = true;
    admin.failTombstoneUpdate = true;
    await processErasureJobs(admin, SHOP);
    expect(fieldMap(second.fields).status).toBe("pending");
    expect(fieldMap(admin.tombstones[0]!.fields).completed_at).toBe(firstCompleted);
    admin.hideOutbox = false;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    admin.failTombstoneUpdate = false;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.parse(firstCompleted!) + 60_000));
    await processErasureJobs(admin, SHOP);
    vi.useRealTimers();
    expect(fieldMap(second.fields).status).toBe("complete");
    const reanchored = fieldMap(admin.tombstones[0]!.fields).completed_at;
    expect(reanchored).not.toBe(firstCompleted);
    await sweepExpiredErasureTombstones(
      admin,
      Date.parse(reanchored!) + 29 * 24 * 60 * 60 * 1000,
    );
    expect(admin.tombstones).toHaveLength(1);
  });

  it("never sends a hit entry after the tombstone would have expired", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-held", "event")],
      failDeletingMark: true,
    });
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(
      admin,
      "42",
      new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
    );
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
    expect(admin.tombstones).toHaveLength(1);
    admin.failDeletingMark = false;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
    await sweepExpiredErasureTombstones(admin);
    expect(admin.tombstones).toHaveLength(0);
  });

  it("deletes legacy tombstone records on shop cleanup without field validation", async () => {
    const admin = hardeningAdmin({
      tombstoneFields: ["customer_hash"],
    });
    admin.tombstones.push({
      id: "gid://shopify/Metaobject/legacy",
      handle: "legacy-hash",
      type: "$app:erasure_tombstone",
      createdAt: new Date().toISOString(),
      fields: [{ key: "customer_hash", value: "legacy-hash" }],
    });
    await expect(deleteAllErasureTombstones(admin)).resolves.toBeUndefined();
    expect(admin.tombstones).toHaveLength(0);
  });

  it("does not delete a tombstone refreshed after the sweep snapshot", async () => {
    const admin = hardeningAdmin();
    await writeErasureTombstone(admin, "42");
    const stale = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    await markErasureTombstoneCompleted(admin, "42", stale);
    let release: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let listed: () => void = () => undefined;
    const sawList = new Promise<void>((resolve) => {
      listed = resolve;
    });
    pauseErasureTombstoneSweepForTests(paused, listed);
    const sweeping = sweepExpiredErasureTombstones(admin);
    await sawList;
    const refreshed = new Date().toISOString();
    await markErasureTombstoneCompleted(admin, "42", refreshed);
    release();
    await sweeping;
    expect(admin.tombstones).toHaveLength(1);
    expect(fieldMap(admin.tombstones[0]!.fields).completed_at).toBe(refreshed);
    await sweepExpiredErasureTombstones(
      admin,
      Date.parse(refreshed) + 29 * 24 * 60 * 60 * 1000,
    );
    expect(admin.tombstones).toHaveLength(1);
    await sweepExpiredErasureTombstones(
      admin,
      Date.parse(refreshed) + 30 * 24 * 60 * 60 * 1000 + 1,
    );
    expect(admin.tombstones).toHaveLength(0);
  });

  it("keeps a tombstone when a hit entry surfaces before that candidate", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-late-hold", "event")],
      hideOutbox: true,
      failDeletingMark: true,
    });
    const stale = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    await writeErasureTombstone(admin, "7");
    await markErasureTombstoneCompleted(admin, "7", stale);
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(admin, "42", stale);
    const target = erasureTombstoneHash(SECRET, SHOP, "42");
    let release: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const sawTarget = new Promise<void>((resolve) => {
      reached = resolve;
    });
    pauseErasureTombstoneCandidateForTests(async (handle) => {
      if (handle !== target) return;
      reached();
      await paused;
    });
    const sweeping = sweepExpiredErasureTombstones(admin);
    await sawTarget;
    // The drain sweeps too. Leave that pass unpaused.
    pauseErasureTombstoneCandidateForTests(null);
    admin.hideOutbox = false;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
    release();
    await sweeping;
    expect(
      admin.tombstones.some((row) => row.handle === target),
    ).toBe(true);
    admin.failDeletingMark = false;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
  });

  it("never sends a hit entry whose marker failed during its own hold listing", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-own-hold", "event")],
      hideOutbox: true,
      failDeletingMark: true,
    });
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(
      admin,
      "42",
      new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
    );
    const target = erasureTombstoneHash(SECRET, SHOP, "42");
    let release: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const sawTarget = new Promise<void>((resolve) => {
      reached = resolve;
    });
    pauseErasureTombstoneHoldForTests(async (handle) => {
      if (handle !== target) return;
      reached();
      await paused;
    });
    const sweeping = sweepExpiredErasureTombstones(admin);
    await sawTarget;
    pauseErasureTombstoneHoldForTests(null);
    admin.hideOutbox = false;
    const draining = drainKlaviyoOutbox(admin);
    release();
    await sweeping;
    await draining;
    expect(sent).toEqual([]);
    expect(admin.tombstones).toHaveLength(1);
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(1);
    admin.failDeletingMark = false;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
  });

  it("delivers after a legitimate expiry when no tombstone hit was observed", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-expired", "event")],
    });
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(
      admin,
      "42",
      new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
    );
    admin.hideOutbox = true;
    await sweepExpiredErasureTombstones(admin);
    expect(admin.tombstones).toHaveLength(0);
    admin.hideOutbox = false;
    await drainKlaviyoOutbox(admin);
    expect(sent.length).toBeGreaterThan(0);
  });

  it("deletes unsent when a tombstone hit is followed by a sweep miss", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-hit-miss", "event")],
    });
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(
      admin,
      "42",
      new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
    );
    let release: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hit: () => void = () => undefined;
    const sawHit = new Promise<void>((resolve) => {
      hit = resolve;
    });
    pauseKlaviyoTombstoneHitForTests(paused, hit);
    const draining = drainKlaviyoOutbox(admin);
    await sawHit;
    admin.hideOutbox = true;
    await sweepExpiredErasureTombstones(admin);
    expect(admin.tombstones).toHaveLength(0);
    admin.hideOutbox = false;
    pauseKlaviyoTombstoneHitForTests(null);
    release();
    await draining;
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
  });

  it("deletes unsent when the locked tombstone re-check is unreadable", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-recheck", "event")],
    });
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(admin, "42");
    let release: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hit: () => void = () => undefined;
    const sawHit = new Promise<void>((resolve) => {
      hit = resolve;
    });
    pauseKlaviyoTombstoneHitForTests(paused, hit);
    const draining = drainKlaviyoOutbox(admin);
    await sawHit;
    admin.failTombstoneRead = true;
    pauseKlaviyoTombstoneHitForTests(null);
    release();
    await draining;
    expect(sent).toEqual([]);
    expect(admin.deletingMarkWrites).toBeGreaterThan(0);
    expect(admin.rows).toHaveLength(0);
  });

  it("retries a pre-marker read failure in the same drain invocation", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-preread", "event")],
    });
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(admin, "42");
    let release: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hit: () => void = () => undefined;
    const sawHit = new Promise<void>((resolve) => {
      hit = resolve;
    });
    pauseKlaviyoTombstoneHitForTests(paused, hit);
    const draining = drainKlaviyoOutbox(admin);
    await sawHit;
    // Listing has already read the deleting mark. Fail the pre-marker read.
    admin.failDeletingMarkReadOnce = true;
    pauseKlaviyoTombstoneHitForTests(null);
    release();
    await draining;
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
  });

  it("deletes unsent when the shop domain cannot be read again after a hit", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("evt-domain", "event")],
    });
    await writeErasureTombstone(admin, "42");
    await markErasureTombstoneCompleted(admin, "42");
    admin.failShopDomainAfter = admin.shopDomainReads + 1;
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.deletingMarkWrites).toBeGreaterThan(0);
    expect(admin.rows).toHaveLength(0);
  });
});
