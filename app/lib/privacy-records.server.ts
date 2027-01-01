import { randomUUID } from "node:crypto";
import { adminJson, type AdminGraphqlClient } from "./admin";
import { settleDefinitionCreate } from "./definition-create.server";
import { logError } from "./log.server";

export const DATA_REQUEST_TYPE = "$app:data_request";
export const ERASURE_JOB_TYPE = "$app:erasure_job";
export const EXPIRY_OUTCOME_TYPE = "$app:expiry_outcome";
export const REDACTED_MARKER = "redacted";
export const DATA_REQUEST_DUE_DAYS = 30;

export type DataRequestRecord = {
  id: string;
  handle: string;
  shop: string;
  receivedAt: string;
  dueAt: string;
  customerId: string | null;
  email: string | null;
  phone: string | null;
  match: "customer_id" | "email_unique" | "not_determinable" | "lookup_failed";
  categories: string[];
};

export type ErasureJobStatus = "pending" | "complete" | "failed";

export type ErasureJobRecord = {
  id: string;
  handle: string;
  shop: string;
  receivedAt: string;
  customerId: string | null;
  email: string | null;
  status: ErasureJobStatus;
  lastError: string | null;
};

export type ExpiryOutcomeRecord = {
  id: string;
  occurredAt: string;
  status: "complete" | "incomplete" | "failed";
  actor: string;
  error: string | null;
};

const DEFINITION_QUERY = `#graphql
  query PrivacyDefinition($type: String!) {
    metaobjectDefinitionByType(type: $type) { id }
  }
`;

const CREATE_DEFINITION = `#graphql
  mutation EnsurePrivacyDefinition($definition: MetaobjectDefinitionCreateInput!) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition { id }
      userErrors { field message code }
    }
  }
`;

const CREATE_ENTRY = `#graphql
  mutation CreatePrivacyEntry($metaobject: MetaobjectCreateInput!) {
    metaobjectCreate(metaobject: $metaobject) {
      metaobject { id handle }
      userErrors { field message code }
    }
  }
`;

const UPDATE_ENTRY = `#graphql
  mutation UpdatePrivacyEntry($id: ID!, $metaobject: MetaobjectUpdateInput!) {
    metaobjectUpdate(id: $id, metaobject: $metaobject) {
      metaobject { id }
      userErrors { field message code }
    }
  }
`;

const DELETE_ENTRY = `#graphql
  mutation DeletePrivacyEntry($id: ID!) {
    metaobjectDelete(id: $id) {
      deletedId
      userErrors { message code }
    }
  }
`;

const LIST_ENTRIES = `#graphql
  query ListPrivacyEntries($type: String!, $cursor: String) {
    metaobjects(type: $type, first: 50, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { id handle fields { key value } }
    }
  }
`;

function fieldMap(
  fields: Array<{ key: string; value: string | null }>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    if (field.value != null) out[field.key] = field.value;
  }
  return out;
}

type AdminRequest = <T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
) => Promise<T>;

async function ensureDefinition(
  admin: AdminGraphqlClient,
  type: string,
  name: string,
  description: string,
  fieldDefinitions: Array<Record<string, unknown>>,
  request: AdminRequest = adminJson,
): Promise<void> {
  const existing = await request<{
    metaobjectDefinitionByType: { id: string } | null;
  }>(admin, DEFINITION_QUERY, { type });
  if (existing.metaobjectDefinitionByType?.id) return;
  const created = await request<{
    metaobjectDefinitionCreate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CREATE_DEFINITION, {
    definition: {
      type,
      name,
      description,
      access: { admin: "MERCHANT_READ" },
      fieldDefinitions,
    },
  });
  settleDefinitionCreate(type, created.metaobjectDefinitionCreate.userErrors);
}

