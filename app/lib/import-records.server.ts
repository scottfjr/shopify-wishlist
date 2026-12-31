import { adminJson, type AdminGraphqlClient } from "./admin";
import type {
  AdminRequest,
  CustomerListSnapshot,
  SavedItem,
} from "./saved-items.server";
import {
  FIELD_SIZE_GUARD_BYTES,
  LIST_NAMESPACE,
  SavedItemsError,
  fieldByteSize,
  serializeSavedItems,
} from "./saved-items.server";
import type { ImportOperation } from "./import-validate.server";
import { logError } from "./log.server";

export const IMPORT_BATCH_TYPE = "$app:import_batch";
export const IMPORT_BATCH_VERSION_NAMESPACE = "$app";
export const IMPORT_JSON_CHUNK_BYTES = 100 * 1024;
export const IMPORT_JSON_CHUNK_FIELDS = 8;

export type ImportOutcome =
  | "added"
  | "already present"
  | "deleted"
  | "not found"
  | "rejected"
  | "not processed";

export type ImportReason =
  | "unknown customer"
  | "unknown product or variant"
  | "product not sold in that market"
  | "limit reached"
  | "unknown market"
  | "concurrent modification";

export type ImportItemResult = {
  index: number;
  action: ImportOperation["action"];
  customerId: string | null;
  marketKey: string;
  productId: string;
  variantId: string | null;
  outcome: ImportOutcome;
  reason?: ImportReason;
  retryable?: boolean;
};

export type ImportBatchStatus = "processing" | "complete" | "failed";

export type ImportBatchRecord = {
  id: string;
  handle: string;
  metaobjectId: string;
  status: ImportBatchStatus;
  createdAt: string;
  caller: string;
  shop: string;
  validateOnly: boolean;
  itemCount: number;
  operations: ImportOperation[];
  results: ImportItemResult[];
  progress: {
    completedGroups: string[];
    writingGroup: string | null;
    generation: number;
  };
  shopId: string;
  hasVersion: boolean;
  deleting: boolean;
  marker: "deleting" | "abandoned" | null;
  creatingAt: string | null;
  compareDigests: Record<string, string | null>;
};

const DEFINITION_QUERY = `#graphql
  query ImportBatchDefinition($type: String!) {
    metaobjectDefinitionByType(type: $type) {
      id
      fieldDefinitions {
        key
      }
    }
  }
`;

const CREATE_DEFINITION_MUTATION = `#graphql
  mutation EnsureImportBatchDefinition(
    $definition: MetaobjectDefinitionCreateInput!
  ) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition {
        id
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const UPDATE_DEFINITION_MUTATION = `#graphql
  mutation UpdateImportBatchDefinition(
    $id: ID!
    $definition: MetaobjectDefinitionUpdateInput!
  ) {
    metaobjectDefinitionUpdate(id: $id, definition: $definition) {
      metaobjectDefinition {
        id
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const CREATE_MUTATION = `#graphql
  mutation CreateImportBatch($metaobject: MetaobjectCreateInput!) {
    metaobjectCreate(metaobject: $metaobject) {
      metaobject {
        id
        handle
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const BY_HANDLE_QUERY = `#graphql
  query ImportBatchByHandle(
    $handle: MetaobjectHandleInput!
    $statusKey: String!
    $progressKey: String!
    $resultKey1: String!
    $resultKey2: String!
    $resultKey3: String!
    $resultKey4: String!
    $resultKey5: String!
    $resultKey6: String!
    $resultKey7: String!
    $resultKey8: String!
    $deletingKey: String!
    $creatingKey: String!
  ) {
    shop {
      id
      deleting: metafield(namespace: "$app", key: $deletingKey) {
        value
        compareDigest
      }
      creating: metafield(namespace: "$app", key: $creatingKey) {
        value
        compareDigest
      }
      status: metafield(namespace: "$app", key: $statusKey) {
        value
        compareDigest
      }
      progress: metafield(namespace: "$app", key: $progressKey) {
        value
        compareDigest
      }
      result1: metafield(namespace: "$app", key: $resultKey1) {
        value
        compareDigest
      }
      result2: metafield(namespace: "$app", key: $resultKey2) {
        value
        compareDigest
      }
      result3: metafield(namespace: "$app", key: $resultKey3) {
        value
        compareDigest
      }
      result4: metafield(namespace: "$app", key: $resultKey4) {
        value
        compareDigest
      }
      result5: metafield(namespace: "$app", key: $resultKey5) {
        value
        compareDigest
      }
      result6: metafield(namespace: "$app", key: $resultKey6) {
        value
        compareDigest
      }
      result7: metafield(namespace: "$app", key: $resultKey7) {
        value
        compareDigest
      }
      result8: metafield(namespace: "$app", key: $resultKey8) {
        value
        compareDigest
      }
    }
    metaobjectByHandle(handle: $handle) {
      id
      handle
      fields {
        key
        value
      }
    }
  }
`;

const LIST_QUERY = `#graphql
  query ImportBatches($type: String!, $cursor: String) {
    shop {
      id
    }
    metaobjects(type: $type, first: 50, after: $cursor) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        handle
        fields {
          key
          value
        }
      }
    }
  }
`;

const SHOP_QUERY = `#graphql
  query ImportBatchShop {
    shop {
      id
    }
  }
`;

const STATE_INDEX_QUERY = `#graphql
  query ImportBatchStateIndex($cursor: String) {
    shop {
      id
      metafields(first: 250, after: $cursor, namespace: "$app") {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          key
          value
        }
      }
    }
  }
