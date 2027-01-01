import { randomUUID } from "node:crypto";
import {
  adminJsonWithCost,
  isThrottledError,
  throttleStatusFromError,
  waitAfterThrottle,
  waitForReserve,
} from "./admin-cost.server";
import type { AdminGraphqlClient } from "./admin";
import {
  loadMarketPublications,
  rejectAddReason,
  rejectDeleteReason,
} from "./import-catalog.server";
import {
  createImportBatch,
  deleteImportBatch,
  deleteUnstartedImportBatch,
  finishClaimedImportBatch,
  listImportBatches,
  listImportBatchStateIndex,
  readImportBatch,
  releaseCreatingMarker,
  writeImportBatchProgress,
  writeImportGroupCommit,
  type ImportBatchRecord,
  type ImportItemResult,
  type ImportReason,
} from "./import-records.server";
import type { ImportOperation } from "./import-validate.server";
import { logError } from "./log.server";
import {
  FIELD_SIZE_GUARD_BYTES,
  MAX_WRITE_ATTEMPTS,
  SavedItemsError,
  ensureListDefinition,
  fieldByteSize,
  readCustomerListSnapshot,
  serializeSavedItems,
  type CustomerListSnapshot,
  type SavedItem,
} from "./saved-items.server";
import {
  SYSTEM_MAX,
  parseSettingsDocument,
  resolveMarketSettings,
} from "./settings-document";
import { readSettingsDocument } from "./settings.server";
import { enqueueImportChanges } from "./klaviyo-enqueue.server";
import { scheduleKlaviyoDrain } from "./klaviyo-drain.server";
import { reconcileBackInStockSafe } from "./back-in-stock-reconcile.server";

const DAY_MS = 24 * 60 * 60 * 1000;

const running = new Set<string>();

let interruptAfterGroups: number | null = null;
let interruptAfterWrite = false;

export function setImportInterruptAfterGroupsForTests(
  count: number | null,
): void {
  interruptAfterGroups = count;
}

export function setImportInterruptAfterWriteForTests(enabled: boolean): void {
  interruptAfterWrite = enabled;
}

export function resetImportWorkersForTests(): void {
  running.clear();
  interruptAfterGroups = null;
  interruptAfterWrite = false;
}

export function importWorkInProgress(): boolean {
  return running.size > 0;
}

export async function callAdmin<T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const result = await adminJsonWithCost<T>(admin, query, variables);
      await waitForReserve(result.throttleStatus);
      return result.data;
    } catch (error) {
      if (isThrottledError(error)) {
        await waitAfterThrottle(throttleStatusFromError(error));
        continue;
      }
      throw error;
    }
  }
  throw new Error("Admin API stayed throttled");
}

function groupKey(operation: ImportOperation): string {
  return `${operation.customerId}:${operation.marketKey}`;
}

function rejected(
  operation: ImportOperation,
  index: number,
  reason: ImportReason,
): ImportItemResult {
  return {
    index,
    action: operation.action,
    customerId: operation.customerId,
    marketKey: operation.marketKey,
    productId: operation.productId,
    variantId: operation.variantId,
    outcome: "rejected",
    reason,
    retryable: reason === "concurrent modification",
  };
}

function outcome(
  operation: ImportOperation,
  index: number,
  value: ImportItemResult["outcome"],
): ImportItemResult {
  return {
    index,
    action: operation.action,
    customerId: operation.customerId,
    marketKey: operation.marketKey,
    productId: operation.productId,
    variantId: operation.variantId,
    outcome: value,
  };
}

function findProduct(items: SavedItem[], productId: string): number {
  return items.findIndex((entry) => entry.p === productId);
}

function findVariant(
  items: SavedItem[],
  productId: string,
  variantId: string,
): number {
  return items.findIndex(
    (entry) => entry.p === productId && entry.v === variantId,
  );
}

