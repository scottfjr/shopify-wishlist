import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import { setThrottleSleepForTests } from "../app/lib/admin-cost.server";
import {
  resetImportRateLimitForTests,
} from "../app/lib/import-auth.server";
import {
  processImportBatch,
  resetImportWorkersForTests,
  setImportInterruptAfterGroupsForTests,
  setImportInterruptAfterWriteForTests,
  waitForImportIdle,
} from "../app/lib/import-process.server";
import {
  resetExpiryLocksForTests,
  runExpiry,
} from "../app/lib/expiry.server";
import { Liquid } from "liquidjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { action as importSubmitAction } from "../app/routes/internal.import.batches";
import { loader as importReadLoader } from "../app/routes/internal.import.batches.$id";
import {
  handleImportRead,
  handleImportSubmit,
} from "../app/lib/import-routes.server";
import { handleSchedulerExpiry } from "../app/lib/scheduler-expiry.server";
import { addItem, type SavedItem } from "../app/lib/saved-items.server";
import { existingDefinitionResponse } from "./definition-mocks";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOP = "sfjr-wishlist-dev.myshopify.com";
const RESERVE_WAIT_MS = 4500;
const MARKET = "ukmarket";
const CALLER = "migrator";
const SECRET = "import-secret";
const NEXT_SECRET = "import-secret-next";
const CREDENTIALS = JSON.stringify({
  [CALLER]: [SECRET, NEXT_SECRET],
  other: ["other-secret"],
});

afterEach(() => {
  resetImportRateLimitForTests();
  resetImportWorkersForTests();
  resetExpiryLocksForTests();
  setThrottleSleepForTests(null);
});

type ProductRow = {
  status: string;
  publications: Set<string>;
  variants: Set<string>;
};

function gid(kind: string, id: string) {
  return `gid://shopify/${kind}/${id}`;
}

