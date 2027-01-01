import { adminJson, type AdminGraphqlClient } from "./admin";
import {
  adminJsonWithCost,
  isThrottledError,
  throttleStatusFromError,
  waitAfterThrottle,
  waitForReserve,
} from "./admin-cost.server";
import { appendChangeLog, ensureChangeLogDefinition } from "./change-log.server";
import { isDefinitionBlockedError } from "./definition-create.server";
import { logError, logInfo } from "./log.server";
import {
  MAX_WRITE_ATTEMPTS,
  ensureListDefinition,
  type SavedItem,
} from "./saved-items.server";
import {
  parseSettingsDocument,
  resolveMarketSettings,
} from "./settings-document";
import { readStoredSettingsWithCost } from "./settings.server";
import { enqueueExpiryRemovals } from "./klaviyo-enqueue.server";
import { scheduleKlaviyoDrain } from "./klaviyo-drain.server";
import { reconcileCustomersSafe } from "./back-in-stock-reconcile.server";
import {
  snapshotFromLists,
  writeAnalyticsSnapshot,
} from "./analytics-snapshot.server";
import {
  appendExpiryOutcome,
  ensureExpiryOutcomeDefinition,
} from "./privacy-records.server";

export const EXPIRY_WRITE_BATCH = 25;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_KEY = /^list_([A-Za-z0-9_-]+)$/;

export type ExpiryReport = {
  customersScanned: number;
  itemsRemoved: number;
  listsSkipped: number;
};

export type ExpiryIncomplete = { incomplete: true };

export type ExpiryPreviewMismatch = { previewMismatch: true };

class BulkReadIncomplete extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BulkReadIncomplete";
  }
}

export type ExpiryDryRun = {
  customersAffected: number;
  itemsAffected: number;
};

type ListRecord = {
  customerGid: string;
  key: string;
  marketKey: string;
  items: SavedItem[];
  compareDigest: string | null;
  rawValue: string;
};

const START_BULK = `#graphql
  mutation StartSavedItemsExpiryRead($query: String!) {
    bulkOperationRunQuery(query: $query) {
      bulkOperation {
        id
        status
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const BULK_STATUS = `#graphql
  query SavedItemsExpiryBulk($id: ID!) {
    bulkOperation(id: $id) {
      id
      status
      errorCode
      url
    }
  }
`;

const CUSTOMER_LIST_QUERY = `#graphql
  query CustomerSavedItemsList($id: ID!, $key: String!) {
    customer(id: $id) {
      id
      metafield(namespace: "$app", key: $key) {
        value
        compareDigest
      }
    }
  }
`;

const SET_LIST_MUTATION = `#graphql
  mutation SetCustomerSavedItemsList($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        key
        value
        compareDigest
      }
      userErrors {
        field
        message
        code
        elementIndex
      }
    }
  }