async function listNodes(
  admin: AdminGraphqlClient,
  type: string,
): Promise<Array<{ id: string; handle: string; fields: Record<string, string> }>> {
  const nodes: Array<{
    id: string;
    handle: string;
    fields: Record<string, string>;
  }> = [];
  let cursor: string | null = null;
  for (;;) {
    const data: {
      metaobjects: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          id: string;
          handle: string;
          fields: Array<{ key: string; value: string | null }>;
        }>;
      };
    } = await adminJson(admin, LIST_ENTRIES, { type, cursor });
    for (const node of data.metaobjects.nodes) {
      nodes.push({
        id: node.id,
        handle: node.handle,
        fields: fieldMap(node.fields),
      });
    }
    if (!data.metaobjects.pageInfo.hasNextPage) break;
    cursor = data.metaobjects.pageInfo.endCursor;
  }
  return nodes;
}

export async function ensureDataRequestDefinition(
  admin: AdminGraphqlClient,
): Promise<void> {
  await ensureDefinition(
    admin,
    DATA_REQUEST_TYPE,
    "Data request",
    "Append-only GDPR data request record",
    [
      { key: "shop", name: "Shop", type: "single_line_text_field", required: true },
      { key: "received_at", name: "Received at", type: "date_time", required: true },
      { key: "due_at", name: "Due at", type: "date_time", required: true },
      { key: "customer_id", name: "Customer ID", type: "single_line_text_field" },
      { key: "email", name: "Email", type: "single_line_text_field" },
      { key: "phone", name: "Phone", type: "single_line_text_field" },
      { key: "match", name: "Match", type: "single_line_text_field", required: true },
      { key: "categories", name: "Categories", type: "json", required: true },
    ],
  );
}

export async function ensureErasureJobDefinition(
  admin: AdminGraphqlClient,
): Promise<void> {
  await ensureDefinition(
    admin,
    ERASURE_JOB_TYPE,
    "Erasure job",
    "Customer erasure job recorded by a redact webhook",
    [
      { key: "shop", name: "Shop", type: "single_line_text_field", required: true },
      { key: "received_at", name: "Received at", type: "date_time", required: true },
      { key: "customer_id", name: "Customer ID", type: "single_line_text_field" },
      { key: "email", name: "Email", type: "single_line_text_field" },
      { key: "status", name: "Status", type: "single_line_text_field", required: true },
      { key: "last_error", name: "Last error", type: "single_line_text_field" },
    ],
  );
}

export async function ensureExpiryOutcomeDefinition(
  admin: AdminGraphqlClient,
  request: AdminRequest = adminJson,
): Promise<void> {
  await ensureDefinition(
    admin,
    EXPIRY_OUTCOME_TYPE,
    "Expiry outcome",
    "Durable expiry run outcome, including failures",
    [
      { key: "occurred_at", name: "Occurred at", type: "date_time", required: true },
      { key: "status", name: "Status", type: "single_line_text_field", required: true },
      { key: "actor", name: "Actor", type: "single_line_text_field", required: true },
      { key: "error", name: "Error", type: "single_line_text_field" },
    ],
    request,
  );
}

