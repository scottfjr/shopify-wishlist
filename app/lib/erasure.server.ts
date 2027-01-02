import { adminJson, type AdminGraphqlClient } from "./admin";
import { readBackInStockState } from "./back-in-stock-state.server";
import {
  adminJsonWithCost,
  waitForReserve,
  type AdminCostPayload,
  type ThrottleStatus,
} from "./admin-cost.server";
import {
  claimOutboxEntry,
  deleteOutboxEntryConfirmed,
  readErasureOwnership,
  transitionErasureClaimToDeleting,
  waitForErasureOwnershipPauseForTests,
  waitForErasureClaimPauseForTests,
  listOutboxIdentities,
  listOutboxEntries,
} from "./klaviyo-outbox.server";
import { logError, logInfo } from "./log.server";
import {
  DATA_REQUEST_TYPE,
  ERASURE_JOB_TYPE,
  REDACTED_MARKER,
  deidentifyDataRequests,
  deleteMetaobjectsOfType,
  listDataRequests,
  listErasureJobs,
  updateErasureJob,
  type ErasureJobRecord,
} from "./privacy-records.server";
import { lookupCustomerIdByEmail } from "./customer-lookup.server";
import {
  deleteAllErasureTombstones,
  markErasureTombstoneCompleted,
  sweepExpiredErasureTombstones,
  writeErasureTombstone,
} from "./erasure-tombstone.server";
import { customerGid } from "./saved-items.server";
import {
  deleteImportBatch,
  listImportBatches,
  readImportBatch,
  rewriteImportOperations,
  writeImportBatchProgress,
  type ImportBatchRecord,
} from "./import-records.server";

const CUSTOMER_METAFIELDS = `#graphql
  query CustomerAppMetafields($id: ID!, $cursor: String) {
    customer(id: $id) {
      id
      metafields(first: 50, after: $cursor, namespace: "$app") {
        pageInfo { hasNextPage endCursor }
        nodes { namespace key }
      }
    }
  }
`;

const DELETE_METAFIELDS = `#graphql
  mutation DeleteCustomerAppMetafields($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
      deletedMetafields { key }
      userErrors { message }
    }
  }
`;

const SHOP_ID = `#graphql
  query ErasureShopId { shop { id } }
`;

const DELETE_SHOP_METAFIELD = `#graphql
  mutation DeleteShopMetafield($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
      userErrors { message }
    }
  }
`;

const LIST_SHOP_METAFIELDS = `#graphql
  query ShopAppMetafields($cursor: String) {
    shop {
      id
      metafields(first: 50, after: $cursor, namespace: "$app") {
        pageInfo { hasNextPage endCursor }
        nodes { key }
      }
    }
  }
`;

const drainLocks = new Set<string>();
const reservedAdmins = new WeakSet<AdminGraphqlClient>();

export function erasureDrainInProgress(shop: string): boolean {
  return drainLocks.has(shop);
}

export function resetErasureLocksForTests(): void {
  drainLocks.clear();
}

function reservedAdmin(admin: AdminGraphqlClient): AdminGraphqlClient {
  if (reservedAdmins.has(admin)) return admin;
  const wrapped: AdminGraphqlClient = {
    async graphql(query, options) {
      const response = await admin.graphql(query, options);
      try {
        const payload = (await response.clone().json()) as {
          extensions?: {
            cost?: {
              throttleStatus?: {
                maximumAvailable?: number;
                currentlyAvailable?: number;
                restoreRate?: number;
              };
            };
          };
        };
        const throttle = payload.extensions?.cost?.throttleStatus;
        if (
          throttle &&
          typeof throttle.maximumAvailable === "number" &&
          typeof throttle.currentlyAvailable === "number" &&
          typeof throttle.restoreRate === "number"
        ) {
          const status: ThrottleStatus = {
            maximumAvailable: throttle.maximumAvailable,
            currentlyAvailable: throttle.currentlyAvailable,
            restoreRate: throttle.restoreRate,
          };
          await waitForReserve(status);
        }
      } catch {
        // A non-JSON body is left for the original caller to handle.
      }
      return response;
    },
  };
  reservedAdmins.add(wrapped);
  return wrapped;
}

async function waitUnlessReserved(
  admin: AdminGraphqlClient,
  status: ThrottleStatus | null,
): Promise<void> {
  if (reservedAdmins.has(admin)) return;
  await waitForReserve(status);
}