`;

const BULK_QUERY = `{
  customers {
    edges {
      node {
        id
        metafields(namespace: "$app") {
          edges {
            node {
              key
              value
              compareDigest
            }
          }
        }
      }
    }
  }
}`;

const running = new Set<string>();

export function expiryRunInProgress(shop: string): boolean {
  return running.has(shop);
}

export function resetExpiryLocksForTests(): void {
  running.clear();
}

function parseItems(raw: string): SavedItem[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SavedItem[]) : null;
  } catch {
    return null;
  }
}

export function effectiveInstant(item: SavedItem): number | null {
  const source = item.i ? item.i : item.t;
  const ms = Date.parse(source);
  return Number.isNaN(ms) ? null : ms;
}

export function itemHasExpired(
  item: SavedItem,
  retentionDays: number,
  nowMs: number,
): boolean {
  const instant = effectiveInstant(item);
  if (instant == null) return false;
  return nowMs - instant > retentionDays * DAY_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

let expirySleep: (ms: number) => Promise<void> = sleep;

export function setExpirySleepForTests(
  impl: ((ms: number) => Promise<void>) | null,
): void {
  expirySleep = impl ?? sleep;
}

async function callAdmin<T>(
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

async function readBulkLists(
  admin: AdminGraphqlClient,
  download: (url: string) => Promise<string> = defaultDownload,
): Promise<{ customersScanned: number; lists: ListRecord[] }> {
  try {
    return await readBulkListsOrThrow(admin, download);
  } catch (error) {
    if (error instanceof BulkReadIncomplete) throw error;
    throw new BulkReadIncomplete(
      error instanceof Error ? error.message : "Bulk read failed",
    );
  }
}

async function readBulkListsOrThrow(
  admin: AdminGraphqlClient,
  download: (url: string) => Promise<string>,
): Promise<{ customersScanned: number; lists: ListRecord[] }> {
  const started = await callAdmin<{
    bulkOperationRunQuery: {
      bulkOperation: { id: string; status: string } | null;
      userErrors: Array<{ message: string; code?: string | null }>;
    };
  }>(admin, START_BULK, { query: BULK_QUERY });

  if (started.bulkOperationRunQuery.userErrors.length) {
    throw new BulkReadIncomplete(
      started.bulkOperationRunQuery.userErrors
        .map((error) => error.message)
        .join("; "),
    );
  }
  const operationId = started.bulkOperationRunQuery.bulkOperation?.id;
  if (!operationId) {
    throw new BulkReadIncomplete("Bulk operation did not start");
  }

  let completed = false;
  let url: string | null = null;
  for (let poll = 0; poll < 120; poll += 1) {
    const status = await callAdmin<{
      bulkOperation: {
        status: string;
        errorCode: string | null;
        url: string | null;
      } | null;
    }>(admin, BULK_STATUS, { id: operationId });
    const operation = status.bulkOperation;
    if (!operation) throw new BulkReadIncomplete("Bulk operation disappeared");
    if (operation.status === "COMPLETED") {
      completed = true;
      url = operation.url;
      break;
    }
    if (operation.status === "FAILED" || operation.status === "CANCELED") {
      throw new BulkReadIncomplete(
        `Bulk operation ${operation.status}${operation.errorCode ? `: ${operation.errorCode}` : ""}`,
      );
    }
    await expirySleep(500);
  }
  if (!completed) {
    throw new BulkReadIncomplete("Bulk read did not complete");
  }
  if (url == null) {
    return { customersScanned: 0, lists: [] };
  }

  let jsonl: string;
  try {
    jsonl = await download(url);
  } catch (error) {
    throw new BulkReadIncomplete(
      error instanceof Error ? error.message : "Bulk result download failed",
    );
  }
  const customers = new Set<string>();
  const lists: ListRecord[] = [];
  const pending = new Map<string, ListRecord[]>();

  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let row: {
      id?: string;
      key?: string;
      value?: string;
      compareDigest?: string;
      __parentId?: string;
    };
    try {
      row = JSON.parse(line) as typeof row;
    } catch {
      throw new BulkReadIncomplete("Bulk result could not be parsed");
    }
    if (row.id && !row.__parentId && row.id.includes("/Customer/")) {
      customers.add(row.id);
      pending.set(row.id, []);
      continue;
    }
    if (!row.__parentId || !row.key || typeof row.value !== "string") continue;
    const match = LIST_KEY.exec(row.key);
    if (!match) continue;
    const items = parseItems(row.value);
    if (!items) continue;
    const record: ListRecord = {
      customerGid: row.__parentId,
      key: row.key,
      marketKey: match[1]!,
      items,
      compareDigest: row.compareDigest ?? null,
      rawValue: row.value,
    };
    lists.push(record);
    customers.add(row.__parentId);
  }

  return { customersScanned: customers.size, lists };
}

async function defaultDownload(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new BulkReadIncomplete(`Bulk result download failed: ${response.status}`);
  }
  return response.text();
}

function planRemovals(
  lists: ListRecord[],
  parsed: ReturnType<typeof parseSettingsDocument>,
  nowMs: number,
): {
  planned: Array<ListRecord & { next: SavedItem[]; removed: number }>;
  skipped: number;
} {
  const planned: Array<ListRecord & { next: SavedItem[]; removed: number }> = [];
  let skipped = 0;
  for (const list of lists) {
    const resolved = resolveMarketSettings(parsed, list.marketKey);
    if (resolved.expirySkip || resolved.retentionDays == null) {
      skipped += 1;
      continue;
    }
    if (resolved.expiryEnabled === false) {
      continue;
    }
    const next = list.items.filter(
      (item) => !itemHasExpired(item, resolved.retentionDays!, nowMs),
    );
    const removed = list.items.length - next.length;
    if (removed > 0) planned.push({ ...list, next, removed });
  }
  return { planned, skipped };
}

async function rereadList(
  admin: AdminGraphqlClient,
  customerGid: string,
  key: string,
): Promise<ListRecord | null> {
  const data = await callAdmin<{
    customer: {
      id: string;
      metafield: { value: string; compareDigest: string } | null;
    } | null;
  }>(admin, CUSTOMER_LIST_QUERY, { id: customerGid, key });
  if (!data.customer?.metafield?.value) return null;
  const match = LIST_KEY.exec(key);
  const items = parseItems(data.customer.metafield.value);
  if (!match || !items) return null;
  return {
    customerGid,
    key,
    marketKey: match[1]!,
    items,
    compareDigest: data.customer.metafield.compareDigest ?? null,
    rawValue: data.customer.metafield.value,
  };
}

async function writeBatch(
  admin: AdminGraphqlClient,
  batch: Array<ListRecord & { next: SavedItem[] }>,
): Promise<{ written: true } | { written: false; staleIndexes: number[] }> {
  const result = await callAdmin<{
    metafieldsSet: {
      userErrors: Array<{
        code?: string | null;
        message: string;
        elementIndex?: number | null;
      }>;
    };
  }>(admin, SET_LIST_MUTATION, {
    metafields: batch.map((list) => ({
      ownerId: list.customerGid,
      namespace: "$app",
      key: list.key,
      type: "json",
      value: JSON.stringify(list.next),
      compareDigest: list.compareDigest,
    })),
  });
  if (!result.metafieldsSet.userErrors.length) return { written: true };
  const stale = result.metafieldsSet.userErrors.filter(
    (error) => error.code === "STALE_OBJECT",
  );
  if (stale.length) {
    const named = stale
      .map((error) => error.elementIndex)
      .filter((index): index is number => typeof index === "number");
    const unattributable = stale.some(
      (error) => typeof error.elementIndex !== "number",
    );
    // A lone unindexed error still belongs to the single list being written.
    // Named indexes stay charged even when the same response also has an
    // unindexed error; unnamed peers are charged nothing.
    if (unattributable && batch.length === 1) {
      return { written: false, staleIndexes: [0] };
    }
    return { written: false, staleIndexes: named };
  }
  throw new Error(
    result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

async function refreshPlan(
  admin: AdminGraphqlClient,
  list: ListRecord,
  parsed: ReturnType<typeof parseSettingsDocument>,
  nowMs: number,
): Promise<(ListRecord & { next: SavedItem[]; removed: number }) | null> {
  const fresh = await rereadList(admin, list.customerGid, list.key);
  if (!fresh) return null;
  const resolved = resolveMarketSettings(parsed, fresh.marketKey);
  if (
    resolved.expirySkip ||
    resolved.retentionDays == null ||
    resolved.expiryEnabled === false
  ) {
    return null;
  }
  const next = fresh.items.filter(
    (item) => !itemHasExpired(item, resolved.retentionDays!, nowMs),
  );
  const removed = fresh.items.length - next.length;
  return removed > 0 ? { ...fresh, next, removed } : null;
}

async function writeOneList(
  admin: AdminGraphqlClient,
  list: ListRecord & { next: SavedItem[]; removed: number },
  parsed: ReturnType<typeof parseSettingsDocument>,
  nowMs: number,
  attemptsUsed: number,
): Promise<{ removed: number; skipped: boolean }> {
  let pending: (ListRecord & { next: SavedItem[]; removed: number }) | null =
    list;
  for (let attempt = attemptsUsed; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    if (!pending) return { removed: 0, skipped: false };
    const outcome = await writeBatch(admin, [pending]);
    if (outcome.written) {
      const written = pending;
      const removedItems = written.items.filter(
        (item) => !written.next.some((kept) => kept.p === item.p && kept.t === item.t),
      );
      await enqueueExpiryRemovals(
        admin,
        written.customerGid,
        written.marketKey,
        removedItems,
      );
      return { removed: written.removed, skipped: false };
    }
    pending = await refreshPlan(admin, pending, parsed, nowMs);
  }
  if (!pending) return { removed: 0, skipped: false };
  logError("expiry_list_skipped", { lists: 1 });
  return { removed: 0, skipped: true };
}

async function applyPlans(
  admin: AdminGraphqlClient,
  planned: Array<ListRecord & { next: SavedItem[]; removed: number }>,
  parsed: ReturnType<typeof parseSettingsDocument>,
  nowMs: number,
): Promise<{
  itemsRemoved: number;
  listsSkipped: number;
  changedCustomers: string[];
}> {
  let itemsRemoved = 0;
  let listsSkipped = 0;
  const changedCustomers = new Set<string>();
  const queue = [...planned];
  const marketKeys = new Set(planned.map((list) => list.marketKey));
  for (const marketKey of marketKeys) {
    await ensureListDefinition(admin, marketKey, callAdmin);
  }

  while (queue.length) {
    const batch = queue.splice(0, EXPIRY_WRITE_BATCH);
    const outcome = await writeBatch(admin, batch);
    if (outcome.written) {
      itemsRemoved += batch.reduce((sum, list) => sum + list.removed, 0);
      for (const list of batch) {
        if (list.removed > 0) changedCustomers.add(list.customerGid);
        const removedItems = list.items.filter(
          (item) => !list.next.some((kept) => kept.p === item.p && kept.t === item.t),
        );
        await enqueueExpiryRemovals(
          admin,
          list.customerGid,
          list.marketKey,
          removedItems,
        );
      }
      continue;
    }
    for (let index = 0; index < batch.length; index += 1) {
      const list = batch[index]!;
      const charged = outcome.staleIndexes.includes(index);
      const refreshed = await refreshPlan(admin, list, parsed, nowMs);
      if (!refreshed) continue;
      const result = await writeOneList(
        admin,
        refreshed,
        parsed,
        nowMs,
        charged ? 2 : 1,
      );
      itemsRemoved += result.removed;
      if (result.removed > 0) changedCustomers.add(list.customerGid);
      if (result.skipped) listsSkipped += 1;
    }
  }

  return {
    itemsRemoved,
    listsSkipped,
    changedCustomers: [...changedCustomers],
  };
}

const previews = new Map<
  string,
  { shop: string; actor: string; digest: string | null }
>();

export function rememberExpiryPreview(
  shop: string,
  actor: string,
  digest: string | null,
): string {
  const previewId = crypto.randomUUID();
  previews.set(previewId, { shop, actor, digest });
  return previewId;
}

export function consumeExpiryPreview(
  previewId: string,
  shop: string,
  actor: string,
  digest: string | null,
): boolean {
  const stored = previews.get(previewId);
  previews.delete(previewId);
  return Boolean(
    stored &&
      stored.shop === shop &&
      stored.actor === actor &&
      stored.digest === digest,
  );
}

export function resetExpiryPreviewsForTests(): void {
  previews.clear();
}

async function readSettingsForRun(admin: AdminGraphqlClient) {
  const stored = await readStoredSettingsWithCost(admin);
  await waitForReserve(stored.throttleStatus);
  return stored;
}

async function ensureExpiryStartGate(admin: AdminGraphqlClient): Promise<void> {
  await ensureExpiryOutcomeDefinition(admin, callAdmin);
  await ensureChangeLogDefinition(admin, callAdmin);
}

export async function dryRunExpiry(
  admin: AdminGraphqlClient,
  options?: {
    nowMs?: number;
    download?: (url: string) => Promise<string>;
    shop?: string;
    actor?: string;
  },
): Promise<ExpiryDryRun & { version: string | null; previewId: string | null }> {
  await ensureExpiryStartGate(admin);
  const stored = await readSettingsForRun(admin);
  const bulk = await readBulkLists(admin, options?.download);
  const { planned } = planRemovals(
    bulk.lists,
    stored.parsed,
    options?.nowMs ?? Date.now(),
  );
  const customers = new Set(planned.map((list) => list.customerGid));
  const previewId =
    options?.shop && options.actor
      ? rememberExpiryPreview(options.shop, options.actor, stored.compareDigest)
      : null;
  return {
    customersAffected: customers.size,
    itemsAffected: planned.reduce((sum, list) => sum + list.removed, 0),
    version: stored.compareDigest,
    previewId,
  };
}

export async function runExpiry(input: {
  shop: string;
  admin: AdminGraphqlClient;
  actor: string;
  nowMs?: number;
  download?: (url: string) => Promise<string>;
  previewId?: string;
  requirePreview?: boolean;
}): Promise<
  | ExpiryReport
  | { alreadyRunning: true }
  | ExpiryIncomplete
  | ExpiryPreviewMismatch
> {
  if (running.has(input.shop)) {
    return { alreadyRunning: true };
  }
  running.add(input.shop);
  let gatePassed = false;
  try {
    await ensureExpiryStartGate(input.admin);
    gatePassed = true;
    const stored = await readSettingsForRun(input.admin);
    if (input.requirePreview) {
      if (
        !input.previewId ||
        !consumeExpiryPreview(
          input.previewId,
          input.shop,
          input.actor,
          stored.compareDigest,
        )
      ) {
        return { previewMismatch: true };
      }
    }
    const nowMs = input.nowMs ?? Date.now();
    const bulk = await readBulkLists(input.admin, input.download);
    const { planned, skipped } = planRemovals(bulk.lists, stored.parsed, nowMs);
    const applied = await applyPlans(
      input.admin,
      planned,
      stored.parsed,
      nowMs,
    );
    const report: ExpiryReport = {
      customersScanned: bulk.customersScanned,
      itemsRemoved: applied.itemsRemoved,
      listsSkipped: skipped + applied.listsSkipped,
    };
    await appendChangeLog(
      input.admin,
      {
        actor: input.actor,
        summary: "Expiry run",
        details: {
          setting: "expiry_run",
          market: null,
          oldValue: null,
          newValue: report,
          status: "expiry_run",
          report,
        },
      },
      callAdmin,
    );
    logInfo("expiry_run_completed", { ...report });
    try {
      const settled = await readBulkLists(input.admin, input.download);
      await writeAnalyticsSnapshot(
        input.admin,
        snapshotFromLists(
          settled.lists.map((list) => ({
            marketKey: list.marketKey,
            items: list.items,
          })),
        ),
      );
    } catch (error) {
      logError("analytics_snapshot_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      await appendExpiryOutcome(input.admin, {
        status: "complete",
        actor: input.actor,
      });
    } catch (error) {
      logError("expiry_outcome_write_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    scheduleKlaviyoDrain(input.admin);
    await reconcileCustomersSafe(input.admin, applied.changedCustomers);
    return report;
  } catch (error) {
    // Only the start gate's own blocked definitions mean the run never began.
    // A later blocked definition follows the normal failure path.
    if (!gatePassed && isDefinitionBlockedError(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    logError("expiry_run_failed", { error: message });
    if (error instanceof BulkReadIncomplete) {
      try {
        await appendChangeLog(
          input.admin,
          {
            actor: input.actor,
            summary: "Expiry run incomplete",
            details: {
              setting: "expiry_run",
              market: null,
              oldValue: null,
              newValue: null,
              status: "expiry_incomplete",
            },
          },
          callAdmin,
        );
      } catch (logError_) {
        logError("expiry_change_log_write_failed", {
          error:
            logError_ instanceof Error ? logError_.message : String(logError_),
        });
      }
      try {
        await appendExpiryOutcome(input.admin, {
          status: "incomplete",
          actor: input.actor,
          error: message,
        });
      } catch (outcomeError) {
        logError("expiry_outcome_write_failed", {
          error:
            outcomeError instanceof Error
              ? outcomeError.message
              : String(outcomeError),
        });
      }
      return { incomplete: true };
    }
    try {
      await appendExpiryOutcome(input.admin, {
        status: "failed",
        actor: input.actor,
        error: message,
      });
    } catch (outcomeError) {
      logError("expiry_outcome_write_failed", {
        error:
          outcomeError instanceof Error
            ? outcomeError.message
            : String(outcomeError),
      });
    }
    // A blocked definition after the gate must not escape as
    // DefinitionBlockedError: the admin layer reserves "did not start"
    // for a start-gate failure.
    if (isDefinitionBlockedError(error)) {
      throw new Error(error.message);
    }
    throw error;
  } finally {
    running.delete(input.shop);
  }
}

export async function adminFromOfflineShop(
  shop: string,
): Promise<AdminGraphqlClient | null> {
  const { sessionStorage, unauthenticated } = await import("../shopify.server");
  const sessions = await sessionStorage.findSessionsByShop(shop);
  const offline = sessions.find((session) => !session.isOnline && session.accessToken);
  if (!offline) return null;
  const { admin } = await unauthenticated.admin(shop);
  return admin;
}

export { adminJson };
