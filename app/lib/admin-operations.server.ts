import type { AdminGraphqlClient } from "./admin";
import {
  listImportBatches,
  listImportBatchStateIndex,
} from "./import-records.server";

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
