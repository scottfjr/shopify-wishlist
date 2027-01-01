import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  cancelScheduledErasureDrainForTests,
  processErasureJobs,
} from "../app/lib/erasure.server";
import {
  erasureTombstoneHash,
  writeErasureTombstone,
} from "../app/lib/erasure-tombstone.server";
import { computeHealthSummary } from "../app/lib/health.server";
import {
  cancelScheduledKlaviyoDrainForTests,
  drainKlaviyoOutbox,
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
}): AdminGraphqlClient & { rows: Row[]; jobs: Row[]; metafields: Record<string, string> } {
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
  const admin: AdminGraphqlClient & {
    rows: Row[];
    jobs: Row[];
    metafields: Record<string, string>;
  } = {
    rows,
    jobs,
    metafields,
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
        !query.includes("SetUnresolvedCreateTimes")
      ) {
        return existing;
      }
      if (query.includes("ErasureTombstoneDefinition") || query.includes("PrivacyDefinition") || query.includes("KlaviyoOutboxDefinition")) {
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
        if (options?.failTombstoneRead) throw new Error("tombstone unreadable");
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
        return json({
          metaobjects: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: type === "$app:erasure_job" ? jobs : [],
          },
        });
      }
      if (query.includes("UpdatePrivacyEntry")) {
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
            nodes: rows.filter((row) => row.type === "$app:klaviyo_outbox"),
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
        return json({
          metaobjectCreate: {
            metaobject: { id: row.id, handle: row.handle },
            userErrors: [],
          },
        });
      }
      if (query.includes("ReadKlaviyoOutboxEntry")) {
        if (options?.failHandleRead) throw new Error("handle unreadable");
        const handle = String(
          (request?.variables?.handle as { handle?: string } | undefined)?.handle ?? "",
        );
        const row = rows.find((entry) => entry.handle === handle);
        return json({
          metaobjectByHandle: row ? { id: row.id, handle: row.handle } : null,
        });
      }
      if (query.includes("DeleteKlaviyoOutboxState")) {
        return json({ metafieldsDelete: { userErrors: [] } });
      }
      if (query.includes("DeleteKlaviyoOutboxEntry") || query.includes("DeleteErasureTombstone")) {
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
        return json({
          customer: {
            id: "gid://shopify/Customer/42",
            locale: "en",
            defaultEmailAddress: { emailAddress: "pat@example.com" },
          },
        });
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
            fieldDefinitions: [{ key: "status" }],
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
});

describe("Brief #17 hardening", () => {
  it("never sends an event that becomes visible only after erasure completes", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({ rows: [pendingRow("evt-late", "event")] });
    await writeErasureTombstone(admin, "42");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
  });

  it("never sends a profile summary that becomes visible only after erasure completes", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const sent: string[] = [];
    setKlaviyoTransportForTests(async (url) => {
      sent.push(url);
      return { status: 202, body: "", retryAfterMs: null };
    });
    const admin = hardeningAdmin({
      rows: [pendingRow("sum-late", "profile_summary")],
    });
    await writeErasureTombstone(admin, "42");
    await drainKlaviyoOutbox(admin);
    expect(sent).toEqual([]);
    expect(admin.rows).toHaveLength(0);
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
});