export function computeImportGroup(
  current: SavedItem[],
  operations: Array<{ operation: ImportOperation; index: number }>,
  importTime: string,
  limit: number,
): { items: SavedItem[]; results: ImportItemResult[]; write: boolean } {
  const next = current.map((entry) => ({ ...entry }));
  const results: ImportItemResult[] = new Array(operations.length);

  for (let i = 0; i < operations.length; i += 1) {
    const { operation, index } = operations[i]!;
    if (operation.action !== "delete") continue;
    const match =
      operation.variantId == null
        ? findProduct(next, operation.productId)
        : findVariant(next, operation.productId, operation.variantId);
    if (match < 0) {
      results[i] = outcome(operation, index, "not found");
    } else {
      next.splice(match, 1);
      results[i] = outcome(operation, index, "deleted");
    }
  }

  for (let i = 0; i < operations.length; i += 1) {
    const { operation, index } = operations[i]!;
    if (operation.action !== "add") continue;
    if (findProduct(next, operation.productId) >= 0) {
      results[i] = outcome(operation, index, "already present");
      continue;
    }
    next.push({
      p: operation.productId,
      v: operation.variantId,
      t: operation.savedAt ?? importTime,
      i: importTime,
      s: "import",
      pr: null,
    });
    results[i] = outcome(operation, index, "added");
  }

  const serialized = serializeSavedItems(next);
  const overLimit = next.length > Math.min(limit, SYSTEM_MAX);
  const overGuard = fieldByteSize(serialized) > FIELD_SIZE_GUARD_BYTES;
  if (overLimit || overGuard) {
    return {
      items: current,
      write: false,
      results: operations.map(({ operation, index }) =>
        rejected(operation, index, "limit reached"),
      ),
    };
  }

  const unchanged = serializeSavedItems(current) === serialized;
  return { items: next, results, write: !unchanged };
}

async function resolveLimit(
  admin: AdminGraphqlClient,
): Promise<number | null> {
  const raw = await readSettingsDocument(admin, callAdmin);
  const parsed = parseSettingsDocument(JSON.stringify(raw ?? {}));
  if (
    parsed.damage.document ||
    parsed.damage.savedItemsLimit ||
    parsed.savedItemsLimit == null
  ) {
    return null;
  }
  return Math.min(parsed.savedItemsLimit, SYSTEM_MAX);
}

async function processGroup(
  admin: AdminGraphqlClient,
  operations: Array<{ operation: ImportOperation; index: number }>,
  validateOnly: boolean,
  importTime: string,
  limit: number,
  markets: Awaited<ReturnType<typeof loadMarketPublications>>,
  caches: {
    customers: Map<string, boolean>;
    products: Map<string, { id: string; status: string } | null>;
    variants: Map<string, boolean>;
    published: Map<string, boolean>;
  },
  beforeWrite?: () => Promise<void>,
  commitWrite?: (
    stored: CustomerListSnapshot,
    items: SavedItem[],
    results: ImportItemResult[],
  ) => Promise<"written" | "stale">,
): Promise<{ results: ImportItemResult[]; checkpointed: boolean }> {
  const first = operations[0]!.operation;
  const prepared: Array<{ operation: ImportOperation; index: number }> = [];
  const early: ImportItemResult[] = [];

  for (const entry of operations) {
    const reason =
      entry.operation.action === "add"
        ? await rejectAddReason(admin, entry.operation, markets, caches, callAdmin)
        : await rejectDeleteReason(admin, entry.operation, markets, {
            customers: caches.customers,
          }, callAdmin);
    if (reason) {
      early.push(rejected(entry.operation, entry.index, reason));
    } else {
      prepared.push(entry);
    }
  }

  if (!prepared.length) return { results: early, checkpointed: false };

  await ensureListDefinition(admin, first.marketKey, callAdmin);

  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    const stored = await readCustomerListSnapshot(
      admin,
      first.customerId,
      first.marketKey,
      callAdmin,
    );
    if (!stored) {
      return {
        results: [
          ...early,
          ...prepared.map(({ operation, index }) =>
            rejected(operation, index, "unknown customer"),
          ),
        ],
        checkpointed: false,
      };
    }

    const computed = computeImportGroup(
      stored.items,
      prepared,
      importTime,
      limit,
    );
    if (!computed.write || validateOnly) {
      return { results: [...early, ...computed.results], checkpointed: false };
    }

    try {
      if (beforeWrite) await beforeWrite();
      if (!commitWrite) {
        throw new Error("import group write is missing its batch commit");
      }
      const written = await commitWrite(
        stored,
        computed.items,
        [...early, ...computed.results],
      );
      if (written === "written") {
        if (interruptAfterWrite) {
          throw new Error("import processing interrupted");
        }
        await enqueueImportChanges(
          admin,
          first.customerId,
          first.marketKey,
          stored.items,
          computed.items,
          computed.results,
        );
        scheduleKlaviyoDrain(admin);
        await reconcileBackInStockSafe(
          admin,
          first.customerId,
          first.marketKey,
        );
        return {
          results: [...early, ...computed.results],
          checkpointed: false,
        };
      }
    } catch (error) {
      if (
        error instanceof SavedItemsError &&
        error.message.includes("byte guard")
      ) {
        return {
          results: [
            ...early,
            ...prepared.map(({ operation, index }) =>
              rejected(operation, index, "limit reached"),
            ),
          ],
          checkpointed: false,
        };
      }
      throw error;
    }
  }

  return {
    results: [
      ...early,
      ...prepared.map(({ operation, index }) =>
        rejected(operation, index, "concurrent modification"),
      ),
    ],
    checkpointed: false,
  };
}

