import type { AdminGraphqlClient } from "./admin";
import { listChangeLog, type ChangeLogEntry } from "./change-log.server";
import {
  listImportBatches,
  listImportBatchStateIndex,
} from "./import-records.server";
import { isDefinitionBlockedError } from "./definition-create.server";
import { logError } from "./log.server";
import {
  listDataRequests,
  listErasureJobs,
  listExpiryOutcomes,
  type DataRequestRecord,
  type ErasureJobRecord,
  type ExpiryOutcomeRecord,
} from "./privacy-records.server";

export type AdminImportBatchRow = {
  handle: string;
  status: string;
  createdAt: string;
  caller: string;
  itemCount: number;
  validateOnly: boolean;
};

export async function listAdminImportBatches(
  admin: AdminGraphqlClient,
): Promise<AdminImportBatchRow[]> {
  const [records, index] = await Promise.all([
    listImportBatches(admin),
    listImportBatchStateIndex(admin),
  ]);
  return records
    .filter((record) => {
      const state = index.get(record.handle);
      return state?.marker !== "deleting" && state?.marker !== "abandoned";
    })
    .map((record) => {
      const state = index.get(record.handle);
      return {
        handle: record.handle,
        status: state?.status ?? record.status,
        createdAt: record.createdAt,
        caller: record.caller,
        itemCount: record.itemCount,
        validateOnly: record.validateOnly,
      };
    })
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export type IsolatedSet<T> =
  | { status: "ok"; records: T[] }
  | { status: "unreadable" };

export type PendingErasureRow = {
  handle: string;
  receivedAt: string;
  ageMs: number;
};

export type OperationsPageData = {
  requests: IsolatedSet<DataRequestRecord>;
  pendingJobs: IsolatedSet<PendingErasureRow>;
  outcomes: IsolatedSet<ExpiryOutcomeRecord>;
  batches: IsolatedSet<AdminImportBatchRow>;
  entries: IsolatedSet<ChangeLogEntry>;
};

export async function readIsolatedSet<T>(
  name: string,
  read: () => Promise<T[]>,
): Promise<IsolatedSet<T>> {
  try {
    return { status: "ok", records: await read() };
  } catch (error) {
    if (isDefinitionBlockedError(error)) {
      // The ensure already logged definition_blocked once for this read.
      return { status: "unreadable" };
    }
    logError("admin_operations_set_failed", {
      set: name,
      error: error instanceof Error ? error.message : String(error),
    });
    return { status: "unreadable" };
  }
}

export async function loadOperationsPage(
  admin: AdminGraphqlClient,
  readers: {
    requests?: () => Promise<DataRequestRecord[]>;
    jobs?: () => Promise<ErasureJobRecord[]>;
    outcomes?: () => Promise<ExpiryOutcomeRecord[]>;
    batches?: () => Promise<AdminImportBatchRow[]>;
    entries?: () => Promise<ChangeLogEntry[]>;
  } = {},
  now = Date.now(),
): Promise<OperationsPageData> {
  const [requests, jobs, outcomes, batches, entries] = await Promise.all([
    readIsolatedSet("data requests", readers.requests ?? (() => listDataRequests(admin))),
    readIsolatedSet("erasure jobs", readers.jobs ?? (() => listErasureJobs(admin))),
    readIsolatedSet("expiry outcomes", readers.outcomes ?? (() => listExpiryOutcomes(admin))),
    readIsolatedSet("import batches", readers.batches ?? (() => listAdminImportBatches(admin))),
    readIsolatedSet("change log", readers.entries ?? (() => listChangeLog(admin))),
  ]);
  return {
    requests,
    pendingJobs:
      jobs.status === "unreadable"
        ? jobs
        : {
            status: "ok",
            records: jobs.records
              .filter((job) => job.status === "pending")
              .map((job) => ({
                handle: job.handle,
                receivedAt: job.receivedAt,
                ageMs: Math.max(0, now - Date.parse(job.receivedAt) || 0),
              })),
          },
    outcomes,
    batches,
    entries,
  };
}