async function listCustomerAppMetafields(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<Array<{ namespace: string; key: string }> | "missing"> {
  const fields: Array<{ namespace: string; key: string }> = [];
  let cursor: string | null = null;
  for (;;) {
    const result: AdminCostPayload<{
      customer: {
        id: string;
        metafields: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ namespace: string; key: string }>;
        };
      } | null;
    }> = await adminJsonWithCost(admin, CUSTOMER_METAFIELDS, {
      id: customerGid(customerId),
      cursor,
    });
    await waitUnlessReserved(admin, result.throttleStatus);
    if (!result.data.customer) return "missing";
    fields.push(...result.data.customer.metafields.nodes);
    if (!result.data.customer.metafields.pageInfo.hasNextPage) break;
    cursor = result.data.customer.metafields.pageInfo.endCursor;
  }
  return fields;
}

export async function customerDataCategories(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<string[]> {
  const categories = new Set<string>();
  const metafields = await listCustomerAppMetafields(admin, customerId);
  if (metafields !== "missing") {
    if (metafields.some((field) => field.key.startsWith("list_"))) {
      categories.add("saved lists");
    }
    if (metafields.some((field) => field.key === "back_in_stock")) {
      try {
        const state = await readBackInStockState(admin, customerId);
        if (state.status === "damaged") {
          categories.add("back-in-stock alerts: damaged");
        } else if (state.status === "absent") {
          categories.add("back-in-stock alerts: never set");
        } else {
          const markets = Object.keys(state.document.markets).sort();
          if (!markets.length) {
            categories.add("back-in-stock alerts: never set");
          }
          for (const marketKey of markets) {
            const market = state.document.markets[marketKey]!;
            categories.add(
              `back-in-stock alerts ${marketKey}: ${market.alerts ? "on" : "off"}`,
            );
            categories.add(
              `back-in-stock subscriptions ${marketKey}: ${market.subscriptions.length}`,
            );
          }
        }
      } catch (error) {
        logError("back_in_stock_data_request_failed", {
          customerId,
          error: error instanceof Error ? error.message : String(error),
        });
        categories.add("back-in-stock alerts: unreadable");
      }
    }
  }
  const listed = await listImportBatches(admin);
  for (const listedBatch of listed) {
    const batch = (await readImportBatch(admin, listedBatch.handle)) ?? listedBatch;
    if (
      batch.operations.some((operation) => operation.customerId === customerId) ||
      batch.results.some((result) => result.customerId === customerId)
    ) {
      categories.add("import batch records");
      break;
    }
  }
  const outbox = await listOutboxEntries(admin);
  if (outbox.some((entry) => entry.customerId === customerId)) {
    categories.add("Klaviyo outbox entries");
  }
  const requests = await listDataRequests(admin);
  if (requests.some((request) => request.customerId === customerId)) {
    categories.add("data request records");
  }
  return [...categories];
}

async function deleteCustomerMetafields(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<void> {
  const metafields = await listCustomerAppMetafields(admin, customerId);
  if (metafields === "missing" || metafields.length === 0) return;
  const ownerId = customerGid(customerId);
  for (let index = 0; index < metafields.length; index += 25) {
    const batch = metafields.slice(index, index + 25);
    const deleted = await adminJsonWithCost<{
      metafieldsDelete: { userErrors: Array<{ message: string }> };
    }>(admin, DELETE_METAFIELDS, {
      metafields: batch.map((field) => ({
        ownerId,
        namespace: "$app",
        key: field.key,
      })),
    });
    await waitUnlessReserved(admin, deleted.throttleStatus);
    if (deleted.data.metafieldsDelete.userErrors.length) {
      throw new Error(
        deleted.data.metafieldsDelete.userErrors
          .map((error) => error.message)
          .join("; "),
      );
    }
  }
}

async function deleteCustomerOutbox(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<void> {
  const entries = await listOutboxIdentities(admin);
  let held = false;
  for (const entry of entries) {
    if (entry.customerId !== customerId) continue;
    const claimed = await claimOutboxEntry(admin, entry.handle, "erasure");
    if (claimed.outcome === "gone") continue;
    if (claimed.outcome === "held") {
      held = true;
      continue;
    }
    await waitForErasureClaimPauseForTests();
    const ownership = await readErasureOwnership(admin, entry.handle);
    if (!ownership.held) {
      held = true;
      continue;
    }
    await waitForErasureOwnershipPauseForTests();
    if (!(await transitionErasureClaimToDeleting(admin, entry.handle, ownership))) {
      held = true;
      continue;
    }
    await deleteOutboxEntryConfirmed(admin, entry);
  }
  if (held) {
    throw new Error("outbox delete was not confirmed");
  }
  const shop = await adminJson<{ shop: { id: string } }>(admin, SHOP_ID);
  const deleted = await adminJson<{
    metafieldsDelete: { userErrors: Array<{ message: string }> };
  }>(admin, DELETE_SHOP_METAFIELD, {
    metafields: [
      {
        ownerId: shop.shop.id,
        namespace: "$app",
        key: `klaviyo_qseq_${customerId}`.slice(0, 64),
      },
    ],
  });
  if (deleted.metafieldsDelete.userErrors.length) {
    throw new Error(
      deleted.metafieldsDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
}

function redactId(value: string | null, customerId: string): string | null {
  return value === customerId ? REDACTED_MARKER : value;
}

function redactGroupKey(key: string, customerId: string): string {
  const prefix = `${customerId}:`;
  return key.startsWith(prefix)
    ? `${REDACTED_MARKER}:${key.slice(prefix.length)}`
    : key;
}

function progressNamesCustomer(
  batch: ImportBatchRecord,
  customerId: string,
): boolean {
  const prefix = `${customerId}:`;
  return (
    batch.progress.completedGroups.some((key) => key.startsWith(prefix)) ||
    Boolean(batch.progress.writingGroup?.startsWith(prefix))
  );
}

async function redactImportBatches(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<void> {
  const listed = await listImportBatches(admin);
  for (const listedBatch of listed) {
    const batch = (await readImportBatch(admin, listedBatch.handle)) ?? listedBatch;
    const operationsChanged = batch.operations.some(
      (operation) => operation.customerId === customerId,
    );
    const resultsChanged = batch.results.some(
      (result) => result.customerId === customerId,
    );
    const progressChanged = progressNamesCustomer(batch, customerId);
    if (!operationsChanged && !resultsChanged && !progressChanged) continue;
    if (operationsChanged) {
      await rewriteImportOperations(
        admin,
        batch,
        batch.operations.map((operation) => ({
          ...operation,
          customerId:
            operation.customerId === customerId
              ? REDACTED_MARKER
              : operation.customerId,
        })),
      );
    }
    if (resultsChanged || progressChanged) {
      const next: ImportBatchRecord = {
        ...batch,
        results: batch.results.map((result) => ({
          ...result,
          customerId: redactId(result.customerId, customerId),
        })),
        progress: {
          ...batch.progress,
          completedGroups: batch.progress.completedGroups.map((key) =>
            redactGroupKey(key, customerId),
          ),
          writingGroup: batch.progress.writingGroup
            ? redactGroupKey(batch.progress.writingGroup, customerId)
            : null,
        },
      };
      const written = await writeImportBatchProgress(admin, next);
      if (written === "stale") {
        throw new Error("import batch redact was stale");
      }
    }
  }
}

export async function eraseCustomer(
  admin: AdminGraphqlClient,
  customerId: string,
  email?: string | null,
): Promise<void> {
  const reserved = reservedAdmin(admin);
  await deleteCustomerMetafields(reserved, customerId);
  await deleteCustomerOutbox(reserved, customerId);
  await redactImportBatches(reserved, customerId);
  await deidentifyDataRequests(reserved, customerId, email);
  const remaining = await listOutboxIdentities(reserved);
  if (remaining.some((entry) => entry.customerId === customerId)) {
    throw new Error("outbox delete was not confirmed");
  }
}

async function resolveJobCustomer(
  admin: AdminGraphqlClient,
  job: ErasureJobRecord,
): Promise<
  | { status: "ready"; customerId: string }
  | { status: "not_determinable" }
  | { status: "lookup_failed" }
> {
  if (job.customerId && job.customerId !== REDACTED_MARKER) {
    return { status: "ready", customerId: job.customerId };
  }
  if (!job.email) return { status: "not_determinable" };
  const lookup = await lookupCustomerIdByEmail(admin, job.email);
  if (lookup.match === "email_unique") {
    return { status: "ready", customerId: lookup.customerId };
  }
  if (lookup.match === "lookup_failed") return { status: "lookup_failed" };
  return { status: "not_determinable" };
}

export async function processErasureJobs(
  admin: AdminGraphqlClient,
  shop: string,
): Promise<{ processed: number }> {
  if (drainLocks.has(shop)) return { processed: 0 };
  drainLocks.add(shop);
  const reserved = reservedAdmin(admin);
  let processed = 0;
  try {
    await sweepExpiredErasureTombstones(reserved);
    const jobs = await listErasureJobs(reserved);
    for (const job of jobs) {
      if (job.status !== "pending") continue;
      const resolved = await resolveJobCustomer(reserved, job);
      try {
        if (resolved.status === "lookup_failed") {
          await updateErasureJob(reserved, job, "pending", "lookup_failed");
          continue;
        }
        if (resolved.status === "ready") {
          // Name the customer on the pending job before the tombstone write
          // so a failed tombstone still leaves the drain a customer to block.
          if (job.customerId !== resolved.customerId) {
            job.customerId = resolved.customerId;
            await updateErasureJob(reserved, job, "pending", job.lastError);
          }
          // Confirm the tombstone before any erasure work so a later-visible
          // outbox row cannot be sent if this job stays pending.
          await writeErasureTombstone(reserved, resolved.customerId);
          await eraseCustomer(reserved, resolved.customerId, job.email);
        }
        await updateErasureJob(
          reserved,
          job,
          "complete",
          resolved.status === "not_determinable" ? "not_determinable" : null,
        );
        if (resolved.status === "ready") {
          try {
            // Anchor retention only after the job is durably complete.
            await markErasureTombstoneCompleted(reserved, resolved.customerId);
          } catch (error) {
            logError("erasure_tombstone_completion_unmarked", {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        processed += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logError("erasure_job_failed", { error: message });
        await updateErasureJob(reserved, job, "pending", message);
      }
    }
    return { processed };
  } finally {
    drainLocks.delete(shop);
  }
}

let drainSchedule = 0;

export function scheduleErasureDrain(
  admin: AdminGraphqlClient,
  shop: string,
): void {
  const scheduled = drainSchedule;
  setImmediate(() => {
    if (scheduled !== drainSchedule) return;
    void processErasureJobs(admin, shop).catch((error) => {
      logError("erasure_drain_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
}

export function cancelScheduledErasureDrainForTests(): void {
  drainSchedule += 1;
  drainLocks.clear();
}

async function eraseShopOutbox(admin: AdminGraphqlClient): Promise<void> {
  const entries = await listOutboxIdentities(admin);
  for (const entry of entries) {
    await deleteOutboxEntryConfirmed(admin, entry);
  }
  const remaining = await listOutboxIdentities(admin);
  if (remaining.length) {
    throw new Error("shop outbox delete was not confirmed");
  }
}

async function eraseShopImportBatches(admin: AdminGraphqlClient): Promise<void> {
  const batches = await listImportBatches(admin);
  for (const batch of batches) {
    await deleteImportBatch(admin, batch);
  }
}

async function eraseShopQueueSequences(admin: AdminGraphqlClient): Promise<void> {
  const keys: string[] = [];
  let shopId: string | null = null;
  let cursor: string | null = null;
  for (;;) {
    const data: {
      shop: {
        id: string;
        metafields: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ key: string }>;
        };
      };
    } = await adminJson(admin, LIST_SHOP_METAFIELDS, { cursor });
    shopId = data.shop.id;
    for (const node of data.shop.metafields.nodes) {
      if (node.key.startsWith("klaviyo_qseq_")) keys.push(node.key);
    }
    if (!data.shop.metafields.pageInfo.hasNextPage) break;
    cursor = data.shop.metafields.pageInfo.endCursor;
  }
  if (!shopId || keys.length === 0) return;
  for (let index = 0; index < keys.length; index += 25) {
    const batch = keys.slice(index, index + 25);
    const deleted = await adminJson<{
      metafieldsDelete: { userErrors: Array<{ message: string }> };
    }>(admin, DELETE_SHOP_METAFIELD, {
      metafields: batch.map((key) => ({
        ownerId: shopId,
        namespace: "$app",
        key,
      })),
    });
    if (deleted.metafieldsDelete.userErrors.length) {
      throw new Error(
        deleted.metafieldsDelete.userErrors.map((error) => error.message).join("; "),
      );
    }
  }
}

export async function eraseShopStores(
  admin: AdminGraphqlClient | null,
  shop: string,
): Promise<void> {
  if (!admin) {
    logInfo("shop_redact_noop", { reason: "admin_unreachable" });
    return;
  }
  const reserved = reservedAdmin(admin);
  const steps: Array<[string, () => Promise<void>]> = [
    ["outbox", () => eraseShopOutbox(reserved)],
    ["queue_sequences", () => eraseShopQueueSequences(reserved)],
    ["import_batches", () => eraseShopImportBatches(reserved)],
    ["data_requests", () => deleteMetaobjectsOfType(reserved, DATA_REQUEST_TYPE)],
    ["erasure_jobs", () => deleteMetaobjectsOfType(reserved, ERASURE_JOB_TYPE)],
    ["erasure_tombstones", () => deleteAllErasureTombstones(reserved)],
  ];
  for (const [name, step] of steps) {
    try {
      await step();
    } catch (error) {
      logError("shop_redact_step_noop", {
        step: name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  logInfo("shop_redact_completed", { shop_present: Boolean(shop) });
}