function orderedResults(results: ImportItemResult[]): ImportItemResult[] {
  return [...results].sort((left, right) => left.index - right.index);
}

function notProcessed(
  operation: ImportOperation,
  index: number,
): ImportItemResult {
  return {
    index,
    action: operation.action,
    customerId: operation.customerId,
    marketKey: operation.marketKey,
    productId: operation.productId,
    variantId: operation.variantId,
    outcome: "not processed",
  };
}

export function resultsForGet(record: ImportBatchRecord): ImportItemResult[] {
  if (record.status === "processing") return orderedResults(record.results);
  const byIndex = new Map(record.results.map((result) => [result.index, result]));
  return record.operations.map((operation, index) => {
    const existing = byIndex.get(index);
    if (existing) return existing;
    return notProcessed(operation, index);
  });
}

function recordHasAdvanced(
  snapshot: ImportBatchRecord,
  latest: ImportBatchRecord,
): boolean {
  if (latest.status !== snapshot.status) return true;
  if (latest.progress.writingGroup !== snapshot.progress.writingGroup) {
    return true;
  }
  if (latest.results.length !== snapshot.results.length) return true;
  if (
    latest.progress.completedGroups.length !==
    snapshot.progress.completedGroups.length
  ) {
    return true;
  }
  return false;
}

async function failImportBatch(
  admin: AdminGraphqlClient,
  snapshot: ImportBatchRecord,
): Promise<ImportBatchRecord> {
  const latest = await readImportBatch(admin, snapshot.handle, callAdmin);
  if (!latest) return snapshot;
  if (latest.deleting || !latest.hasVersion) return latest;
  if (latest.status !== "processing") return latest;
  if (running.has(latest.handle)) return latest;
  if (recordHasAdvanced(snapshot, latest)) return latest;

  latest.status = "failed";
  latest.results = resultsForGet(latest);
  latest.progress.writingGroup = null;
  const written = await writeImportBatchProgress(admin, latest, callAdmin);
  if (written === "stale") {
    return (await readImportBatch(admin, snapshot.handle, callAdmin)) ?? latest;
  }
  if (latest.creatingAt) {
    await releaseCreatingMarker(admin, latest, callAdmin);
    latest.creatingAt = null;
  }
  return latest;
}

