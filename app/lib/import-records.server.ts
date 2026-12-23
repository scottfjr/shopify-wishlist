import { adminJson, type AdminGraphqlClient } from "./admin";
import type { AdminRequest } from "./saved-items.server";
import type { ImportOperation } from "./import-validate.server";

export const IMPORT_BATCH_TYPE = "$app:import_batch";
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
  progress: { completedGroups: string[]; writingGroup: string | null };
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

const UPDATE_MUTATION = `#graphql
  mutation UpdateImportBatch($id: ID!, $metaobject: MetaobjectUpdateInput!) {
    metaobjectUpdate(id: $id, metaobject: $metaobject) {
      metaobject {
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

const BY_HANDLE_QUERY = `#graphql
  query ImportBatchByHandle($handle: MetaobjectHandleInput!) {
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

function fieldMap(
  fields: Array<{ key: string; value: string | null }>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    if (field.value != null) out[field.key] = field.value;
  }
  return out;
}

function chunkJson(value: unknown): string[] {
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

function parseRecord(node: {
  id: string;
  handle: string;
  fields: Array<{ key: string; value: string | null }>;
}): ImportBatchRecord {
  const fields = fieldMap(node.fields);
  const operations = readChunks(fields, chunkKeys("operations")) as ImportOperation[];
  const results = readChunks(fields, chunkKeys("results")) as ImportItemResult[];
  let progress = {
    completedGroups: [] as string[],
    writingGroup: null as string | null,
  };
  if (fields.progress) {
    const parsed = JSON.parse(fields.progress) as {
      completedGroups?: unknown;
      writingGroup?: unknown;
    };
    if (Array.isArray(parsed.completedGroups)) {
      progress = {
        completedGroups: parsed.completedGroups.filter(
          (entry): entry is string => typeof entry === "string",
        ),
        writingGroup:
          typeof parsed.writingGroup === "string" ? parsed.writingGroup : null,
      };
    }
  }
  const status =
    fields.status === "complete" || fields.status === "failed"
      ? fields.status
      : "processing";
  return {
    id: node.handle,
    handle: node.handle,
    metaobjectId: node.id,
    status,
    createdAt: fields.created_at ?? "",
    caller: fields.caller ?? "",
    shop: fields.shop ?? "",
    validateOnly: fields.validate_only === "true",
    itemCount: Number(fields.item_count ?? operations.length),
    operations,
    results,
    progress,
  };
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
          value: JSON.stringify({ completedGroups: [], writingGroup: null }),
        },
        ...chunkFields("operations", chunkJson(input.operations)),
        ...chunkFields("results", chunkJson([])),
      ],
    },
  });
  if (result.metaobjectCreate.userErrors.length || !result.metaobjectCreate.metaobject) {
    throw new Error(
      result.metaobjectCreate.userErrors.map((error) => error.message).join("; ") ||
        "import batch was not created",
    );
  }
  return {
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
    progress: { completedGroups: [], writingGroup: null },
  };
}

export async function readImportBatch(
  admin: AdminGraphqlClient,
  handle: string,
  request: AdminRequest = adminJson,
): Promise<ImportBatchRecord | null> {
  await ensureImportBatchDefinition(admin, request);
  const data = await request<{
    metaobjectByHandle: {
      id: string;
      handle: string;
      fields: Array<{ key: string; value: string | null }>;
    } | null;
  }>(admin, BY_HANDLE_QUERY, {
    handle: { type: IMPORT_BATCH_TYPE, handle },
  });
  if (!data.metaobjectByHandle) return null;
  return parseRecord(data.metaobjectByHandle);
}

export async function writeImportBatchProgress(
  admin: AdminGraphqlClient,
  record: ImportBatchRecord,
  request: AdminRequest = adminJson,
): Promise<void> {
  const result = await request<{
    metaobjectUpdate: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, UPDATE_MUTATION, {
    id: record.metaobjectId,
    metaobject: {
      fields: [
        { key: "status", value: record.status },
        { key: "progress", value: JSON.stringify(record.progress) },
        ...chunkFields("results", chunkJson(record.results)),
      ],
    },
  });
  if (result.metaobjectUpdate.userErrors.length) {
    throw new Error(
      result.metaobjectUpdate.userErrors.map((error) => error.message).join("; "),
    );
  }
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
      records.push(parseRecord(node));
    }
    hasNextPage = data.metaobjects.pageInfo.hasNextPage;
    cursor = data.metaobjects.pageInfo.endCursor;
  }
  return records;
}

export async function deleteImportBatch(
  admin: AdminGraphqlClient,
  metaobjectId: string,
  request: AdminRequest = adminJson,
): Promise<void> {
  const result = await request<{
    metaobjectDelete: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, DELETE_MUTATION, { id: metaobjectId });
  if (result.metaobjectDelete.userErrors.length) {
    throw new Error(
      result.metaobjectDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
}