`;

const SET_MARKER_MUTATION = `#graphql
  mutation SetImportBatchMarker($metafields: [MetafieldsSetInput!]!) {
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
      }
    }
  }
`;

const DELETE_MARKER_MUTATION = `#graphql
  mutation DeleteImportBatchMarker($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
      deletedMetafields {
        key
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const SET_VERSION_MUTATION = `#graphql
  mutation SetImportBatchVersion($metafields: [MetafieldsSetInput!]!) {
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
      }
    }
  }
`;

const SET_GROUP_MUTATION = `#graphql
  mutation SetImportGroupWrite($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        key
        namespace
        compareDigest
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const CLAIM_MUTATION = `#graphql
  mutation ClaimAbandonedImportBatch($metafields: [MetafieldsSetInput!]!) {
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
      }
    }
  }
`;

const DELETE_VERSION_MUTATION = `#graphql
  mutation DeleteImportBatchVersion($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
      deletedMetafields {
        key
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const DELETE_MUTATION = `#graphql
  mutation DeleteImportBatch($id: ID!) {
    metaobjectDelete(id: $id) {
      deletedId
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const FIELD_DEFINITIONS = [
  { key: "status", name: "Status", type: "single_line_text_field", required: true },
  { key: "created_at", name: "Created at", type: "date_time", required: true },
  { key: "item_count", name: "Item count", type: "number_integer" },
  ...chunkFieldDefinitions("results", "Results"),
  { key: "caller", name: "Caller", type: "single_line_text_field", required: true },
  { key: "shop", name: "Shop", type: "single_line_text_field", required: true },
  { key: "validate_only", name: "Validate only", type: "boolean", required: true },
  ...chunkFieldDefinitions("operations", "Operations"),
  { key: "progress", name: "Progress", type: "json" },
];

function chunkFieldDefinitions(
  prefix: "results" | "operations",
  label: string,
): Array<{ key: string; name: string; type: string }> {
  return chunkKeys(prefix).map((key, index) => ({
    key,
    name: index === 0 ? label : `${label} ${index + 1}`,
    type: "json",
  }));
}

export function chunkKeys(prefix: "results" | "operations"): string[] {
  return Array.from({ length: IMPORT_JSON_CHUNK_FIELDS }, (_, index) =>
    index === 0 ? prefix : `${prefix}_${index + 1}`,
  );
}

export function versionFieldKeys(handle: string): string[] {
  return [
    `${handle}_s`,
    `${handle}_p`,
    ...Array.from({ length: IMPORT_JSON_CHUNK_FIELDS }, (_, index) =>
      index === 0 ? `${handle}_r` : `${handle}_r${index + 1}`,
    ),
  ];
}

export function deletingFieldKey(handle: string): string {
  return `${handle}_x`;
}

export function creatingFieldKey(handle: string): string {
  return `${handle}_n`;
}

function versionReadVariables(handle: string): Record<string, string> {
  const keys = versionFieldKeys(handle);
  return {
    statusKey: keys[0]!,
    progressKey: keys[1]!,
    resultKey1: keys[2]!,
    resultKey2: keys[3]!,
    resultKey3: keys[4]!,
    resultKey4: keys[5]!,
    resultKey5: keys[6]!,
    resultKey6: keys[7]!,
    resultKey7: keys[8]!,
    resultKey8: keys[9]!,
    deletingKey: deletingFieldKey(handle),
    creatingKey: creatingFieldKey(handle),
  };
}

type VersionField = { value: string; compareDigest: string } | null;

type VersionRead = {
  id: string;
  deleting: VersionField;
  creating: VersionField;
  status: VersionField;
  progress: VersionField;
  result1: VersionField;
  result2: VersionField;
  result3: VersionField;
  result4: VersionField;
  result5: VersionField;
  result6: VersionField;
  result7: VersionField;
  result8: VersionField;
};

function versionSnapshot(shop: VersionRead): {
  hasVersion: boolean;
  compareDigests: Record<string, string | null>;
  fields: Record<string, string>;
} {
  const aliases = [
    shop.status,
    shop.progress,
    shop.result1,
    shop.result2,
    shop.result3,
    shop.result4,
    shop.result5,
    shop.result6,
    shop.result7,
    shop.result8,
  ];
  const keys = ["status", "progress", ...chunkKeys("results")];
  const compareDigests: Record<string, string | null> = {};
  const fields: Record<string, string> = {};
  aliases.forEach((field, index) => {
    const key = keys[index]!;
    compareDigests[key] = field?.compareDigest ?? null;
    if (field?.value != null) fields[key] = field.value;
  });
  return {
    hasVersion: shop.status != null,
    compareDigests,
    fields,
  };
}

function fieldMap(
  fields: Array<{ key: string; value: string | null }>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    if (field.value != null) out[field.key] = field.value;
  }
  return out;
}

export function chunkJson(value: unknown): string[] {
  const raw = JSON.stringify(value);
  if (Buffer.byteLength(raw, "utf8") <= IMPORT_JSON_CHUNK_BYTES) {
    return [raw];
  }
  if (!Array.isArray(value)) {
    throw new Error("import batch JSON object exceeds one field");
  }
  const chunks: unknown[][] = [];
  let current: unknown[] = [];
  for (const entry of value) {
    const next = [...current, entry];
    if (
      current.length > 0 &&
      Buffer.byteLength(JSON.stringify(next), "utf8") > IMPORT_JSON_CHUNK_BYTES
    ) {
      chunks.push(current);
      current = [entry];
    } else {
      current = next;
    }
  }
  if (current.length) chunks.push(current);
  if (chunks.length > IMPORT_JSON_CHUNK_FIELDS) {
    throw new Error("import batch JSON needs more than eight fields");
  }
  return chunks.map((chunk) => JSON.stringify(chunk));
}

function readChunks(
  fields: Record<string, string>,
  keys: string[],
): unknown[] {
  const items: unknown[] = [];
  for (const key of keys) {
    if (!fields[key]) continue;
    const parsed = JSON.parse(fields[key]!) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error(`import batch field ${key} is not a JSON array`);
    }
    items.push(...parsed);
  }
  return items;
}

function chunkFields(
  prefix: "results" | "operations",
  chunks: string[],
): Array<{ key: string; value: string }> {
  return chunkKeys(prefix).map((key, index) => ({
    key,
    value: chunks[index] ?? "[]",
  }));
}

export async function ensureImportBatchDefinition(
  admin: AdminGraphqlClient,
  request: AdminRequest = adminJson,
): Promise<void> {
  const existing = await request<{
    metaobjectDefinitionByType: {
      id: string;
      fieldDefinitions: Array<{ key: string }>;
    } | null;
  }>(admin, DEFINITION_QUERY, { type: IMPORT_BATCH_TYPE });

  if (!existing.metaobjectDefinitionByType?.id) {
    const created = await request<{
      metaobjectDefinitionCreate: {
        userErrors: Array<{ code?: string | null; message: string }>;
      };
    }>(admin, CREATE_DEFINITION_MUTATION, {
      definition: {
        type: IMPORT_BATCH_TYPE,
        name: "Import batch",
        description: "Header for one saved-items import batch",
        access: { admin: "MERCHANT_READ" },
        fieldDefinitions: FIELD_DEFINITIONS,
      },
    });
    const errors = created.metaobjectDefinitionCreate.userErrors;
    if (!errors.length) return;
    if (errors.every((error) => error.code === "TAKEN")) return;
    throw new Error(errors.map((error) => error.message).join("; "));
  }

  const present = new Set(
    existing.metaobjectDefinitionByType.fieldDefinitions.map((field) => field.key),
  );
  const missing = FIELD_DEFINITIONS.filter((field) => !present.has(field.key));
  if (!missing.length) return;

  const updated = await request<{
    metaobjectDefinitionUpdate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, UPDATE_DEFINITION_MUTATION, {
    id: existing.metaobjectDefinitionByType.id,
    definition: {
      fieldDefinitions: missing.map((field) => ({
        create: field,
      })),
    },
  });
  const errors = updated.metaobjectDefinitionUpdate.userErrors;
  if (errors.length) {
    throw new Error(errors.map((error) => error.message).join("; "));
  }
}

function parseProgress(raw: string | undefined): {
  completedGroups: string[];
  writingGroup: string | null;
  generation: number;
} {
  const empty = {
    completedGroups: [] as string[],
    writingGroup: null as string | null,
    generation: 0,
  };
  if (!raw) return empty;
  const parsed = JSON.parse(raw) as {
    completedGroups?: unknown;
    writingGroup?: unknown;
    generation?: unknown;
  };
  if (!Array.isArray(parsed.completedGroups)) return empty;
  return {
    completedGroups: parsed.completedGroups.filter(
      (entry): entry is string => typeof entry === "string",
    ),
    writingGroup:
      typeof parsed.writingGroup === "string" ? parsed.writingGroup : null,
    generation:
      typeof parsed.generation === "number" && parsed.generation >= 0
        ? parsed.generation
        : 0,
  };
}

function parseRecord(
  node: {
    id: string;
    handle: string;
    fields: Array<{ key: string; value: string | null }>;
  },
  version: {
    shopId: string;
    hasVersion: boolean;
    deleting: boolean;
    marker: "deleting" | "abandoned" | null;
    creatingAt: string | null;
    compareDigests: Record<string, string | null>;
    fields: Record<string, string>;
  },
): ImportBatchRecord {
  const stored = fieldMap(node.fields);
  // Absence of state is not a submission snapshot. Visible status,
  // progress and results come only from the state metafields.
  const visible = version.hasVersion ? version.fields : {};
  const operations = readChunks(stored, chunkKeys("operations")) as ImportOperation[];
  const results = readChunks(visible, chunkKeys("results")) as ImportItemResult[];
  const status =
    visible.status === "complete" || visible.status === "failed"
      ? visible.status
      : "processing";
  return {
    id: node.handle,
    handle: node.handle,
    metaobjectId: node.id,
    status,
    createdAt: stored.created_at ?? "",
    caller: stored.caller ?? "",
    shop: stored.shop ?? "",
    validateOnly: stored.validate_only === "true",
    itemCount: Number(stored.item_count ?? operations.length),
    operations,
    results,
    progress: parseProgress(visible.progress),
    shopId: version.shopId,
    hasVersion: version.hasVersion,
    deleting: version.deleting,
    marker: version.marker,
    creatingAt: version.creatingAt,
    compareDigests: version.compareDigests,
  };
}

function emptyDigests(): Record<string, string | null> {
  const digests: Record<string, string | null> = {};
  for (const key of ["status", "progress", ...chunkKeys("results")]) {
    digests[key] = null;
  }
  return digests;
}

async function readShopId(
  admin: AdminGraphqlClient,
  request: AdminRequest,
): Promise<string> {
  const data = await request<{ shop: { id: string } }>(admin, SHOP_QUERY);
  return data.shop.id;
}

function visibleMetafields(record: ImportBatchRecord): Array<{
  ownerId: string;
  namespace: string;
  key: string;
  type: string;
  value: string;
  compareDigest: string | null;
}> {
  const keys = versionFieldKeys(record.handle);
  const resultChunks = chunkJson(record.results);
  const values = [
    { key: keys[0]!, type: "single_line_text_field", value: record.status, digestKey: "status" },
    {
      key: keys[1]!,
      type: "json",
      value: JSON.stringify(record.progress),
      digestKey: "progress",
    },
    ...chunkKeys("results").map((digestKey, index) => ({
      key: keys[index + 2]!,
      type: "json",
      value: resultChunks[index] ?? "[]",
      digestKey,
    })),
  ];
  return values.map((field) => ({
    ownerId: record.shopId,
    namespace: IMPORT_BATCH_VERSION_NAMESPACE,
    key: field.key,
    type: field.type,
    value: field.value,
    compareDigest: record.compareDigests[field.digestKey] ?? null,
  }));
}

async function writeMarker(
  admin: AdminGraphqlClient,
  record: Pick<ImportBatchRecord, "shopId" | "handle">,
  key: string,
  value: string,
  request: AdminRequest,
): Promise<void> {
  const result = await request<{
    metafieldsSet: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_MARKER_MUTATION, {
    metafields: [
      {
        ownerId: record.shopId,
        namespace: IMPORT_BATCH_VERSION_NAMESPACE,
        key,
        type: "single_line_text_field",
        value,
        compareDigest: null,
      },
    ],
  });
  if (
    result.metafieldsSet.userErrors.length &&
    !result.metafieldsSet.userErrors.every((error) => error.code === "STALE_OBJECT")
  ) {
    throw new Error(
      result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
    );
  }
}

async function deleteMarkers(
  admin: AdminGraphqlClient,
  record: Pick<ImportBatchRecord, "shopId" | "handle">,
  keys: string[],
  request: AdminRequest,
): Promise<void> {
  const deleted = await request<{
    metafieldsDelete: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, DELETE_MARKER_MUTATION, {
    metafields: keys.map((key) => ({
      ownerId: record.shopId,
      namespace: IMPORT_BATCH_VERSION_NAMESPACE,
      key,
    })),
  });
  if (deleted.metafieldsDelete.userErrors.length) {
    throw new Error(
      deleted.metafieldsDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
}

export async function releaseCreatingMarker(
  admin: AdminGraphqlClient,
  record: Pick<ImportBatchRecord, "shopId" | "handle">,
  request: AdminRequest = adminJson,
): Promise<void> {
  // State is already committed. A leftover creating marker is housekeeping
  // for a later sweep, and must not fail the submission.
  try {
    await deleteMarkers(
      admin,
      record,
      [creatingFieldKey(record.handle)],
      request,
    );
  } catch (error) {
    logError("import_batch_creating_marker_delete_failed", {
      handle: record.handle,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function writeBatchVersion(
  admin: AdminGraphqlClient,
  record: ImportBatchRecord,
  request: AdminRequest,
): Promise<"written" | "stale"> {
  record.progress.generation += 1;
  const metafields = visibleMetafields(record);
  const result = await request<{
    metafieldsSet: {
      metafields: Array<{ key: string; compareDigest: string } | null> | null;
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_VERSION_MUTATION, { metafields });
  if (!result.metafieldsSet.userErrors.length) {
    const keys = versionFieldKeys(record.handle);
    const digestKeys = ["status", "progress", ...chunkKeys("results")];
    for (const field of result.metafieldsSet.metafields ?? []) {
      if (!field) continue;
      const index = keys.indexOf(field.key);
      if (index >= 0) {
        record.compareDigests[digestKeys[index]!] = field.compareDigest;
      }
    }
    record.hasVersion = true;
    return "written";
  }
  if (
    result.metafieldsSet.userErrors.some((error) => error.code === "STALE_OBJECT")
  ) {
    record.progress.generation -= 1;
    return "stale";
  }
  throw new Error(
    result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

export async function createImportBatch(
  admin: AdminGraphqlClient,
  input: {
    handle: string;
    caller: string;
    shop: string;
    validateOnly: boolean;
    createdAt: string;
    operations: ImportOperation[];
  },
  request: AdminRequest = adminJson,
): Promise<ImportBatchRecord> {
  await ensureImportBatchDefinition(admin, request);
  const shopId = await readShopId(admin, request);
  await writeMarker(
    admin,
    { shopId, handle: input.handle },
    creatingFieldKey(input.handle),
    input.createdAt,
    request,
  );
  const result = await request<{
    metaobjectCreate: {
      metaobject: { id: string; handle: string } | null;
      userErrors: Array<{ message: string }>;
    };
  }>(admin, CREATE_MUTATION, {
    metaobject: {
      type: IMPORT_BATCH_TYPE,
      handle: input.handle,
      fields: [
        { key: "status", value: "processing" },
        { key: "created_at", value: input.createdAt },
        { key: "item_count", value: String(input.operations.length) },
        { key: "caller", value: input.caller },
        { key: "shop", value: input.shop },
        { key: "validate_only", value: input.validateOnly ? "true" : "false" },
        {
          key: "progress",
          value: JSON.stringify({
            completedGroups: [],
            writingGroup: null,
            generation: 0,
          }),
        },
        ...chunkFields("operations", chunkJson(input.operations)),
        ...chunkFields("results", chunkJson([])),
      ],
    },
  });
  if (result.metaobjectCreate.userErrors.length || !result.metaobjectCreate.metaobject) {
    await deleteMarkers(
      admin,
      { shopId, handle: input.handle },
      [creatingFieldKey(input.handle)],
      request,
    );
    throw new Error(
      result.metaobjectCreate.userErrors.map((error) => error.message).join("; ") ||
        "import batch was not created",
    );
  }
  const record: ImportBatchRecord = {
    id: result.metaobjectCreate.metaobject.handle,
    handle: result.metaobjectCreate.metaobject.handle,
    metaobjectId: result.metaobjectCreate.metaobject.id,
    status: "processing",
    createdAt: input.createdAt,
    caller: input.caller,
    shop: input.shop,
    validateOnly: input.validateOnly,
    itemCount: input.operations.length,
    operations: input.operations,
    results: [],
    progress: { completedGroups: [], writingGroup: null, generation: 0 },
    shopId,
    hasVersion: false,
    deleting: false,
    marker: null,
    creatingAt: input.createdAt,
    compareDigests: emptyDigests(),
  };
  try {
    const created = await writeBatchVersion(admin, record, request);
    if (created === "stale") {
      const existing = await readImportBatch(admin, record.handle, request);
      if (existing?.hasVersion && !existing.deleting) {
        await releaseCreatingMarker(admin, record, request);
        existing.creatingAt = null;
        return existing;
      }
      throw new Error("import batch version was not created");
    }
  } catch (error) {
    const existing = await readImportBatch(admin, record.handle, request);
    if (existing?.hasVersion && !existing.deleting) {
      await releaseCreatingMarker(admin, record, request);
      existing.creatingAt = null;
      return existing;
    }
    await deleteUnstartedImportBatch(admin, record, request);
    throw error;
  }
  await releaseCreatingMarker(admin, record, request);
  record.creatingAt = null;
  return record;
}

export async function readImportBatch(
  admin: AdminGraphqlClient,
  handle: string,
  request: AdminRequest = adminJson,
): Promise<ImportBatchRecord | null> {
  await ensureImportBatchDefinition(admin, request);
  const data = await request<{
    shop: VersionRead;
    metaobjectByHandle: {
      id: string;
      handle: string;
      fields: Array<{ key: string; value: string | null }>;
    } | null;
  }>(admin, BY_HANDLE_QUERY, {
    handle: { type: IMPORT_BATCH_TYPE, handle },
    ...versionReadVariables(handle),
  });
  if (!data.metaobjectByHandle) return null;
  const version = versionSnapshot(data.shop);
  const markerValue = data.shop.deleting?.value ?? null;
  return parseRecord(data.metaobjectByHandle, {
    shopId: data.shop.id,
    deleting: data.shop.deleting != null,
    marker:
      markerValue === "abandoned"
        ? "abandoned"
        : data.shop.deleting != null
          ? "deleting"
          : null,
    creatingAt: data.shop.creating?.value ?? null,
    ...version,
  });
}

export async function writeImportBatchProgress(
  admin: AdminGraphqlClient,
  record: ImportBatchRecord,
  request: AdminRequest = adminJson,
): Promise<"written" | "stale"> {
  // Visible state lives only in the shop metafields. One metafieldsSet
  // updates status, progress and results together, and only if every
  // digest still matches the read this write was computed from.
  return writeBatchVersion(admin, record, request);
}

export async function writeImportGroupCommit(
  admin: AdminGraphqlClient,
  record: ImportBatchRecord,
  stored: CustomerListSnapshot,
  items: SavedItem[],
  request: AdminRequest = adminJson,
): Promise<"written" | "stale"> {
  const value = serializeSavedItems(items);
  if (fieldByteSize(value) > FIELD_SIZE_GUARD_BYTES) {
    throw new SavedItemsError(
      `saved-items field would exceed the ${FIELD_SIZE_GUARD_BYTES} byte guard`,
    );
  }
  record.progress.generation += 1;
  const metafields = [
    {
      ownerId: stored.customerGid,
      namespace: LIST_NAMESPACE,
      key: stored.key,
      type: "json",
      value,
      compareDigest: stored.compareDigest,
    },
    ...visibleMetafields(record),
  ];
  const result = await request<{
    metafieldsSet: {
      metafields: Array<{
        key: string;
        namespace?: string | null;
        compareDigest: string;
      } | null> | null;
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_GROUP_MUTATION, { metafields });
  if (!result.metafieldsSet.userErrors.length) {
    const keys = versionFieldKeys(record.handle);
    const digestKeys = ["status", "progress", ...chunkKeys("results")];
    for (const field of result.metafieldsSet.metafields ?? []) {
      if (!field) continue;
      const index = keys.indexOf(field.key);
      if (index >= 0) {
        record.compareDigests[digestKeys[index]!] = field.compareDigest;
      }
    }
    record.hasVersion = true;
    return "written";
  }
  record.progress.generation -= 1;
  if (
    result.metafieldsSet.userErrors.some((error) => error.code === "STALE_OBJECT")
  ) {
    return "stale";
  }
  throw new Error(
    result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

export async function listImportBatches(
  admin: AdminGraphqlClient,
  request: AdminRequest = adminJson,
): Promise<ImportBatchRecord[]> {
  await ensureImportBatchDefinition(admin, request);
  const records: ImportBatchRecord[] = [];
  let cursor: string | null = null;
  let hasNextPage = true;
  while (hasNextPage) {
    const data: {
      shop: { id: string };
      metaobjects: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          id: string;
          handle: string;
          fields: Array<{ key: string; value: string | null }>;
        }>;
      };
    } = await request(admin, LIST_QUERY, {
      type: IMPORT_BATCH_TYPE,
      cursor,
    });
    for (const node of data.metaobjects.nodes) {
      records.push(
        parseRecord(node, {
          shopId: data.shop.id,
          hasVersion: false,
          deleting: false,
          marker: null,
          creatingAt: null,
          compareDigests: emptyDigests(),
          fields: {},
        }),
      );
    }
    hasNextPage = data.metaobjects.pageInfo.hasNextPage;
    cursor = data.metaobjects.pageInfo.endCursor;
  }
  return records;
}

export async function listImportBatchStateIndex(
  admin: AdminGraphqlClient,
  request: AdminRequest = adminJson,
): Promise<
  Map<
    string,
    {
      status?: string;
      marker: "deleting" | "abandoned" | null;
      creatingAt: string | null;
    }
  >
> {
  await ensureImportBatchDefinition(admin, request);
  const index = new Map<
    string,
    {
      status?: string;
      marker: "deleting" | "abandoned" | null;
      creatingAt: string | null;
    }
  >();
  let cursor: string | null = null;
  let hasNextPage = true;
  while (hasNextPage) {
    const data: {
      shop: {
        metafields: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ key: string; value: string | null }>;
        };
      };
    } = await request(admin, STATE_INDEX_QUERY, { cursor });
    for (const node of data.shop.metafields.nodes) {
      const key = node.key;
      const handle = key.replace(/_[snx]$/, "");
      if (handle === key || !handle.startsWith("imp-")) continue;
      const current = index.get(handle) ?? {
        marker: null,
        creatingAt: null,
      };
      if (key.endsWith("_s") && node.value) current.status = node.value;
      if (key.endsWith("_x")) {
        current.marker = node.value === "abandoned" ? "abandoned" : "deleting";
      }
      if (key.endsWith("_n")) current.creatingAt = node.value;
      index.set(handle, current);
    }
    hasNextPage = data.shop.metafields.pageInfo.hasNextPage;
    cursor = data.shop.metafields.pageInfo.endCursor;
  }
  return index;
}

function abandonedClaimMetafields(
  record: Pick<ImportBatchRecord, "shopId" | "handle">,
): Array<{
  ownerId: string;
  namespace: string;
  key: string;
  type: string;
  value: string;
  compareDigest: null;
}> {
  const keys = versionFieldKeys(record.handle);
  return [
    {
      ownerId: record.shopId,
      namespace: IMPORT_BATCH_VERSION_NAMESPACE,
      key: keys[0]!,
      type: "single_line_text_field",
      value: "failed",
      compareDigest: null,
    },
    {
      ownerId: record.shopId,
      namespace: IMPORT_BATCH_VERSION_NAMESPACE,
      key: keys[1]!,
      type: "json",
      value: JSON.stringify({
        completedGroups: [],
        writingGroup: null,
        generation: 0,
      }),
      compareDigest: null,
    },
    ...keys.slice(2).map((key) => ({
      ownerId: record.shopId,
      namespace: IMPORT_BATCH_VERSION_NAMESPACE,
      key,
      type: "json",
      value: "[]",
      compareDigest: null,
    })),
    {
      ownerId: record.shopId,
      namespace: IMPORT_BATCH_VERSION_NAMESPACE,
      key: deletingFieldKey(record.handle),
      type: "single_line_text_field",
      value: "abandoned",
      compareDigest: null,
    },
  ];
}

async function finishAbandonedImportBatch(
  admin: AdminGraphqlClient,
  record: Pick<ImportBatchRecord, "metaobjectId" | "handle" | "shopId">,
  request: AdminRequest,
): Promise<void> {
  // The claim already made the version fields exist, so a delayed creator
  // cannot recreate them. Keep those tombstones after the metaobject goes.
  const result = await request<{
    metaobjectDelete: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, DELETE_MUTATION, { id: record.metaobjectId });
  if (result.metaobjectDelete.userErrors.length) {
    throw new Error(
      result.metaobjectDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
  try {
    await deleteMarkers(
      admin,
      record,
      [creatingFieldKey(record.handle)],
      request,
    );
  } catch (error) {
    logError("import_batch_creating_marker_delete_failed", {
      handle: record.handle,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function deleteUnstartedImportBatch(
  admin: AdminGraphqlClient,
  record: Pick<ImportBatchRecord, "metaobjectId" | "handle" | "shopId">,
  request: AdminRequest = adminJson,
): Promise<ImportBatchRecord | null> {
  // Claim with compareDigest null on the version fields. That write lands
  // only while the batch is still version-less. A creator that already
  // committed state makes this mutation fail and change nothing.
  const claimed = await request<{
    metafieldsSet: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CLAIM_MUTATION, {
    metafields: abandonedClaimMetafields(record),
  });
  if (claimed.metafieldsSet.userErrors.length) {
    if (
      claimed.metafieldsSet.userErrors.some(
        (error) => error.code === "STALE_OBJECT",
      )
    ) {
      return readImportBatch(admin, record.handle, request);
    }
    throw new Error(
      claimed.metafieldsSet.userErrors.map((error) => error.message).join("; "),
    );
  }
  await finishAbandonedImportBatch(admin, record, request);
  return null;
}

export async function finishClaimedImportBatch(
  admin: AdminGraphqlClient,
  record: Pick<ImportBatchRecord, "metaobjectId" | "handle" | "shopId">,
  request: AdminRequest = adminJson,
): Promise<void> {
  const latest = await readImportBatch(admin, record.handle, request);
  if (!latest) return;
  // Retention deletion and a cleanup claim share the `_x` key but not
  // the finish path. Only an abandoned claim on a batch that never held
  // results may delete the metaobject and keep the tombstone fields.
  if (latest.marker !== "abandoned") return;
  if (latest.status === "complete" || latest.results.length > 0) return;
  await finishAbandonedImportBatch(admin, latest, request);
}

export async function deleteImportBatch(
  admin: AdminGraphqlClient,
  record: Pick<ImportBatchRecord, "metaobjectId" | "handle" | "shopId">,
  request: AdminRequest = adminJson,
): Promise<void> {
  // Mark deletion before removing state, so a missing state metafield
  // cannot be mistaken for a submission that never started.
  await writeMarker(
    admin,
    record,
    deletingFieldKey(record.handle),
    "deleting",
    request,
  );
  const deleted = await request<{
    metafieldsDelete: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, DELETE_VERSION_MUTATION, {
    metafields: versionFieldKeys(record.handle).map((key) => ({
      ownerId: record.shopId,
      namespace: IMPORT_BATCH_VERSION_NAMESPACE,
      key,
    })),
  });
  if (deleted.metafieldsDelete.userErrors.length) {
    throw new Error(
      deleted.metafieldsDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
  const result = await request<{
    metaobjectDelete: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, DELETE_MUTATION, { id: record.metaobjectId });
  if (result.metaobjectDelete.userErrors.length) {
    throw new Error(
      result.metaobjectDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
  await deleteMarkers(
    admin,
    record,
    [creatingFieldKey(record.handle), deletingFieldKey(record.handle)],
    request,
  );
}

const UPDATE_OPERATIONS = `#graphql
  mutation RewriteImportOperations($id: ID!, $metaobject: MetaobjectUpdateInput!) {
    metaobjectUpdate(id: $id, metaobject: $metaobject) {
      userErrors { message }
    }
  }
`;

export async function rewriteImportOperations(
  admin: AdminGraphqlClient,
  record: ImportBatchRecord,
  operations: ImportOperation[],
  request: AdminRequest = adminJson,
): Promise<void> {
  const chunks = chunkJson(operations);
  const updated = await request<{
    metaobjectUpdate: { userErrors: Array<{ message: string }> };
  }>(admin, UPDATE_OPERATIONS, {
    id: record.metaobjectId,
    metaobject: {
      fields: chunkFields("operations", chunks),
    },
  });
  if (updated.metaobjectUpdate.userErrors.length) {
    throw new Error(
      updated.metaobjectUpdate.userErrors.map((error) => error.message).join("; "),
    );
  }
}