function dueAtFrom(receivedAt: string): string {
  const ms = Date.parse(receivedAt);
  return new Date(ms + DATA_REQUEST_DUE_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

export async function appendDataRequest(
  admin: AdminGraphqlClient,
  input: Omit<DataRequestRecord, "id" | "handle" | "dueAt"> & { dueAt?: string },
): Promise<DataRequestRecord> {
  await ensureDataRequestDefinition(admin);
  const handle = randomUUID();
  const dueAt = input.dueAt ?? dueAtFrom(input.receivedAt);
  const created = await adminJson<{
    metaobjectCreate: {
      metaobject: { id: string; handle: string } | null;
      userErrors: Array<{ message: string }>;
    };
  }>(admin, CREATE_ENTRY, {
    metaobject: {
      type: DATA_REQUEST_TYPE,
      handle,
      fields: [
        { key: "shop", value: input.shop },
        { key: "received_at", value: input.receivedAt },
        { key: "due_at", value: dueAt },
        { key: "customer_id", value: input.customerId ?? "" },
        { key: "email", value: input.email ?? "" },
        { key: "phone", value: input.phone ?? "" },
        { key: "match", value: input.match },
        { key: "categories", value: JSON.stringify(input.categories) },
      ],
    },
  });
  if (
    created.metaobjectCreate.userErrors.length ||
    !created.metaobjectCreate.metaobject
  ) {
    throw new Error(
      created.metaobjectCreate.userErrors.map((error) => error.message).join("; ") ||
        "data request create failed",
    );
  }
  return {
    id: created.metaobjectCreate.metaobject.id,
    handle: created.metaobjectCreate.metaobject.handle,
    shop: input.shop,
    receivedAt: input.receivedAt,
    dueAt,
    customerId: input.customerId,
    email: input.email,
    phone: input.phone,
    match: input.match,
    categories: input.categories,
  };
}

export async function listDataRequests(
  admin: AdminGraphqlClient,
): Promise<DataRequestRecord[]> {
  await ensureDataRequestDefinition(admin);
  const nodes = await listNodes(admin, DATA_REQUEST_TYPE);
  return nodes
    .map((node) => {
      let categories: string[] = [];
      try {
        const parsed = JSON.parse(node.fields.categories ?? "[]") as unknown;
        if (Array.isArray(parsed)) {
          categories = parsed.filter((entry): entry is string => typeof entry === "string");
        }
      } catch (error) {
        logError("data_request_unreadable", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const match = node.fields.match;
      return {
        id: node.id,
        handle: node.handle,
        shop: node.fields.shop ?? "",
        receivedAt: node.fields.received_at ?? "",
        dueAt: node.fields.due_at ?? "",
        customerId: node.fields.customer_id || null,
        email: node.fields.email || null,
        phone: node.fields.phone || null,
        match:
          match === "email_unique" ||
          match === "not_determinable" ||
          match === "lookup_failed"
            ? match
            : "customer_id",
        categories,
      } satisfies DataRequestRecord;
    })
    .sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
}

export async function deidentifyDataRequests(
  admin: AdminGraphqlClient,
  customerId: string,
  email?: string | null,
): Promise<void> {
  const requests = await listDataRequests(admin);
  const wantedEmail = email?.trim().toLowerCase() || null;
  for (const request of requests) {
    const unresolved = !request.customerId;
    const emailMatch =
      unresolved &&
      Boolean(wantedEmail) &&
      Boolean(request.email) &&
      request.email!.trim().toLowerCase() === wantedEmail;
    if (request.customerId !== customerId && !emailMatch) continue;
    const updated = await adminJson<{
      metaobjectUpdate: { userErrors: Array<{ message: string }> };
    }>(admin, UPDATE_ENTRY, {
      id: request.id,
      metaobject: {
        fields: [
          { key: "customer_id", value: REDACTED_MARKER },
          { key: "email", value: REDACTED_MARKER },
          { key: "phone", value: REDACTED_MARKER },
        ],
      },
    });
    if (updated.metaobjectUpdate.userErrors.length) {
      throw new Error(
        updated.metaobjectUpdate.userErrors.map((error) => error.message).join("; "),
      );
    }
  }
}

export async function appendErasureJob(
  admin: AdminGraphqlClient,
  input: {
    shop: string;
    receivedAt: string;
    customerId: string | null;
    email: string | null;
  },
): Promise<ErasureJobRecord> {
  await ensureErasureJobDefinition(admin);
  const handle = randomUUID();
  const created = await adminJson<{
    metaobjectCreate: {
      metaobject: { id: string; handle: string } | null;
      userErrors: Array<{ message: string }>;
    };
  }>(admin, CREATE_ENTRY, {
    metaobject: {
      type: ERASURE_JOB_TYPE,
      handle,
      fields: [
        { key: "shop", value: input.shop },
        { key: "received_at", value: input.receivedAt },
        { key: "customer_id", value: input.customerId ?? "" },
        { key: "email", value: input.email ?? "" },
        { key: "status", value: "pending" },
        { key: "last_error", value: "" },
      ],
    },
  });
  if (
    created.metaobjectCreate.userErrors.length ||
    !created.metaobjectCreate.metaobject
  ) {
    throw new Error(
      created.metaobjectCreate.userErrors.map((error) => error.message).join("; ") ||
        "erasure job create failed",
    );
  }
  return {
    id: created.metaobjectCreate.metaobject.id,
    handle: created.metaobjectCreate.metaobject.handle,
    shop: input.shop,
    receivedAt: input.receivedAt,
    customerId: input.customerId,
    email: input.email,
    status: "pending",
    lastError: null,
  };
}

export async function listErasureJobs(
  admin: AdminGraphqlClient,
): Promise<ErasureJobRecord[]> {
  await ensureErasureJobDefinition(admin);
  const nodes = await listNodes(admin, ERASURE_JOB_TYPE);
  return nodes
    .map((node) => {
      const status = node.fields.status;
      return {
        id: node.id,
        handle: node.handle,
        shop: node.fields.shop ?? "",
        receivedAt: node.fields.received_at ?? "",
        customerId: node.fields.customer_id || null,
        email: node.fields.email || null,
        status:
          status === "complete" || status === "failed" ? status : "pending",
        lastError: node.fields.last_error || null,
      } satisfies ErasureJobRecord;
    })
    .sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
}

export async function updateErasureJob(
  admin: AdminGraphqlClient,
  job: ErasureJobRecord,
  status: ErasureJobStatus,
  lastError: string | null,
): Promise<void> {
  const identity =
    status === "complete"
      ? { customerId: REDACTED_MARKER, email: REDACTED_MARKER }
      : { customerId: job.customerId ?? "", email: job.email ?? "" };
  const updated = await adminJson<{
    metaobjectUpdate: { userErrors: Array<{ message: string }> };
  }>(admin, UPDATE_ENTRY, {
    id: job.id,
    metaobject: {
      fields: [
        { key: "status", value: status },
        { key: "last_error", value: lastError ?? "" },
        { key: "customer_id", value: identity.customerId },
        { key: "email", value: identity.email },
      ],
    },
  });
  if (updated.metaobjectUpdate.userErrors.length) {
    throw new Error(
      updated.metaobjectUpdate.userErrors.map((error) => error.message).join("; "),
    );
  }
}

export async function deleteMetaobjectsOfType(
  admin: AdminGraphqlClient,
  type: string,
): Promise<void> {
  const nodes = await listNodes(admin, type);
  for (const node of nodes) {
    const deleted = await adminJson<{
      metaobjectDelete: {
        deletedId: string | null;
        userErrors: Array<{ message: string }>;
      };
    }>(admin, DELETE_ENTRY, { id: node.id });
    if (deleted.metaobjectDelete.userErrors.length) {
      throw new Error(
        deleted.metaobjectDelete.userErrors.map((error) => error.message).join("; "),
      );
    }
  }
}

export async function appendExpiryOutcome(
  admin: AdminGraphqlClient,
  input: {
    status: ExpiryOutcomeRecord["status"];
    actor: string;
    error?: string | null;
    occurredAt?: string;
  },
): Promise<void> {
  await ensureExpiryOutcomeDefinition(admin);
  const created = await adminJson<{
    metaobjectCreate: { userErrors: Array<{ message: string }> };
  }>(admin, CREATE_ENTRY, {
    metaobject: {
      type: EXPIRY_OUTCOME_TYPE,
      fields: [
        {
          key: "occurred_at",
          value: input.occurredAt ?? new Date().toISOString(),
        },
        { key: "status", value: input.status },
        { key: "actor", value: input.actor },
        { key: "error", value: input.error ?? "" },
      ],
    },
  });
  if (created.metaobjectCreate.userErrors.length) {
    throw new Error(
      created.metaobjectCreate.userErrors.map((error) => error.message).join("; "),
    );
  }
}

export async function listExpiryOutcomes(
  admin: AdminGraphqlClient,
): Promise<ExpiryOutcomeRecord[]> {
  await ensureExpiryOutcomeDefinition(admin);
  const nodes = await listNodes(admin, EXPIRY_OUTCOME_TYPE);
  return nodes
    .map((node) => {
      const status = node.fields.status;
      return {
        id: node.id,
        occurredAt: node.fields.occurred_at ?? "",
        status:
          status === "incomplete" || status === "failed" ? status : "complete",
        actor: node.fields.actor ?? "",
        error: node.fields.error || null,
      } satisfies ExpiryOutcomeRecord;
    })
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
}