async function persistImportBatch(
  admin: AdminGraphqlClient,
  record: ImportBatchRecord,
): Promise<ImportBatchRecord | null> {
  const written = await writeImportBatchProgress(admin, record, callAdmin);
  if (written === "written") return record;
  return readImportBatch(admin, record.handle, callAdmin);
}

export async function processImportBatch(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<ImportBatchRecord | null> {
  const workerKey = handle;
  if (running.has(workerKey)) {
    return readImportBatch(admin, handle, callAdmin);
  }
  running.add(workerKey);
  try {
    const record = await readImportBatch(admin, handle, callAdmin);
    if (!record) return null;
    if (record.deleting || !record.hasVersion) return record;
    if (record.creatingAt) {
      await releaseCreatingMarker(admin, record, callAdmin);
      record.creatingAt = null;
    }
    if (record.status !== "processing") return record;
    if (!record.operations.length && record.itemCount > 0) {
      return failImportBatch(admin, record);
    }
    if (record.progress.writingGroup) {
      return failImportBatch(admin, record);
    }

    let limit: number | null = null;
    try {
      limit = await resolveLimit(admin);
    } catch (error) {
      logError("import_batch_settings_unreadable", {
        handle,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (limit == null) {
      return failImportBatch(admin, record);
    }

    const markets = await loadMarketPublications(admin, callAdmin);
    const caches = {
      customers: new Map<string, boolean>(),
      products: new Map<string, { id: string; status: string } | null>(),
      variants: new Map<string, boolean>(),
      published: new Map<string, boolean>(),
    };
    const importTime = new Date().toISOString();
    const groups = new Map<
      string,
      Array<{ operation: ImportOperation; index: number }>
    >();
    record.operations.forEach((operation, index) => {
      const key = groupKey(operation);
      const list = groups.get(key) ?? [];
      list.push({ operation, index });
      groups.set(key, list);
    });

    let finishedGroups = 0;
    for (const [key, operations] of groups) {
      if (record.progress.completedGroups.includes(key)) continue;
      if (
        interruptAfterGroups != null &&
        finishedGroups >= interruptAfterGroups
      ) {
        throw new Error("import processing interrupted");
      }
      const recorded = new Set(record.results.map((result) => result.index));
      if (operations.every((entry) => recorded.has(entry.index))) {
        record.progress.completedGroups.push(key);
        const persisted = await persistImportBatch(admin, record);
        if (persisted !== record) return persisted;
        finishedGroups += 1;
        continue;
      }
      const kept = record.results.filter(
        (result) =>
          groupKey({
            action: result.action,
            customerId: result.customerId ?? "",
            marketKey: result.marketKey,
            productId: result.productId,
            variantId: result.variantId,
            savedAt: null,
          }) !== key,
      );
      const grouped = await processGroup(
        admin,
        operations,
        record.validateOnly,
        importTime,
        limit,
        markets,
        caches,
        async () => {
          record.progress.writingGroup = key;
          const written = await writeImportBatchProgress(
            admin,
            record,
            callAdmin,
          );
          if (written === "stale") {
            throw new Error("import batch changed during write");
          }
        },
        async (stored, items) => {
          const written = await writeImportGroupCommit(
            admin,
            record,
            stored,
            items,
            callAdmin,
          );
          if (written === "stale") {
            const latest = await readImportBatch(admin, record.handle, callAdmin);
            if (
              !latest ||
              latest.deleting ||
              latest.status !== "processing" ||
              latest.progress.generation !== record.progress.generation
            ) {
              throw new Error("import batch changed during write");
            }
            record.compareDigests = latest.compareDigests;
          }
          return written;
        },
      );
      if (!grouped.checkpointed) {
        record.results = orderedResults([...kept, ...grouped.results]);
        record.progress.completedGroups.push(key);
        record.progress.writingGroup = null;
        const persisted = await persistImportBatch(admin, record);
        if (persisted !== record) return persisted;
      }
      finishedGroups += 1;
    }

    record.status = "complete";
    const persisted = await persistImportBatch(admin, record);
    if (persisted?.creatingAt) {
      await releaseCreatingMarker(admin, persisted, callAdmin);
      persisted.creatingAt = null;
    }
    return persisted;
  } catch (error) {
    logError("import_batch_processing_failed", {
      handle,
      error: error instanceof Error ? error.message : String(error),
    });
    if (
      error instanceof Error &&
      error.message === "import batch changed during write"
    ) {
      return readImportBatch(admin, handle, callAdmin);
    }
    throw error;
  } finally {
    running.delete(workerKey);
  }
}

export async function recoverImportBatch(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<ImportBatchRecord | null> {
  const record = await readImportBatch(admin, handle, callAdmin);
  if (!record) return null;
  if (record.deleting || !record.hasVersion) return record;
  if (record.creatingAt) {
    await releaseCreatingMarker(admin, record, callAdmin);
    record.creatingAt = null;
  }
  if (record.status !== "processing") return record;
  if (running.has(record.handle)) return record;
  if (!record.operations.length && record.itemCount > 0) {
    return failImportBatch(admin, record);
  }
  if (record.progress.writingGroup) {
    return failImportBatch(admin, record);
  }
  try {
    return (await processImportBatch(admin, record.handle)) ?? record;
  } catch {
    const latest = await readImportBatch(admin, record.handle, callAdmin);
    if (latest && latest.status === "processing") {
      return failImportBatch(admin, latest);
    }
    return latest;
  }
}

export async function resolveVersionlessImportBatches(
  admin: AdminGraphqlClient,
): Promise<string[]> {
  const adopted: string[] = [];
  const records = await listImportBatches(admin, callAdmin);
  const index = await listImportBatchStateIndex(admin, callAdmin);
  for (const listed of records) {
    const state = index.get(listed.handle);
    if (state?.marker === "abandoned") {
      await finishClaimedImportBatch(admin, listed, callAdmin);
      continue;
    }
    if (state?.marker === "deleting") continue;
    if (state?.status && state.creatingAt) {
      await releaseCreatingMarker(admin, listed, callAdmin);
      if (state.status === "processing") adopted.push(listed.handle);
      continue;
    }
    if (state?.status) continue;
    if (running.has(listed.handle)) continue;
    const record = await readImportBatch(admin, listed.handle, callAdmin);
    if (!record || record.hasVersion || record.marker) continue;
    await deleteUnstartedImportBatch(admin, record, callAdmin);
  }
  return adopted;
}

export async function sweepExpiredImportBatches(
  admin: AdminGraphqlClient,
  nowMs: number = Date.now(),
): Promise<void> {
  const raw = await readSettingsDocument(admin, callAdmin);
  const parsed = parseSettingsDocument(JSON.stringify(raw ?? {}));
  const days =
    parsed.damage.importBatchRetentionDays ||
    parsed.importBatchRetentionDays == null
      ? 90
      : parsed.importBatchRetentionDays;
  const records = await listImportBatches(admin, callAdmin);
  for (const record of records) {
    const created = Date.parse(record.createdAt);
    if (Number.isNaN(created)) continue;
    if (nowMs - created > days * DAY_MS) {
      await deleteImportBatch(admin, record, callAdmin);
    }
  }
}

export async function recordImportBatch(
  admin: AdminGraphqlClient,
  input: {
    caller: string;
    shop: string;
    validateOnly: boolean;
    operations: ImportOperation[];
  },
): Promise<ImportBatchRecord> {
  return createImportBatch(
    admin,
    {
      handle: `imp-${randomUUID()}`,
      caller: input.caller,
      shop: input.shop,
      validateOnly: input.validateOnly,
      createdAt: new Date().toISOString(),
      operations: input.operations,
    },
    callAdmin,
  );
}

export function startImportBatch(
  admin: AdminGraphqlClient,
  handle: string,
): void {
  void processImportBatch(admin, handle).catch((error) => {
    logError("import_batch_background_failed", {
      handle,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

export async function waitForImportIdle(): Promise<void> {
  while (running.size > 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export { resolveMarketSettings };