function mockImportAdmin(options?: {
  customers?: string[];
  lists?: Record<string, SavedItem[]>;
  products?: Record<string, ProductRow>;
  markets?: Array<{ key: string; publicationId: string | null }>;
  settings?: Record<string, unknown>;
  staleForever?: boolean;
  throttle?: boolean;
  missingSession?: boolean;
  lowReserveOn?: string;
  throwThrottleOnce?: boolean;
  events?: string[];
  pauseListWrite?: Promise<void>;
  onListWritePaused?: () => void;
  delayBatchRead?: Promise<void>;
  onBatchReadCaptured?: () => void;
  lowReserveOnBatchRead?: number;
  throwVersionOnce?: boolean;
  throwVersionAfterCommitOnce?: boolean;
  throwVersionDeleteOnce?: boolean;
  pauseVersionWrite?: Promise<void>;
  onVersionWritePaused?: () => void;
  pauseVersionWhen?: (fields: Array<{ key: string; value: string }>) => boolean;
  pauseCreate?: Promise<void>;
  onCreatePaused?: () => void;
  pauseVersionDelete?: Promise<void>;
  onVersionDeletePaused?: () => void;
  throwMarkerDeleteOnce?: boolean;
  throwMarkerDeleteTimes?: number;
  pauseClaim?: Promise<void>;
  onClaimPaused?: () => void;
  lowReserveOnImportBatches?: number;
}) {
  const customers = new Set(options?.customers ?? ["11", "22"]);
  const lists = new Map<string, { items: SavedItem[]; digest: string }>();
  for (const [key, items] of Object.entries(options?.lists ?? {})) {
    lists.set(key, { items: items.map((item) => ({ ...item })), digest: `d-${key}` });
  }
  const products = new Map(
    Object.entries(
      options?.products ?? {
        "101": {
          status: "ACTIVE",
          publications: new Set(["pub-uk"]),
          variants: new Set(["201", "202"]),
        },
        "102": {
          status: "ACTIVE",
          publications: new Set(["pub-uk"]),
          variants: new Set(["301"]),
        },
      },
    ),
  );
  const markets = options?.markets ?? [{ key: MARKET, publicationId: "pub-uk" }];
  const settings = options?.settings ?? {
    savedItemsLimit: 250,
    retentionDays: 180,
    expiryEnabled: true,
    importBatchRetentionDays: 90,
  };
  const batches = new Map<
    string,
    { id: string; handle: string; fields: Record<string, string> }
  >();
  const versions = new Map<string, { value: string; digest: string }>();
  const writes: Array<Record<string, unknown>> = [];
  let batchSeq = 1;
  let definitionFields = [
    "status",
    "created_at",
    "item_count",
    "results",
    "caller",
    "shop",
    "validate_only",
    "operations",
    "progress",
    "results_2",
    "results_3",
    "results_4",
    "results_5",
    "results_6",
    "results_7",
    "results_8",
    "operations_2",
    "operations_3",
    "operations_4",
    "operations_5",
    "operations_6",
    "operations_7",
    "operations_8",
  ];
  let threwThrottle = false;
  let delayedBatchReads = 0;
  let batchReads = 0;
  const batchReadHandles: string[] = [];
  let throwMarketsOnce = false;
  let lowReserveOnBatchReads = Boolean(options?.lowReserveOn === "ImportBatchByHandle");
  let threwMarkets = false;
  let threwVersion = false;
  let threwVersionAfterCommit = false;
  let threwVersionDelete = false;
  let versionSeq = 1;
  let versionWritePaused = false;
  let createPaused = false;
  let versionDeletePaused = false;
  let markerDeleteThrows = 0;
  const markerDeleteThrowLimit =
    options?.throwMarkerDeleteTimes ?? (options?.throwMarkerDeleteOnce ? 1 : 0);
  let claimPaused = false;
  let importBatchLists = 0;
  let markerDeletes = 0;
  let lowReserveOnImportBatches = options?.lowReserveOnImportBatches ?? 0;

  const cost = options?.throttle
    ? {
        throttleStatus: {
          maximumAvailable: 4000,
          currentlyAvailable: 100,
          restoreRate: 200,
        },
      }
    : {
        throttleStatus: {
          maximumAvailable: 4000,
          currentlyAvailable: 3900,
          restoreRate: 200,
        },
      };

  const admin: AdminGraphqlClient = {
    async graphql(query, graphqlOptions) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      const variables = graphqlOptions?.variables ?? {};
      if (query.includes("ImportBatchByHandle")) {
        batchReads += 1;
        const handle = (variables.handle as { handle?: string } | undefined)?.handle;
        if (handle) batchReadHandles.push(handle);
      }
      const low =
        Boolean(options?.throttle) ||
        Boolean(options?.lowReserveOn && query.includes(options.lowReserveOn)) ||
        Boolean(lowReserveOnBatchReads && query.includes("ImportBatchByHandle")) ||
        Boolean(
          options?.lowReserveOnBatchRead &&
            query.includes("ImportBatchByHandle") &&
            batchReads === options.lowReserveOnBatchRead,
        ) ||
        Boolean(
          lowReserveOnImportBatches &&
            query.includes("ImportBatches") &&
            importBatchLists === lowReserveOnImportBatches,
        );
      const callCost = low
        ? {
            throttleStatus: {
              maximumAvailable: 4000,
              currentlyAvailable: 100,
              restoreRate: 200,
            },
          }
        : cost;
      if (query.includes("ImportBatchDefinition")) {
        options?.events?.push("definition-read");
      } else if (query.includes("ShopSavedItemsSettings")) {
        options?.events?.push("settings-read");
      } else if (query.includes("ImportBatchByHandle")) {
        options?.events?.push("batch-read");
      } else {
        options?.events?.push("admin-call");
      }
      if (options?.throwThrottleOnce && !threwThrottle) {
        threwThrottle = true;
        const error = new Error("Throttled") as Error & {
          body: {
            errors: {
              graphQLErrors: Array<{
                message: string;
                extensions: { code: string };
              }>;
            };
            extensions: { cost: typeof callCost };
          };
        };
        error.body = {
          errors: {
            graphQLErrors: [
              { message: "Throttled", extensions: { code: "THROTTLED" } },
            ],
          },
          extensions: { cost: callCost },
        };
        throw error;
      }

      if (query.includes("ImportBatchDefinition")) {
        return Response.json({
          data: {
            metaobjectDefinitionByType: {
              id: "gid://shopify/MetaobjectDefinition/9",
              fieldDefinitions: definitionFields.map((key) => ({ key })),
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("EnsureImportBatchDefinition")) {
        return Response.json({
          data: {
            metaobjectDefinitionCreate: {
              metaobjectDefinition: { id: "gid://shopify/MetaobjectDefinition/9" },
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("UpdateImportBatchDefinition")) {
        const created = (
          variables.definition as {
            fieldDefinitions: Array<{ create: { key: string } }>;
          }
        ).fieldDefinitions.map((field) => field.create.key);
        definitionFields = [...definitionFields, ...created];
        return Response.json({
          data: {
            metaobjectDefinitionUpdate: {
              metaobjectDefinition: { id: "gid://shopify/MetaobjectDefinition/9" },
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("CreateImportBatch")) {
        const metaobject = variables.metaobject as {
          handle: string;
          fields: Array<{ key: string; value: string }>;
        };
        const fields: Record<string, string> = {};
        for (const field of metaobject.fields) fields[field.key] = field.value;
        const id = `gid://shopify/Metaobject/${batchSeq++}`;
        batches.set(metaobject.handle, { id, handle: metaobject.handle, fields });
        if (options?.pauseCreate && !createPaused) {
          createPaused = true;
          options.onCreatePaused?.();
          await options.pauseCreate;
        }
        return Response.json({
          data: {
            metaobjectCreate: {
              metaobject: { id, handle: metaobject.handle },
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("UpdateImportBatch")) {
        const id = String(variables.id);
        const record = [...batches.values()].find((entry) => entry.id === id);
        const fields = (variables.metaobject as { fields: Array<{ key: string; value: string }> })
          .fields;
        if (record) {
          for (const field of fields) record.fields[field.key] = field.value;
        }
        return Response.json({
          data: { metaobjectUpdate: { metaobject: { id }, userErrors: [] } },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportBatchByHandle")) {
        const handle = (variables.handle as { handle: string }).handle;
        const record = batches.get(handle);
        const snapshot = record
          ? {
              id: record.id,
              handle: record.handle,
              fields: Object.entries(record.fields).map(([key, value]) => ({
                key,
                value,
              })),
            }
          : null;
        if (delayedBatchReads > 0 && options?.delayBatchRead) {
          delayedBatchReads -= 1;
          options.onBatchReadCaptured?.();
          await options.delayBatchRead;
        }
        const readField = (key: string) => {
          const stored = versions.get(key);
          return stored
            ? { value: stored.value, compareDigest: stored.digest }
            : null;
        };
        return Response.json({
          data: {
            shop: {
              id: gid("Shop", "1"),
              deleting: readField(String(variables.deletingKey)),
              creating: readField(String(variables.creatingKey)),
              status: readField(String(variables.statusKey)),
              progress: readField(String(variables.progressKey)),
              result1: readField(String(variables.resultKey1)),
              result2: readField(String(variables.resultKey2)),
              result3: readField(String(variables.resultKey3)),
              result4: readField(String(variables.resultKey4)),
              result5: readField(String(variables.resultKey5)),
              result6: readField(String(variables.resultKey6)),
              result7: readField(String(variables.resultKey7)),
              result8: readField(String(variables.resultKey8)),
            },
            metaobjectByHandle: snapshot,
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportBatches")) {
        importBatchLists += 1;
        return Response.json({
          data: {
            shop: { id: gid("Shop", "1") },
            metaobjects: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [...batches.values()].map((record) => ({
                id: record.id,
                handle: record.handle,
                fields: Object.entries(record.fields).map(([key, value]) => ({
                  key,
                  value,
                })),
              })),
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportBatchShop")) {
        return Response.json({
          data: { shop: { id: gid("Shop", "1") } },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportBatchStateIndex")) {
        return Response.json({
          data: {
            shop: {
              id: gid("Shop", "1"),
              metafields: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [...versions.entries()].map(([key, stored]) => ({
                  key,
                  value: stored.value,
                })),
              },
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("SetImportBatchMarker")) {
        const fields = (variables.metafields ?? []) as Array<{
          key: string;
          value: string;
          compareDigest?: string | null;
        }>;
        const stale = fields.some((field) => {
          const current = versions.get(field.key);
          return (field.compareDigest ?? null) !== (current?.digest ?? null);
        });
        if (stale) {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
            extensions: { cost: callCost },
          });
        }
        const written = fields.map((field) => {
          const digest = `v-${versionSeq++}`;
          versions.set(field.key, { value: field.value, digest });
          return { key: field.key, value: field.value, compareDigest: digest };
        });
        return Response.json({
          data: {
            metafieldsSet: {
              metafields: written,
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("DeleteImportBatchMarker")) {
        markerDeletes += 1;
        if (markerDeleteThrows < markerDeleteThrowLimit) {
          markerDeleteThrows += 1;
          throw new Error("creating marker delete timed out");
        }
        const fields = (variables.metafields ?? []) as Array<{ key: string }>;
        for (const field of fields) versions.delete(field.key);
        return Response.json({
          data: {
            metafieldsDelete: {
              deletedMetafields: fields.map((field) => ({ key: field.key })),
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ClaimAbandonedImportBatch")) {
        if (options?.pauseClaim && !claimPaused) {
          claimPaused = true;
          options.onClaimPaused?.();
          await options.pauseClaim;
        }
        const fields = (variables.metafields ?? []) as Array<{
          key: string;
          value: string;
          compareDigest?: string | null;
        }>;
        const stale = fields.some((field) => {
          const current = versions.get(field.key);
          return (field.compareDigest ?? null) !== (current?.digest ?? null);
        });
        if (stale) {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
            extensions: { cost: callCost },
          });
        }
        const written = fields.map((field) => {
          const digest = `v-${versionSeq++}`;
          versions.set(field.key, { value: field.value, digest });
          return { key: field.key, value: field.value, compareDigest: digest };
        });
        return Response.json({
          data: {
            metafieldsSet: {
              metafields: written,
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("SetImportGroupWrite")) {
        if (options?.pauseListWrite) {
          options.onListWritePaused?.();
          await options.pauseListWrite;
        }
        const fields = (variables.metafields ?? []) as Array<{
          ownerId: string;
          key: string;
          value: string;
          compareDigest?: string | null;
        }>;
        if (options?.staleForever) {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
            extensions: { cost: callCost },
          });
        }
        const stale = fields.some((field) => {
          if (field.key.startsWith("list_")) {
            const customerId = String(field.ownerId).split("/").pop()!;
            const marketKey = field.key.replace(/^list_/, "");
            const current = lists.get(`${customerId}:${marketKey}`);
            return (field.compareDigest ?? null) !== (current?.digest ?? null);
          }
          const current = versions.get(field.key);
          return (field.compareDigest ?? null) !== (current?.digest ?? null);
        });
        if (stale) {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
            extensions: { cost: callCost },
          });
        }
        const written = fields.map((field) => {
          if (field.key.startsWith("list_")) {
            writes.push(field);
            const customerId = String(field.ownerId).split("/").pop()!;
            const marketKey = field.key.replace(/^list_/, "");
            const digest = `d-next-${writes.length}`;
            lists.set(`${customerId}:${marketKey}`, {
              items: JSON.parse(String(field.value)) as SavedItem[],
              digest,
            });
            return { key: field.key, compareDigest: digest };
          }
          const digest = `v-${versionSeq++}`;
          versions.set(field.key, { value: field.value, digest });
          return { key: field.key, value: field.value, compareDigest: digest };
        });
        if (
          options?.pauseVersionWrite &&
          !versionWritePaused &&
          (!options.pauseVersionWhen || options.pauseVersionWhen(fields))
        ) {
          versionWritePaused = true;
          options.onVersionWritePaused?.();
          await options.pauseVersionWrite;
        }
        return Response.json({
          data: {
            metafieldsSet: {
              metafields: written,
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("SetImportBatchVersion")) {
        if (options?.throwVersionOnce && !threwVersion) {
          threwVersion = true;
          throw new Error("version write timed out");
        }
        const fields = (variables.metafields ?? []) as Array<{
          key: string;
          value: string;
          compareDigest?: string | null;
        }>;
        const stale = fields.some((field) => {
          const current = versions.get(field.key);
          return (field.compareDigest ?? null) !== (current?.digest ?? null);
        });
        if (stale) {
          return Response.json({
            data: {
              metafieldsSet: {
                metafields: [],
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
            extensions: { cost: callCost },
          });
        }
        const written = fields.map((field) => {
          const digest = `v-${versionSeq++}`;
          versions.set(field.key, { value: field.value, digest });
          return { key: field.key, value: field.value, compareDigest: digest };
        });
        if (
          options?.pauseVersionWrite &&
          !versionWritePaused &&
          (!options.pauseVersionWhen || options.pauseVersionWhen(fields))
        ) {
          versionWritePaused = true;
          options.onVersionWritePaused?.();
          await options.pauseVersionWrite;
        }
        if (options?.throwVersionAfterCommitOnce && !threwVersionAfterCommit) {
          threwVersionAfterCommit = true;
          throw new Error("version write timed out");
        }
        return Response.json({
          data: {
            metafieldsSet: {
              metafields: written,
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("DeleteImportBatchVersion")) {
        if (options?.throwVersionDeleteOnce && !threwVersionDelete) {
          threwVersionDelete = true;
          throw new Error("version delete timed out");
        }
        const fields = (variables.metafields ?? []) as Array<{ key: string }>;
        for (const field of fields) versions.delete(field.key);
        if (options?.pauseVersionDelete && !versionDeletePaused) {
          versionDeletePaused = true;
          options.onVersionDeletePaused?.();
          await options.pauseVersionDelete;
        }
        return Response.json({
          data: {
            metafieldsDelete: {
              deletedMetafields: fields.map((field) => ({ key: field.key })),
              userErrors: [],
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("DeleteImportBatch") && !query.includes("Marker") && !query.includes("Version")) {
        const id = String(variables.id);
        for (const [handle, record] of batches) {
          if (record.id === id) batches.delete(handle);
        }
        return Response.json({
          data: { metaobjectDelete: { deletedId: id, userErrors: [] } },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportMarketsWithCatalogs")) {
        if (throwMarketsOnce && !threwMarkets) {
          threwMarkets = true;
          throw new Error("markets unavailable");
        }
        return Response.json({
          data: {
            markets: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: markets.map((market, index) => ({
                id: gid("Market", String(index + 1)),
                metafield: { value: market.key },
                catalogs: {
                  nodes: [
                    {
                      status: "ACTIVE",
                      publication: market.publicationId
                        ? { id: market.publicationId }
                        : null,
                    },
                  ],
                },
              })),
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportCustomer")) {
        const id = String(variables.id).split("/").pop()!;
        return Response.json({
          data: { customer: customers.has(id) ? { id: gid("Customer", id) } : null },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportProductPublished")) {
        const id = String(variables.id).split("/").pop()!;
        const product = products.get(id);
        return Response.json({
          data: {
            product: product
              ? {
                  publishedOnPublication: product.publications.has(
                    String(variables.publicationId),
                  ),
                }
              : null,
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportProductVariant")) {
        const id = String(variables.id).split("/").pop()!;
        let owner: string | null = null;
        for (const [productId, product] of products) {
          if (product.variants.has(id)) owner = productId;
        }
        return Response.json({
          data: {
            productVariant: owner
              ? { id: gid("ProductVariant", id), product: { id: gid("Product", owner) } }
              : null,
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ImportProduct")) {
        const id = String(variables.id).split("/").pop()!;
        const product = products.get(id);
        return Response.json({
          data: {
            product: product
              ? { id: gid("Product", id), status: product.status }
              : null,
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("SetCustomerSavedItemsList")) {
        if (options?.pauseListWrite) {
          options.onListWritePaused?.();
          await options.pauseListWrite;
        }
        const metafields = (variables.metafields ?? []) as Array<
          Record<string, unknown>
        >;
        if (options?.staleForever) {
          return Response.json({
            data: {
              metafieldsSet: {
                userErrors: [{ code: "STALE_OBJECT", message: "stale" }],
              },
            },
            extensions: { cost: callCost },
          });
        }
        for (const field of metafields) {
          writes.push(field);
          const customerId = String(field.ownerId).split("/").pop()!;
          const marketKey = String(field.key).replace(/^list_/, "");
          lists.set(`${customerId}:${marketKey}`, {
            items: JSON.parse(String(field.value)) as SavedItem[],
            digest: `d-next-${writes.length}`,
          });
        }
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("CustomerSavedItemsList")) {
        const id = String(variables.id).split("/").pop()!;
        if (!customers.has(id)) {
          return Response.json({
            data: { customer: null },
            extensions: { cost: callCost },
          });
        }
        const key = `${id}:${String(variables.key).replace(/^list_/, "")}`;
        const stored = lists.get(key);
        return Response.json({
          data: {
            customer: {
              id: gid("Customer", id),
              metafield: stored
                ? { value: JSON.stringify(stored.items), compareDigest: stored.digest }
                : null,
            },
          },
          extensions: { cost: callCost },
        });
      }
      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: gid("Shop", "1"),
              metafield: {
                value: JSON.stringify(settings),
                compareDigest: "settings",
              },
            },
          },
          extensions: { cost: callCost },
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
          extensions: { cost: callCost },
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
          extensions: { cost: callCost },
        });
      }
      if (query.includes("CreateSettingsChange")) {
        return Response.json({
          data: {
            metaobjectCreate: { metaobject: { id: "log" }, userErrors: [] },
          },
          extensions: { cost: callCost },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };

  return {
    admin,
    lists,
    writes,
    batches,
    versions,
    products,
    deps: {
      credentials: CREDENTIALS,
      adminFromShop: async (shop: string) =>
        options?.missingSession || shop !== SHOP ? null : admin,
      processInline: true,
    },
    armBatchReadDelay() {
      delayedBatchReads = 1;
    },
    resetBatchReadCount() {
      batchReads = 0;
    },
    armMarketsThrow() {
      throwMarketsOnce = true;
    },
    batchReadCount() {
      return batchReads;
    },
    batchReadHandles() {
      return [...batchReadHandles];
    },
    armLowReserveOnBatchReads() {
      lowReserveOnBatchReads = true;
    },
    armLowReserveOnImportBatches(count: number) {
      lowReserveOnImportBatches = count;
    },
    markerDeleteCount() {
      return markerDeletes;
    },
  };
}

function visibleStatus(
  mock: ReturnType<typeof mockImportAdmin>,
  id: string,
) {
  return mock.versions.get(`${id}_s`)?.value;
}

function visibleResults(
  mock: ReturnType<typeof mockImportAdmin>,
  id: string,
) {
  return JSON.parse(mock.versions.get(`${id}_r`)?.value ?? "[]") as Array<{
    outcome: string;
  }>;
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for test condition");
}

function submitRequest(
  body: unknown,
  token: string | null = SECRET,
) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("https://app.example/internal/import/batches", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function readRequest(
  id: string,
  options: { token?: string | null; shop?: string | null } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token !== null) {
    headers.authorization = `Bearer ${options.token ?? SECRET}`;
  }
  if (options.shop !== null) {
    headers["x-saved-items-shop"] = options.shop ?? SHOP;
  }
  return new Request(`https://app.example/internal/import/batches/${id}`, {
    method: "GET",
    headers,
  });
}

function addOp(
  extras: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    action: "add",
    customerId: "11",
    marketKey: MARKET,
    productId: "101",
    ...extras,
  };
}

async function submitAndRead(
  mock: ReturnType<typeof mockImportAdmin>,
  body: unknown,
  token = SECRET,
) {
  const submitted = await handleImportSubmit(submitRequest(body, token), mock.deps);
  const payload = (await submitted.json()) as { id?: string };
  if (!payload.id) return { submitted, payload, batch: null };
  const read = await handleImportRead(readRequest(payload.id), payload.id, mock.deps);
  return {
    submitted,
    payload,
    batch: (await read.json()) as {
      status: string;
      validateOnly: boolean;
      caller: string;
      shop: string;
      createdAt: string;
      results: Array<Record<string, unknown>>;
    },
  };
}

function stored(mock: ReturnType<typeof mockImportAdmin>, customer = "11") {
  return mock.lists.get(`${customer}:${MARKET}`)?.items ?? [];
}

describe("import authentication and routes", () => {
  it("AC-1 refuses missing, unknown and wrong credentials on both routes", async () => {
    const mock = mockImportAdmin();
    for (const token of [null, "nope"]) {
      const posted = await handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [addOp()] }, token),
        mock.deps,
      );
      expect(posted.status).toBe(401);
      const read = await handleImportRead(
        readRequest("missing", { token }),
        "missing",
        mock.deps,
      );
      expect(read.status).toBe(401);
    }
    expect(mock.writes).toHaveLength(0);
    expect(mock.batches.size).toBe(0);
  });

  it("AC-2 fails closed when no credentials are configured", async () => {
    const mock = mockImportAdmin();
    const posted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, credentials: "" },
    );
    expect(posted.status).toBe(401);
  });

  it("AC-4 refuses a missing shop, unknown shop, and oversized batch", async () => {
    const mock = mockImportAdmin();
    expect(
      (await handleImportSubmit(submitRequest({ operations: [] }), mock.deps)).status,
    ).toBe(400);
    expect(
      (
        await handleImportSubmit(
          submitRequest({ shop: "missing.myshopify.com", operations: [] }),
          mock.deps,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handleImportRead(readRequest("x", { shop: null }), "x", mock.deps)
      ).status,
    ).toBe(400);
    expect(
      (
        await handleImportRead(
          readRequest("x", { shop: "missing.myshopify.com" }),
          "x",
          { ...mock.deps, adminFromShop: async () => null },
        )
      ).status,
    ).toBe(404);
    const tooMany = Array.from({ length: 1001 }, () => addOp());
    expect(
      (
        await handleImportSubmit(
          submitRequest({ shop: SHOP, operations: tooMany }),
          mock.deps,
        )
      ).status,
    ).toBe(400);
    expect(mock.batches.size).toBe(0);
  });

  it("AC-5 rate limits one caller without affecting another", async () => {
    const mock = mockImportAdmin();
    const deps = { ...mock.deps, rateLimit: 1 };
    const body = { shop: SHOP, operations: [] };
    expect((await handleImportSubmit(submitRequest(body), deps)).status).toBe(200);
    expect((await handleImportSubmit(submitRequest(body), deps)).status).toBe(429);
    expect(
      (await handleImportSubmit(submitRequest(body, "other-secret"), deps)).status,
    ).toBe(200);
  });

  it("AC-27 refuses crossed scheduler and import credentials", async () => {
    const mock = mockImportAdmin();
    const importCall = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }, "scheduler-secret"),
      mock.deps,
    );
    expect(importCall.status).toBe(401);
    const scheduler = await handleSchedulerExpiry(
      new Request("https://app.example/scheduler/expiry", {
        method: "POST",
        headers: {
          authorization: `Bearer ${SECRET}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ shop: SHOP }),
      }),
      "scheduler-secret",
    );
    expect(scheduler.status).toBe(401);
  });

  it("AC-28 accepts both rotation secrets, then only the new one", async () => {
    const mock = mockImportAdmin();
    const body = { shop: SHOP, operations: [] };
    expect(
      (await handleImportSubmit(submitRequest(body, SECRET), mock.deps)).status,
    ).toBe(200);
    expect(
      (await handleImportSubmit(submitRequest(body, NEXT_SECRET), mock.deps)).status,
    ).toBe(200);
    const rotated = {
      ...mock.deps,
      credentials: JSON.stringify({ [CALLER]: [NEXT_SECRET] }),
    };
    expect(
      (await handleImportSubmit(submitRequest(body, SECRET), rotated)).status,
    ).toBe(401);
    expect(
      (await handleImportSubmit(submitRequest(body, NEXT_SECRET), rotated)).status,
    ).toBe(200);
  });
});

describe("import adds, deletes and limits", () => {
  it("AC-6 stores the original saved date, import time, source and no price", async () => {
    const mock = mockImportAdmin({
      lists: {
        [`11:${MARKET}`]: [
          {
            p: "102",
            v: null,
            t: "2026-06-01T00:00:00.000Z",
            i: null,
            s: "storefront",
            w: "pdp",
            pr: null,
          },
        ],
      },
    });
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp({ savedAt: "2024-01-02T03:04:05+00:00", variantId: "201" })],
    });
    expect(batch?.results[0]?.outcome).toBe("added");
    const items = stored(mock);
    const imported = items.find((item) => item.p === "101");
    expect(imported?.t).toBe("2024-01-02T03:04:05.000Z");
    expect(imported?.i).toBeTruthy();
    expect(imported?.s).toBe("import");
    expect(imported?.pr).toBeNull();
    expect(imported?.w).toBeUndefined();
    expect(imported?.v).toBe("201");
  });

  it("AC-7 uses the import time when no saved date is supplied", async () => {
    const mock = mockImportAdmin();
    await submitAndRead(mock, { shop: SHOP, operations: [addOp()] });
    const item = stored(mock)[0]!;
    expect(item.t).toBe(item.i);
  });

  it("AC-8 stores a product-only item or the named variant", async () => {
    const mock = mockImportAdmin();
    await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp(), addOp({ productId: "102", variantId: "301" })],
    });
    expect(stored(mock).find((item) => item.p === "101")?.v).toBeNull();
    expect(stored(mock).find((item) => item.p === "102")?.v).toBe("301");
  });

  it("AC-9 re-running reports already present and never overwrites", async () => {
    const mock = mockImportAdmin();
    const body = {
      shop: SHOP,
      operations: [addOp({ variantId: "201", savedAt: "2024-01-01T00:00:00Z" })],
    };
    await submitAndRead(mock, body);
    const first = stored(mock)[0]!;
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp({ variantId: "202" })],
    });
    expect(batch?.results[0]?.outcome).toBe("already present");
    expect(stored(mock)).toHaveLength(1);
    expect(stored(mock)[0]).toEqual(first);
  });

  it("AC-10 deletes then reports not found on re-run", async () => {
    const mock = mockImportAdmin({
      lists: {
        [`11:${MARKET}`]: [
          {
            p: "101",
            v: "201",
            t: "2026-01-01T00:00:00.000Z",
            i: null,
            s: "storefront",
            w: "pdp",
            pr: null,
          },
        ],
      },
    });
    const first = await submitAndRead(mock, {
      shop: SHOP,
      operations: [{ action: "delete", customerId: "11", marketKey: MARKET, productId: "101" }],
    });
    expect(first.batch?.results[0]?.outcome).toBe("deleted");
    expect(stored(mock)).toHaveLength(0);
    const second = await submitAndRead(mock, {
      shop: SHOP,
      operations: [{ action: "delete", customerId: "11", marketKey: MARKET, productId: "101" }],
    });
    expect(second.batch?.status).toBe("complete");
    expect(second.batch?.results[0]?.outcome).toBe("not found");
  });

  it("AC-11 deletes by product or by variant", async () => {
    const mock = mockImportAdmin({
      lists: {
        [`11:${MARKET}`]: [
          {
            p: "101",
            v: "201",
            t: "2026-01-01T00:00:00.000Z",
            i: null,
            s: "storefront",
            w: "pdp",
            pr: null,
          },
        ],
      },
    });
    const wrongVariant = await submitAndRead(mock, {
      shop: SHOP,
      operations: [
        {
          action: "delete",
          customerId: "11",
          marketKey: MARKET,
          productId: "101",
          variantId: "202",
        },
      ],
    });
    expect(wrongVariant.batch?.results[0]?.outcome).toBe("not found");
    expect(stored(mock)).toHaveLength(1);
    const anyVariant = await submitAndRead(mock, {
      shop: SHOP,
      operations: [{ action: "delete", customerId: "11", marketKey: MARKET, productId: "101" }],
    });
    expect(anyVariant.batch?.results[0]?.outcome).toBe("deleted");
  });

  it("AC-12 AC-13 AC-15 reject an overflowing customer and import another", async () => {
    const existing = Array.from({ length: 240 }, (_, index) => ({
      p: String(1000 + index),
      v: null,
      t: "2026-01-01T00:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: null,
    }));
    const products: Record<string, ProductRow> = {};
    for (let i = 0; i < 15; i += 1) {
      products[String(500 + i)] = {
        status: "ACTIVE",
        publications: new Set(["pub-uk"]),
        variants: new Set(),
      };
    }
    products["101"] = {
      status: "ACTIVE",
      publications: new Set(["pub-uk"]),
      variants: new Set(["201"]),
    };
    const mock = mockImportAdmin({
      lists: { [`11:${MARKET}`]: existing },
      products,
    });
    const operations = [
      ...Array.from({ length: 15 }, (_, index) =>
        addOp({ productId: String(500 + index) }),
      ),
      addOp({ customerId: "22", productId: "101" }),
    ];
    const { batch } = await submitAndRead(mock, { shop: SHOP, operations });
    expect(batch?.results.filter((row) => row.customerId === "11")).toHaveLength(15);
    expect(
      batch?.results
        .filter((row) => row.customerId === "11")
        .every((row) => row.reason === "limit reached"),
    ).toBe(true);
    expect(stored(mock, "11")).toHaveLength(240);
    expect(batch?.results.find((row) => row.customerId === "22")?.outcome).toBe(
      "added",
    );
    expect(stored(mock, "22")).toHaveLength(1);
  });

  it("AC-14 applies deletes and adds in one write", async () => {
    const existing = Array.from({ length: 240 }, (_, index) => ({
      p: String(1000 + index),
      v: null,
      t: "2026-01-01T00:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: null,
    }));
    const products: Record<string, ProductRow> = {
      "101": {
        status: "ACTIVE",
        publications: new Set(["pub-uk"]),
        variants: new Set(),
      },
    };
    for (let i = 0; i < 15; i += 1) {
      products[String(500 + i)] = {
        status: "ACTIVE",
        publications: new Set(["pub-uk"]),
        variants: new Set(),
      };
    }
    const mock = mockImportAdmin({
      lists: { [`11:${MARKET}`]: existing },
      products,
    });
    const operations = [
      ...Array.from({ length: 10 }, (_, index) => ({
        action: "delete",
        customerId: "11",
        marketKey: MARKET,
        productId: String(1000 + index),
      })),
      ...Array.from({ length: 15 }, (_, index) =>
        addOp({ productId: String(500 + index) }),
      ),
    ];
    await submitAndRead(mock, { shop: SHOP, operations });
    expect(mock.writes).toHaveLength(1);
    expect(stored(mock)).toHaveLength(245);
  });

  it("AC-30 refuses the whole group when deletes still leave it over the limit", async () => {
    const existing = Array.from({ length: 248 }, (_, index) => ({
      p: String(1000 + index),
      v: null,
      t: "2026-01-01T00:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: null,
    }));
    const products: Record<string, ProductRow> = {};
    for (let i = 0; i < 15; i += 1) {
      products[String(500 + i)] = {
        status: "ACTIVE",
        publications: new Set(["pub-uk"]),
        variants: new Set(),
      };
    }
    const mock = mockImportAdmin({
      lists: { [`11:${MARKET}`]: existing },
      products,
    });
    const operations = [
      ...Array.from({ length: 10 }, (_, index) => ({
        action: "delete",
        customerId: "11",
        marketKey: MARKET,
        productId: String(1000 + index),
      })),
      ...Array.from({ length: 15 }, (_, index) =>
        addOp({ productId: String(500 + index) }),
      ),
    ];
    const { batch } = await submitAndRead(mock, { shop: SHOP, operations });
    expect(batch?.results).toHaveLength(25);
    expect(batch?.results.every((row) => row.reason === "limit reached")).toBe(true);
    expect(stored(mock)).toHaveLength(248);
    expect(mock.writes).toHaveLength(0);
  });

  it("AC-31 counts a duplicated add once", async () => {
    const mock = mockImportAdmin();
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp(), addOp()],
    });
    expect(batch?.results[0]?.outcome).toBe("added");
    expect(batch?.results[1]?.outcome).toBe("already present");
    expect(stored(mock)).toHaveLength(1);
  });
});

describe("import validation reasons", () => {
  it("AC-16 rejects an unknown customer and leaves the rest", async () => {
    const mock = mockImportAdmin();
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp({ customerId: "99" }), addOp({ customerId: "22" })],
    });
    expect(batch?.results[0]?.reason).toBe("unknown customer");
    expect(batch?.results[1]?.outcome).toBe("added");
  });

  it("AC-17 rejects unknown products and variants", async () => {
    const mock = mockImportAdmin();
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [
        addOp({ productId: "999" }),
        addOp({ variantId: "999" }),
        addOp({ productId: "102", variantId: "201" }),
        addOp({ customerId: "22" }),
      ],
    });
    expect(batch?.results[0]?.reason).toBe("unknown product or variant");
    expect(batch?.results[1]?.reason).toBe("unknown product or variant");
    expect(batch?.results[2]?.reason).toBe("unknown product or variant");
    expect(batch?.results[3]?.outcome).toBe("added");
  });

  it("AC-18 AC-35 AC-36 reject draft, archived and unpublished products, and accept sold-out", async () => {
    const mock = mockImportAdmin({
      products: {
        "101": {
          status: "DRAFT",
          publications: new Set(["pub-uk"]),
          variants: new Set(),
        },
        "102": {
          status: "ARCHIVED",
          publications: new Set(["pub-uk"]),
          variants: new Set(),
        },
        "103": {
          status: "ACTIVE",
          publications: new Set(),
          variants: new Set(),
        },
        "104": {
          status: "ACTIVE",
          publications: new Set(["pub-uk"]),
          variants: new Set(),
        },
      },
    });
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [
        addOp({ productId: "101" }),
        addOp({ productId: "102" }),
        addOp({ productId: "103" }),
        addOp({ productId: "104" }),
      ],
    });
    expect(batch?.results[0]?.reason).toBe("product not sold in that market");
    expect(batch?.results[1]?.reason).toBe("product not sold in that market");
    expect(batch?.results[2]?.reason).toBe("product not sold in that market");
    expect(batch?.results[3]?.outcome).toBe("added");
  });

  it("AC-19 rejects an unknown market", async () => {
    const mock = mockImportAdmin();
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp({ marketKey: "no-such-market" })],
    });
    expect(batch?.results[0]?.reason).toBe("unknown market");
  });

  it("AC-20 reports concurrent modification as retryable", async () => {
    const mock = mockImportAdmin({ staleForever: true });
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp()],
    });
    expect(batch?.results[0]?.reason).toBe("concurrent modification");
    expect(batch?.results[0]?.retryable).toBe(true);
    expect(stored(mock)).toHaveLength(0);
  });

  it("AC-29 refuses malformed operations whole", async () => {
    const mock = mockImportAdmin();
    const cases = [
      { action: "upsert", customerId: "11", marketKey: MARKET, productId: "101" },
      { action: "add", marketKey: MARKET, productId: "101" },
      addOp({ savedAt: "not-a-date" }),
      addOp({ savedAt: "2099-01-01T00:00:00Z" }),
      addOp({ savedAt: "" }),
      addOp({ savedAt: null }),
      addOp({ productId: "gid://shopify/Customer/101" }),
    ];
    for (const operation of cases) {
      const response = await handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [operation] }),
        mock.deps,
      );
      expect(response.status).toBe(400);
      const body = (await response.json()) as { position?: number };
      expect(body.position).toBe(1);
    }
    expect(mock.batches.size).toBe(0);
    expect(mock.writes).toHaveLength(0);
  });
});

describe("validate-only, audit, restart, retention and interplay", () => {
  it("AC-21 AC-22 records validate-only predictions and never stores credentials", async () => {
    const mock = mockImportAdmin();
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      validateOnly: true,
      operations: [addOp()],
    });
    expect(batch?.validateOnly).toBe(true);
    expect(batch?.results[0]?.outcome).toBe("added");
    expect(batch?.caller).toBe(CALLER);
    expect(batch?.shop).toBe(SHOP);
    expect(batch?.createdAt).toBeTruthy();
    expect(stored(mock)).toHaveLength(0);
    expect(JSON.stringify([...mock.batches.values()])).not.toContain(SECRET);
  });

  it("AC-33 hides another caller's batch", async () => {
    const mock = mockImportAdmin();
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    const { id } = (await submitted.json()) as { id: string };
    const other = await handleImportRead(
      readRequest(id, { token: "other-secret" }),
      id,
      mock.deps,
    );
    expect(other.status).toBe(404);
    const owner = await handleImportRead(readRequest(id), id, mock.deps);
    expect(owner.status).toBe(200);
  });

  it("AC-32 resumes an interrupted batch", async () => {
    const mock = mockImportAdmin();
    setImportInterruptAfterGroupsForTests(0);
    const submitted = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [addOp(), addOp({ customerId: "22" })],
      }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    setImportInterruptAfterGroupsForTests(null);
    const read = await handleImportRead(readRequest(id), id, mock.deps);
    const batch = (await read.json()) as { status: string; results: unknown[] };
    expect(batch.status).toBe("complete");
    expect(batch.results).toHaveLength(2);
  });

  it("AC-34 sweeps records older than the retention setting", async () => {
    const mock = mockImportAdmin({
      settings: {
        savedItemsLimit: 250,
        importBatchRetentionDays: 90,
      },
    });
    const first = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      mock.deps,
    );
    const { id } = (await first.json()) as { id: string };
    const record = mock.batches.get(id)!;
    record.fields.created_at = "2020-01-01T00:00:00.000Z";
    await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      mock.deps,
    );
    expect(mock.batches.has(id)).toBe(false);
    expect(mock.versions.has(`${id}_s`)).toBe(false);
  });

  it("AC-23 backs off under throttle and still lets a shopper save", async () => {
    const waits: number[] = [];
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
    });
    const mock = mockImportAdmin({ throttle: true });
    const importing = submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp()],
    });
    await addItem(mock.admin, "22", MARKET, {
      p: "102",
      v: null,
      t: "2026-12-23T00:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: null,
    });
    await importing;
    expect(waits.length).toBeGreaterThan(0);
    expect(stored(mock, "22").some((item) => item.p === "102")).toBe(true);
  });

  it("AC-24 keeps an imported item until 180 days after import", async () => {
    const mock = mockImportAdmin({
      settings: {
        savedItemsLimit: 250,
        retentionDays: 180,
        expiryEnabled: true,
        importBatchRetentionDays: 90,
      },
    });
    await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp({ savedAt: "2024-01-01T00:00:00Z" })],
    });
    const imported = stored(mock)[0]!;
    expect(imported.i).toBeTruthy();
    const importedAt = Date.parse(imported.i!);
    const download = async () =>
      [
        JSON.stringify({ id: "gid://shopify/Customer/11" }),
        JSON.stringify({
          key: `list_${MARKET}`,
          value: JSON.stringify(stored(mock)),
          compareDigest: "d-11",
          __parentId: "gid://shopify/Customer/11",
        }),
      ].join("\n");
    const kept = await runExpiry({
      shop: SHOP,
      admin: mock.admin,
      actor: "scheduler",
      nowMs: importedAt + 179 * 86400000,
      download,
    });
    expect(kept).toMatchObject({ itemsRemoved: 0 });
    expect(stored(mock)).toHaveLength(1);
    resetExpiryLocksForTests();
    const expired = await runExpiry({
      shop: SHOP,
      admin: mock.admin,
      actor: "scheduler",
      nowMs: importedAt + 181 * 86400000,
      download,
    });
    expect(expired).toMatchObject({ itemsRemoved: 1 });
    expect(stored(mock)).toHaveLength(0);
  });

  it("AC-25 imports into a switched-off market", async () => {
    const mock = mockImportAdmin({
      settings: {
        savedItemsLimit: 250,
        markets: { [MARKET]: { enabled: false } },
      },
    });
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp()],
    });
    expect(batch?.results[0]?.outcome).toBe("added");
    expect(stored(mock)).toHaveLength(1);

    const engine = new Liquid({ strictVariables: false });
    engine.registerFilter("t", (key: string) =>
      key === "saved_page_market_off"
        ? "Saved items isn't available here."
        : key,
    );
    const pageLiquid = readFileSync(
      join(root, "extensions/saved-items/blocks/saved-items-page.liquid"),
      "utf8",
    ).replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, "");
    const context = (enabled: boolean) => ({
      shop: {
        metafields: {
          $app: {
            settings: {
              value: { markets: { [MARKET]: { enabled } } },
            },
          },
        },
      },
      localization: {
        market: {
          metafields: { $app: { saved_items_key: { value: MARKET } } },
        },
        country: { iso_code: "GB" },
        language: { iso_code: "en" },
      },
      customer: { id: 11 },
      routes: { root_url: "/" },
      request: { locale: { iso_code: "en" } },
      block: { settings: {} },
    });
    const off = await engine.parseAndRender(pageLiquid, context(false));
    expect(off).toContain("Saved items isn't available here.");
    expect(off).not.toContain("data-saved-items-page-list");
    const on = await engine.parseAndRender(pageLiquid, context(true));
    expect(on).toContain("data-saved-items-page-list");
    expect(on).not.toContain("Saved items isn't available here.");
  });
});

describe("import fix round 1", () => {
  it("does not replay a delete after the list write commits", async () => {
    const mock = mockImportAdmin({
      lists: {
        [`11:${MARKET}`]: [
          {
            p: "101",
            v: "201",
            t: "2026-01-01T00:00:00.000Z",
            i: null,
            s: "storefront",
            w: "pdp",
            pr: null,
          },
        ],
      },
    });
    setImportInterruptAfterWriteForTests(true);
    const submitted = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [
          {
            action: "delete",
            customerId: "11",
            marketKey: MARKET,
            productId: "101",
          },
        ],
      }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    expect(stored(mock)).toHaveLength(0);
    await addItem(mock.admin, "11", MARKET, {
      p: "101",
      v: "201",
      t: "2026-12-23T12:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: null,
    });
    setImportInterruptAfterWriteForTests(false);
    const read = await handleImportRead(readRequest(id), id, mock.deps);
    const batch = (await read.json()) as {
      status: string;
      results: Array<{ outcome: string }>;
    };
    expect(batch.status).toBe("failed");
    expect(batch.results[0]?.outcome).toBe("not processed");
    expect(stored(mock).some((item) => item.p === "101")).toBe(true);
  });

  it("keeps an added outcome when recovery cannot replay the group", async () => {
    const mock = mockImportAdmin();
    setImportInterruptAfterWriteForTests(true);
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    expect(stored(mock)).toHaveLength(1);
    setImportInterruptAfterWriteForTests(false);
    const read = await handleImportRead(readRequest(id), id, mock.deps);
    const batch = (await read.json()) as {
      status: string;
      results: Array<{ outcome: string }>;
    };
    expect(batch.status).toBe("failed");
    expect(batch.results[0]?.outcome).toBe("not processed");
    expect(stored(mock)).toHaveLength(1);
  });

  it("lists unfinished operations when recovery fails", async () => {
    const mock = mockImportAdmin();
    setImportInterruptAfterGroupsForTests(1);
    const submitted = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [addOp(), addOp({ customerId: "22" })],
      }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    setImportInterruptAfterGroupsForTests(0);
    const read = await handleImportRead(readRequest(id), id, mock.deps);
    const batch = (await read.json()) as {
      status: string;
      results: Array<{ index: number; outcome: string }>;
    };
    expect(batch.status).toBe("failed");
    expect(batch.results).toHaveLength(2);
    expect(batch.results[0]?.outcome).toBe("added");
    expect(batch.results[1]?.outcome).toBe("not processed");
  });

  it("refuses a Customer GID in productId and writes nothing", async () => {
    const mock = mockImportAdmin({
      lists: {
        [`11:${MARKET}`]: [
          {
            p: "101",
            v: null,
            t: "2026-01-01T00:00:00.000Z",
            i: null,
            s: "storefront",
            w: "pdp",
            pr: null,
          },
        ],
      },
    });
    const response = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [
          {
            action: "delete",
            customerId: "11",
            marketKey: MARKET,
            productId: "gid://shopify/Customer/101",
          },
        ],
      }),
      mock.deps,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { position?: number }).position).toBe(1);
    expect(stored(mock)).toHaveLength(1);
    expect(mock.batches.size).toBe(0);
  });

  it("refuses validateOnly \"true\" and writes nothing", async () => {
    const mock = mockImportAdmin();
    const response = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        validateOnly: "true",
        operations: [addOp()],
      }),
      mock.deps,
    );
    expect(response.status).toBe(400);
    expect(mock.batches.size).toBe(0);
    expect(stored(mock)).toHaveLength(0);
  });

  it("refuses an empty savedAt at the named position", async () => {
    const mock = mockImportAdmin();
    const response = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [addOp(), addOp({ productId: "102", savedAt: "" })],
      }),
      mock.deps,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { position?: number }).position).toBe(2);
    expect(mock.batches.size).toBe(0);
    expect(mock.writes).toHaveLength(0);
  });

  it("waits after a low-reserve definition read before the next Admin call", async () => {
    const events: string[] = [];
    setThrottleSleepForTests(async (ms) => {
      events.push(`wait:${ms}`);
    });
    const mock = mockImportAdmin({
      lowReserveOn: "ImportBatchDefinition",
      events,
    });
    await submitAndRead(mock, { shop: SHOP, operations: [addOp()] });
    const first = events.indexOf("definition-read");
    const wait = events.indexOf(`wait:${RESERVE_WAIT_MS}`);
    const next = events.findIndex(
      (entry, index) => index > first && entry !== `wait:${RESERVE_WAIT_MS}` && !entry.startsWith("wait:"),
    );
    expect(first).toBeGreaterThanOrEqual(0);
    expect(wait).toBeGreaterThan(first);
    expect(next).toBeGreaterThan(wait);
  });

  it("retries a thrown GraphQL throttle from the client error body", async () => {
    const waits: number[] = [];
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
    });
    const mock = mockImportAdmin({ throttle: true, throwThrottleOnce: true });
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp()],
    });
    expect(batch?.results[0]?.outcome).toBe("added");
    expect(waits.length).toBeGreaterThan(0);
  });

  it("refuses a market key beyond the app's bound", async () => {
    const mock = mockImportAdmin();
    const response = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [addOp({ marketKey: "x".repeat(300) })],
      }),
      mock.deps,
    );
    expect(response.status).toBe(400);
    expect(mock.batches.size).toBe(0);
  });

  it("returns one result per accepted operation for a 1,000-item unknown-market batch", async () => {
    const mock = mockImportAdmin();
    const operations = Array.from({ length: 1000 }, () =>
      addOp({ marketKey: "no-such-market" }),
    );
    const { batch } = await submitAndRead(mock, { shop: SHOP, operations });
    expect(batch?.status).toBe("complete");
    expect(batch?.results).toHaveLength(1000);
    expect(batch?.results.every((row) => row.reason === "unknown market")).toBe(
      true,
    );
  });

  it("recovers only the batch a GET reads and lets a new POST return promptly", async () => {
    const mock = mockImportAdmin();
    setImportInterruptAfterGroupsForTests(0);
    const first = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    const second = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [addOp({ customerId: "22" })],
      }),
      { ...mock.deps, processInline: false },
    );
    const firstId = ((await first.json()) as { id: string }).id;
    const secondId = ((await second.json()) as { id: string }).id;
    await waitForImportIdle();
    setImportInterruptAfterGroupsForTests(null);
    const polled = await handleImportRead(readRequest(firstId), firstId, mock.deps);
    const firstBatch = (await polled.json()) as { status: string };
    expect(firstBatch.status).toBe("complete");
    expect(stored(mock, "22")).toHaveLength(0);
    expect(visibleStatus(mock, secondId)).toBe("processing");

    setImportInterruptAfterGroupsForTests(0);
    const started = Date.now();
    const posted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp({ productId: "102" })] }),
      { ...mock.deps, processInline: false },
    );
    expect(posted.status).toBe(200);
    expect(((await posted.json()) as { id?: string }).id).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(visibleStatus(mock, secondId)).toBe("processing");
  });

  it("does not fail a batch that completed while a poll read was delayed", async () => {
    let releaseWrite: () => void = () => undefined;
    let releaseRead: () => void = () => undefined;
    let writePaused = false;
    let readCaptured = false;
    const mock = mockImportAdmin({
      pauseListWrite: new Promise<void>((resolve) => {
        releaseWrite = resolve;
      }),
      onListWritePaused: () => {
        writePaused = true;
      },
      delayBatchRead: new Promise<void>((resolve) => {
        releaseRead = resolve;
      }),
      onBatchReadCaptured: () => {
        readCaptured = true;
      },
    });
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitUntil(() => writePaused);
    mock.armBatchReadDelay();
    const polling = handleImportRead(readRequest(id), id, {
      ...mock.deps,
      processInline: false,
    });
    await waitUntil(() => readCaptured);
    releaseWrite();
    await waitForImportIdle();
    expect(visibleStatus(mock, id)).toBe("complete");
    releaseRead();
    const read = await polling;
    const batch = (await read.json()) as {
      status: string;
      results: Array<{ outcome: string }>;
    };
    expect(batch.status).toBe("complete");
    expect(batch.results[0]?.outcome).toBe("added");
    expect(visibleStatus(mock, id)).toBe("complete");
    expect(visibleResults(mock, id)[0]?.outcome).toBe("added");
    expect(stored(mock)).toHaveLength(1);
  });

  it("does not recover another caller's interrupted batch", async () => {
    const mock = mockImportAdmin();
    setImportInterruptAfterGroupsForTests(0);
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    setImportInterruptAfterGroupsForTests(null);
    expect(visibleStatus(mock, id)).toBe("processing");
    expect(stored(mock)).toHaveLength(0);
    const other = await handleImportRead(
      readRequest(id, { token: "other-secret" }),
      id,
      mock.deps,
    );
    expect(other.status).toBe(404);
    expect(visibleStatus(mock, id)).toBe("processing");
    expect(stored(mock)).toHaveLength(0);
  });

  it("refuses a present null savedAt at the named position", async () => {
    const mock = mockImportAdmin();
    const response = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [addOp(), addOp({ customerId: "22", savedAt: null })],
      }),
      mock.deps,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { position?: number }).position).toBe(2);
    expect(mock.batches.size).toBe(0);
    expect(mock.writes).toHaveLength(0);
  });

  it("accepts a null variantId as a product-only item", async () => {
    const mock = mockImportAdmin();
    const { batch } = await submitAndRead(mock, {
      shop: SHOP,
      operations: [addOp({ variantId: null })],
    });
    expect(batch?.results[0]?.outcome).toBe("added");
    expect(stored(mock)[0]?.v).toBeNull();
  });

  it("does not fail a completed batch when a second owner poll finishes during the fail wait", async () => {
    let releasePause: () => void = () => undefined;
    let paused = false;
    setThrottleSleepForTests(async (ms) => {
      if (ms === RESERVE_WAIT_MS && !paused) {
        paused = true;
        await new Promise<void>((resolve) => {
          releasePause = resolve;
        });
      }
    });
    const mock = mockImportAdmin({
      lowReserveOnBatchRead: 5,
    });
    setImportInterruptAfterGroupsForTests(0);
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    setImportInterruptAfterGroupsForTests(null);
    expect(visibleStatus(mock, id)).toBe("processing");
    expect(stored(mock)).toHaveLength(0);
    mock.resetBatchReadCount();
    mock.armMarketsThrow();

    const polling = handleImportRead(readRequest(id), id, {
      ...mock.deps,
      processInline: false,
    });
    await waitUntil(() => paused);

    const second = await handleImportRead(readRequest(id), id, {
      ...mock.deps,
      processInline: false,
    });
    const completed = (await second.json()) as {
      status: string;
      results: Array<{ outcome: string }>;
    };
    expect(completed.status).toBe("complete");
    expect(completed.results[0]?.outcome).toBe("added");
    expect(visibleStatus(mock, id)).toBe("complete");
    expect(visibleResults(mock, id)[0]?.outcome).toBe("added");
    expect(stored(mock)).toHaveLength(1);

    releasePause();
    const first = await polling;
    const batch = (await first.json()) as {
      status: string;
      results: Array<{ outcome: string }>;
    };
    expect(batch.status).toBe("complete");
    expect(batch.results[0]?.outcome).toBe("added");
    expect(visibleStatus(mock, id)).toBe("complete");
    expect(visibleResults(mock, id)[0]?.outcome).toBe("added");
    expect(stored(mock)).toHaveLength(1);
  });

  it("does not let a paused fail write rewind a batch another poll completed", async () => {
    let releasePause: () => void = () => undefined;
    let paused = false;
    const mock = mockImportAdmin({
      pauseVersionWrite: new Promise<void>((resolve) => {
        releasePause = resolve;
      }),
      onVersionWritePaused: () => {
        paused = true;
      },
      pauseVersionWhen: (fields) =>
        fields.some((field) => field.key.endsWith("_s") && field.value === "failed"),
    });
    setImportInterruptAfterGroupsForTests(0);
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    setImportInterruptAfterGroupsForTests(null);
    mock.armMarketsThrow();

    const polling = handleImportRead(readRequest(id), id, {
      ...mock.deps,
      processInline: false,
    });
    await waitUntil(() => paused);
    expect(visibleStatus(mock, id)).toBe("failed");

    const second = await handleImportRead(readRequest(id), id, {
      ...mock.deps,
      processInline: false,
    });
    const seen = (await second.json()) as { status: string };
    expect(seen.status).toBe("failed");

    releasePause();
    const first = await polling;
    const batch = (await first.json()) as {
      status: string;
      results: Array<{ outcome: string }>;
    };
    expect(batch.status).toBe("failed");
    expect(visibleStatus(mock, id)).toBe("failed");
    expect(batch.results[0]?.outcome).toBe("not processed");
  });

  it("does not rewind a completed batch after a pause on the marker, checkpoint or completion write", async () => {
    for (const stage of ["marker", "checkpoint", "complete"] as const) {
      resetImportWorkersForTests();
      let releasePause: () => void = () => undefined;
      let paused = false;
      const mock = mockImportAdmin({
        pauseVersionWrite: new Promise<void>((resolve) => {
          releasePause = resolve;
        }),
        onVersionWritePaused: () => {
          paused = true;
        },
        pauseVersionWhen: (fields) => {
          const status = fields.find((field) => field.key.endsWith("_s"))?.value;
          const progress = JSON.parse(
            fields.find((field) => field.key.endsWith("_p"))?.value ?? "{}",
          ) as { writingGroup?: string | null; completedGroups?: string[] };
          const results = JSON.parse(
            fields.find((field) => field.key.endsWith("_r"))?.value ?? "[]",
          ) as unknown[];
          if (stage === "marker") return Boolean(progress.writingGroup);
          if (stage === "checkpoint") {
            return (
              status === "processing" &&
              !progress.writingGroup &&
              (progress.completedGroups?.length ?? 0) > 0 &&
              results.length > 0
            );
          }
          return status === "complete";
        },
      });
      const submitted = await handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [addOp()] }),
        { ...mock.deps, processInline: false },
      );
      const { id } = (await submitted.json()) as { id: string };
      await waitUntil(() => paused);

      // A second worker instance does not share this process's running set.
      resetImportWorkersForTests();
      if (stage === "complete") mock.armMarketsThrow();
      const second = await handleImportRead(readRequest(id), id, mock.deps);
      const during = (await second.json()) as {
        status: string;
        results: Array<{ outcome: string }>;
      };
      const persistedDuring = visibleStatus(mock, id);
      releasePause();
      await waitForImportIdle();
      const after = await handleImportRead(readRequest(id), id, mock.deps);
      const batch = (await after.json()) as {
        status: string;
        results: Array<{ outcome: string }>;
      };
      expect(batch.status).toBe(during.status);
      expect(visibleStatus(mock, id)).toBe(persistedDuring);
      if (stage === "marker") {
        expect(during.status).toBe("failed");
        expect(batch.results[0]?.outcome).toBe("not processed");
      } else {
        expect(during.status).toBe("complete");
        expect(batch.results[0]?.outcome).toBe("added");
        expect(visibleResults(mock, id)[0]?.outcome).toBe("added");
      }
    }
  });

  it("does not strand a processing batch when the first version write fails", async () => {
    const mock = mockImportAdmin({ throwVersionOnce: true });
    await expect(
      handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [addOp()] }),
        mock.deps,
      ),
    ).rejects.toThrow(/version write timed out/);
    const retry = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    expect(retry.status).toBe(200);
    await waitForImportIdle();
    const leftover = [...mock.batches.values()].filter((record) => {
      const status = visibleStatus(mock, record.handle);
      return status === "processing";
    });
    expect(leftover).toHaveLength(0);
    expect(mock.batches.size).toBe(1);
  });

  it("does not replay a retained delete after its state metafields are removed", async () => {
    let releaseDelete: () => void = () => undefined;
    let deletePaused = false;
    const mock = mockImportAdmin({
      lists: {
        [`11:${MARKET}`]: [
          {
            p: "101",
            v: "201",
            t: "2026-01-01T00:00:00.000Z",
            i: null,
            s: "storefront",
            w: "pdp",
            pr: null,
          },
        ],
      },
      settings: {
        savedItemsLimit: 250,
        importBatchRetentionDays: 90,
      },
      pauseVersionDelete: new Promise<void>((resolve) => {
        releaseDelete = resolve;
      }),
      onVersionDeletePaused: () => {
        deletePaused = true;
      },
    });
    const first = await handleImportSubmit(
      submitRequest({
        shop: SHOP,
        operations: [
          {
            action: "delete",
            customerId: "11",
            marketKey: MARKET,
            productId: "101",
          },
        ],
      }),
      mock.deps,
    );
    const { id } = (await first.json()) as { id: string };
    await waitForImportIdle();
    expect(stored(mock)).toHaveLength(0);
    await addItem(mock.admin, "11", MARKET, {
      p: "101",
      v: "201",
      t: "2026-12-23T12:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: null,
    });
    mock.batches.get(id)!.fields.created_at = "2020-01-01T00:00:00.000Z";

    const sweeping = handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      { ...mock.deps, processInline: false },
    );
    await waitUntil(() => deletePaused);
    const read = await handleImportRead(readRequest(id), id, mock.deps);
    expect(read.status).toBe(404);
    expect(stored(mock).some((item) => item.p === "101")).toBe(true);

    releaseDelete();
    await sweeping;
    await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      mock.deps,
    );
    expect(stored(mock).some((item) => item.p === "101")).toBe(true);
    expect(mock.batches.has(id)).toBe(false);
    expect([...mock.versions.keys()].filter((key) => key.startsWith(id))).toEqual(
      [],
    );
  });

  it("does not let a concurrent submission erase a completed batch", async () => {
    let releaseCreate: () => void = () => undefined;
    let createPaused = false;
    const mock = mockImportAdmin({
      pauseCreate: new Promise<void>((resolve) => {
        releaseCreate = resolve;
      }),
      onCreatePaused: () => {
        createPaused = true;
      },
    });
    const first = handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    await waitUntil(() => createPaused);
    const second = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      mock.deps,
    );
    expect(second.status).toBe(200);
    releaseCreate();
    let submitted: Response | null = null;
    try {
      submitted = await first;
    } catch {
      submitted = null;
    }
    await waitForImportIdle();
    if (submitted?.status === 200) {
      const { id } = (await submitted.json()) as { id: string };
      const read = await handleImportRead(readRequest(id), id, mock.deps);
      const batch = (await read.json()) as {
        status: string;
        results: Array<{ outcome: string }>;
      };
      expect(read.status).toBe(200);
      expect(batch.status).toBe("complete");
      expect(batch.results[0]?.outcome).toBe("added");
      expect(mock.batches.has(id)).toBe(true);
      expect(visibleStatus(mock, id)).toBe("complete");
      expect(stored(mock)).toHaveLength(1);
    } else {
      expect(stored(mock)).toHaveLength(0);
      expect(
        [...mock.batches.keys()].every((handle) => visibleStatus(mock, handle) !== "processing"),
      ).toBe(true);
    }
  });

  it("does not write a customer list after another worker fails the batch", async () => {
    let releasePause: () => void = () => undefined;
    let paused = false;
    const mock = mockImportAdmin({
      pauseVersionWrite: new Promise<void>((resolve) => {
        releasePause = resolve;
      }),
      onVersionWritePaused: () => {
        paused = true;
      },
      pauseVersionWhen: (fields) => {
        const progress = JSON.parse(
          fields.find((field) => field.key.endsWith("_p"))?.value ?? "{}",
        ) as { writingGroup?: string | null };
        return Boolean(progress.writingGroup);
      },
    });
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitUntil(() => paused);
    resetImportWorkersForTests();
    const failed = await handleImportRead(readRequest(id), id, mock.deps);
    const during = (await failed.json()) as { status: string };
    expect(during.status).toBe("failed");
    expect(stored(mock)).toHaveLength(0);
    releasePause();
    await waitForImportIdle();
    expect(stored(mock)).toHaveLength(0);
    expect(visibleStatus(mock, id)).toBe("failed");
  });

  it("adopts a batch whose first state write committed without a response", async () => {
    const mock = mockImportAdmin({
      throwVersionAfterCommitOnce: true,
      throwVersionDeleteOnce: true,
    });
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    expect(submitted.status).toBe(200);
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    const leftover = [...mock.batches.values()].filter((record) => {
      const status = visibleStatus(mock, record.handle);
      return status === "processing";
    });
    expect(leftover).toHaveLength(0);
    expect(visibleStatus(mock, id)).toBe("complete");
    expect(mock.batches.size).toBe(1);
  });

  it("does not re-read completed batches before accepting a submission", async () => {
    const mock = mockImportAdmin();
    for (let index = 0; index < 10; index += 1) {
      const created = await handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [] }),
        mock.deps,
      );
      expect(created.status).toBe(200);
    }
    await waitForImportIdle();
    const completed = [...mock.batches.keys()];
    const readsBefore = mock.batchReadHandles().length;
    mock.armLowReserveOnBatchReads();
    const waits: number[] = [];
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
    });
    const posted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    expect(posted.status).toBe(200);
    const readDuringSubmit = mock.batchReadHandles().slice(readsBefore);
    expect(readDuringSubmit.filter((handle) => completed.includes(handle))).toEqual(
      [],
    );
    expect(waits.filter((ms) => ms === RESERVE_WAIT_MS).length).toBeLessThan(10);
  });

  it("does not write a customer list after a delayed generation check", async () => {
    let releasePause: () => void = () => undefined;
    let paused = false;
    const mock = mockImportAdmin({
      pauseVersionWrite: new Promise<void>((resolve) => {
        releasePause = resolve;
      }),
      onVersionWritePaused: () => {
        paused = true;
      },
      pauseVersionWhen: (fields) => {
        const progress = JSON.parse(
          fields.find((field) => field.key.endsWith("_p"))?.value ?? "{}",
        ) as { writingGroup?: string | null };
        return Boolean(progress.writingGroup);
      },
    });
    setImportInterruptAfterGroupsForTests(0);
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      { ...mock.deps, processInline: false },
    );
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    setImportInterruptAfterGroupsForTests(null);

    resetImportWorkersForTests();
    const first = handleImportRead(readRequest(id), id, {
      ...mock.deps,
      processInline: false,
    });
    await waitUntil(() => paused);
    resetImportWorkersForTests();
    const second = await handleImportRead(readRequest(id), id, mock.deps);
    const failed = (await second.json()) as { status: string };
    expect(failed.status).toBe("failed");
    expect(stored(mock)).toHaveLength(0);
    releasePause();
    const resumed = await first;
    const batch = (await resumed.json()) as { status: string };
    expect(batch.status).toBe("failed");
    expect(stored(mock)).toHaveLength(0);
    expect(visibleStatus(mock, id)).toBe("failed");
  });

  it("does not delete a completed batch when cleanup straddles creation", async () => {
    let releaseCreate: () => void = () => undefined;
    let createPaused = false;
    let releaseClaim: () => void = () => undefined;
    let claimPaused = false;
    const mock = mockImportAdmin({
      pauseCreate: new Promise<void>((resolve) => {
        releaseCreate = resolve;
      }),
      onCreatePaused: () => {
        createPaused = true;
      },
      pauseClaim: new Promise<void>((resolve) => {
        releaseClaim = resolve;
      }),
      onClaimPaused: () => {
        claimPaused = true;
      },
    });
    const first = handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    await waitUntil(() => createPaused);
    const second = handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      { ...mock.deps, processInline: false },
    );
    await waitUntil(() => claimPaused);
    releaseCreate();
    const submitted = await first;
    expect(submitted.status).toBe(200);
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    releaseClaim();
    await second;
    const read = await handleImportRead(readRequest(id), id, mock.deps);
    const batch = (await read.json()) as {
      status: string;
      results: Array<{ outcome: string }>;
    };
    expect(read.status).toBe(200);
    expect(batch.status).toBe("complete");
    expect(batch.results[0]?.outcome).toBe("added");
    expect(mock.batches.has(id)).toBe(true);
    expect(stored(mock)).toHaveLength(1);
  });

  it("does not return an unreadable id after cleanup claims first", async () => {
    let releaseCreate: () => void = () => undefined;
    let createPaused = false;
    const mock = mockImportAdmin({
      pauseCreate: new Promise<void>((resolve) => {
        releaseCreate = resolve;
      }),
      onCreatePaused: () => {
        createPaused = true;
      },
    });
    const first = handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    await waitUntil(() => createPaused);
    const second = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      mock.deps,
    );
    expect(second.status).toBe(200);
    releaseCreate();
    await expect(first).rejects.toThrow(/version was not created|stale|timed out|not created/i);
    expect(stored(mock)).toHaveLength(0);
    const leftover = [...mock.versions.entries()].filter(
      ([key, storedVersion]) =>
        key.endsWith("_s") && storedVersion.value === "processing",
    );
    expect(leftover).toHaveLength(0);
  });

  it("returns the batch id when creating-marker deletion times out", async () => {
    const mock = mockImportAdmin({ throwMarkerDeleteTimes: 5 });
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    expect(submitted.status).toBe(200);
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    expect(visibleStatus(mock, id)).toBe("complete");
    expect(stored(mock)).toHaveLength(1);
    expect(mock.versions.has(`${id}_n`)).toBe(true);
    const readsBefore = mock.batchReadHandles().filter((handle) => handle === id)
      .length;
    for (let index = 0; index < 3; index += 1) {
      const later = await handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [] }),
        mock.deps,
      );
      expect(later.status).toBe(200);
      await waitForImportIdle();
    }
    expect(mock.versions.has(`${id}_n`)).toBe(false);
    expect(
      mock.batchReadHandles().filter((handle) => handle === id).length,
    ).toBe(readsBefore);
  });

  it("adopts a committed batch after a lost state response and marker timeout", async () => {
    const mock = mockImportAdmin({
      throwVersionAfterCommitOnce: true,
      throwMarkerDeleteTimes: 5,
    });
    const submitted = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    expect(submitted.status).toBe(200);
    const { id } = (await submitted.json()) as { id: string };
    await waitForImportIdle();
    expect(visibleStatus(mock, id)).toBe("complete");
    const leftover = [...mock.batches.values()].filter((record) => {
      const status = visibleStatus(mock, record.handle);
      return status === "processing";
    });
    expect(leftover).toHaveLength(0);
    expect(mock.versions.has(`${id}_n`)).toBe(true);
    const readsBefore = mock.batchReadHandles().filter((handle) => handle === id)
      .length;
    for (let index = 0; index < 3; index += 1) {
      const later = await handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [] }),
        mock.deps,
      );
      expect(later.status).toBe(200);
      await waitForImportIdle();
    }
    expect(mock.versions.has(`${id}_n`)).toBe(false);
    expect(
      mock.batchReadHandles().filter((handle) => handle === id).length,
    ).toBe(readsBefore);
  });

  it("does not strand expired metafields when retention overlaps a delayed sweep", async () => {
    const mock = mockImportAdmin({
      throwVersionDeleteOnce: true,
      settings: {
        savedItemsLimit: 250,
        importBatchRetentionDays: 90,
      },
    });
    const first = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    const { id } = (await first.json()) as { id: string };
    await waitForImportIdle();
    const boundary = Date.now() - 90 * 24 * 60 * 60 * 1000 + 1800;
    mock.batches.get(id)!.fields.created_at = new Date(boundary).toISOString();

    let paused = false;
    let releasePause: () => void = () => undefined;
    setThrottleSleepForTests(async (ms) => {
      if (ms === RESERVE_WAIT_MS && !paused) {
        paused = true;
        await new Promise<void>((resolve) => {
          releasePause = resolve;
        });
      }
    });
    mock.armLowReserveOnImportBatches(2);
    const delayed = handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      { ...mock.deps, processInline: false },
    );
    await waitUntil(() => paused);
    mock.armLowReserveOnImportBatches(0);
    await new Promise((resolve) => setTimeout(resolve, 2400));
    await expect(
      handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [] }),
        mock.deps,
      ),
    ).rejects.toThrow(/version delete timed out/);
    expect(mock.batches.has(id)).toBe(true);
    expect(mock.versions.get(`${id}_x`)?.value).toBe("deleting");

    releasePause();
    await delayed;
    await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      mock.deps,
    );
    await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      mock.deps,
    );
    expect(mock.batches.has(id)).toBe(false);
    expect([...mock.versions.keys()].filter((key) => key.startsWith(id))).toEqual(
      [],
    );
  }, 15000);

  it("retries retention deletion until the version metafields are gone", async () => {
    const mock = mockImportAdmin({
      throwVersionDeleteOnce: true,
      settings: {
        savedItemsLimit: 250,
        importBatchRetentionDays: 90,
      },
    });
    const first = await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [addOp()] }),
      mock.deps,
    );
    const { id } = (await first.json()) as { id: string };
    mock.batches.get(id)!.fields.created_at = "2020-01-01T00:00:00.000Z";
    await expect(
      handleImportSubmit(
        submitRequest({ shop: SHOP, operations: [] }),
        mock.deps,
      ),
    ).rejects.toThrow(/version delete timed out/);
    expect(mock.versions.has(`${id}_s`)).toBe(true);
    await handleImportSubmit(
      submitRequest({ shop: SHOP, operations: [] }),
      mock.deps,
    );
    expect(mock.batches.has(id)).toBe(false);
    expect(mock.versions.has(`${id}_s`)).toBe(false);
    expect(mock.versions.has(`${id}_p`)).toBe(false);
  });

  it("AC-3 refuses a storefront request to the import routes", async () => {
    const posted = await importSubmitAction({
      request: new Request("https://app.example/internal/import/batches", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ shop: SHOP, operations: [addOp()] }),
      }),
      params: {},
      context: {},
    } as never);
    expect(posted.status).toBe(401);
    const read = await importReadLoader({
      request: new Request("https://app.example/internal/import/batches/x", {
        method: "GET",
      }),
      params: { id: "x" },
      context: {},
    } as never);
    expect(read.status).toBe(401);
  });

  it("AC-12 logs the real Admin API error when import processing is refused", async () => {
    const lines: string[] = [];
    const original = console.error;
    console.error = ((line: unknown) => {
      lines.push(String(line));
    }) as typeof console.error;
    try {
      const admin: AdminGraphqlClient = {
        async graphql() {
          return Response.json({
            errors: [
              {
                message: "Access denied for customer field.",
                extensions: { code: "ACCESS_DENIED" },
              },
            ],
            extensions: {
              cost: {
                throttleStatus: {
                  maximumAvailable: 4000,
                  currentlyAvailable: 3900,
                  restoreRate: 200,
                },
              },
            },
          });
        },
      };
      await expect(processImportBatch(admin, "imp-denied")).rejects.toThrow(
        "Access denied for customer field.",
      );
      expect(
        lines.some((line) => line.includes("Access denied for customer field.")),
      ).toBe(true);
      expect(lines.some((line) => line.includes("Admin API stayed throttled"))).toBe(
        false,
      );
    } finally {
      console.error = original;
    }
  });
});
