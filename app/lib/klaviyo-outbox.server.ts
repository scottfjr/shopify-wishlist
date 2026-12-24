import { randomUUID } from "node:crypto";
import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";

export const OUTBOX_TYPE = "$app:klaviyo_outbox";
export const OUTBOX_STATE_NAMESPACE = "$app";
export const MAX_DELIVERY_ATTEMPTS = 8;
const DEFAULT_CLAIM_TTL_MS = 2 * 60 * 1000;
let claimTtlMs = DEFAULT_CLAIM_TTL_MS;

export function setClaimTtlForTests(ms: number | null): void {
  claimTtlMs = ms ?? DEFAULT_CLAIM_TTL_MS;
}

export function claimLeaseMs(): number {
  return claimTtlMs;
}

export type OutboxStatus = "pending" | "sent" | "dead" | "skipped";
export type OutboxMessageType = "event" | "profile_summary";

export type OutboxState = {
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
  sentAt: string | null;
  nextAttemptAt: string | null;
};

export type OutboxEntry = {
  id: string;
  handle: string;
  eventId: string;
  messageType: OutboxMessageType;
  eventType: string;
  payload: Record<string, unknown>;
  customerId: string | null;
  marketKey: string;
  occurredAt: string;
  enqueuedAt: string;
  queueSeq: number;
  languageSource: "shopper" | "background";
  state: OutboxState;
  stateDigest: string | null;
};

const DEFINITION_QUERY = `#graphql
  query KlaviyoOutboxDefinition($type: String!) {
    metaobjectDefinitionByType(type: $type) {
      id
    }
  }
`;

const CREATE_DEFINITION = `#graphql
  mutation EnsureKlaviyoOutboxDefinition(
    $definition: MetaobjectDefinitionCreateInput!
  ) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition { id }
      userErrors { field message code }
    }
  }
`;

const CREATE_ENTRY = `#graphql
  mutation CreateKlaviyoOutboxEntry($metaobject: MetaobjectCreateInput!) {
    metaobjectCreate(metaobject: $metaobject) {
      metaobject { id handle }
      userErrors { field message code }
    }
  }
`;

const LIST_ENTRIES = `#graphql
  query ListKlaviyoOutbox($type: String!, $cursor: String) {
    metaobjects(type: $type, first: 50, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        handle
        fields { key value }
      }
    }
  }
`;

const SHOP_ID = `#graphql
  query KlaviyoOutboxShop {
    shop { id }
  }
`;

const READ_STATE = `#graphql
  query KlaviyoOutboxState($key: String!) {
    shop {
      metafield(namespace: "$app", key: $key) {
        value
        compareDigest
      }
    }
  }
`;

const SET_STATE = `#graphql
  mutation SetKlaviyoOutboxState($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields { key compareDigest }
      userErrors { message code }
    }
  }
`;

const DELETE_ENTRY = `#graphql
  mutation DeleteKlaviyoOutboxEntry($id: ID!) {
    metaobjectDelete(id: $id) {
      deletedId
      userErrors { message code }
    }
  }
`;

const DELETE_STATE = `#graphql
  mutation DeleteKlaviyoOutboxState($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
      deletedMetafields { key }
      userErrors { message }
    }
  }
`;

function stateKey(handle: string): string {
  return `klaviyo_outbox_${handle}`.slice(0, 64);
}

function sequenceKey(customerId: string): string {
  return `klaviyo_qseq_${canonicalCustomerId(customerId)}`.slice(0, 64);
}

type QueueRecord = { seq: number; open: number[] };

function parseQueueRecord(raw: string | null): QueueRecord {
  if (!raw) return { seq: 0, open: [] };
  if (/^\d+$/.test(raw)) return { seq: Number(raw), open: [] };
  try {
    const parsed = JSON.parse(raw) as { seq?: unknown; open?: unknown };
    const seq = typeof parsed.seq === "number" && Number.isFinite(parsed.seq) ? parsed.seq : 0;
    const open = Array.isArray(parsed.open)
      ? parsed.open.filter((value): value is number => typeof value === "number")
      : [];
    return { seq, open };
  } catch {
    return { seq: 0, open: [] };
  }
}

async function readQueueRecord(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<{ record: QueueRecord; digest: string | null }> {
  const stored = await adminJson<{
    shop: { metafield: { value: string; compareDigest: string } | null };
  }>(admin, READ_STATE, { key: sequenceKey(customerId) });
  return {
    record: parseQueueRecord(stored.shop.metafield?.value ?? null),
    digest: stored.shop.metafield?.compareDigest ?? null,
  };
}

async function writeQueueRecord(
  admin: AdminGraphqlClient,
  customerId: string,
  record: QueueRecord,
  digest: string | null,
): Promise<boolean> {
  const ownerId = await shopId(admin);
  const written = await adminJson<{
    metafieldsSet: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_STATE, {
    metafields: [
      {
        ownerId,
        namespace: OUTBOX_STATE_NAMESPACE,
        key: sequenceKey(customerId),
        type: "single_line_text_field",
        value: JSON.stringify(record),
        compareDigest: digest,
      },
    ],
  });
  if (!written.metafieldsSet.userErrors.length) return true;
  if (
    written.metafieldsSet.userErrors.some((error) => error.code === "STALE_OBJECT")
  ) {
    return false;
  }
  throw new Error(
    written.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

async function reserveCustomerQueueSeq(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<number> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const stored = await readQueueRecord(admin, customerId);
    const next = stored.record.seq + 1;
    const written = await writeQueueRecord(
      admin,
      customerId,
      { seq: next, open: [...stored.record.open, next] },
      stored.digest,
    );
    if (written) return next;
  }
  throw new Error("outbox sequence write failed");
}

async function closeCustomerQueueSeq(
  admin: AdminGraphqlClient,
  customerId: string,
  seq: number,
): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const stored = await readQueueRecord(admin, customerId);
    if (!stored.record.open.includes(seq)) return;
    const written = await writeQueueRecord(
      admin,
      customerId,
      {
        seq: stored.record.seq,
        open: stored.record.open.filter((value) => value !== seq),
      },
      stored.digest,
    );
    if (written) return;
  }
  throw new Error("outbox sequence close failed");
}

export async function readOpenQueueSeqs(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<number[]> {
  return (await readQueueRecord(admin, customerId)).record.open;
}

export function canonicalCustomerId(customerId: string): string {
  const prefix = "gid://shopify/Customer/";
  if (customerId.startsWith(prefix)) return customerId.slice(prefix.length);
  return customerId;
}

function fieldMap(
  fields: Array<{ key: string; value: string | null }>,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const field of fields) {
    if (field.value != null) map[field.key] = field.value;
  }
  return map;
}

function parseState(raw: string | null): OutboxState {
  if (!raw) {
    return {
      status: "pending",
      attempts: 0,
      lastError: null,
      claimedBy: null,
      claimedAt: null,
      sentAt: null,
      nextAttemptAt: null,
    };
  }
  const parsed = JSON.parse(raw) as Partial<OutboxState>;
  return {
    status:
      parsed.status === "sent" ||
      parsed.status === "dead" ||
      parsed.status === "skipped"
        ? parsed.status
        : "pending",
    attempts: typeof parsed.attempts === "number" ? parsed.attempts : 0,
    lastError: typeof parsed.lastError === "string" ? parsed.lastError : null,
    claimedBy: typeof parsed.claimedBy === "string" ? parsed.claimedBy : null,
    claimedAt: typeof parsed.claimedAt === "string" ? parsed.claimedAt : null,
    sentAt: typeof parsed.sentAt === "string" ? parsed.sentAt : null,
    nextAttemptAt:
      typeof parsed.nextAttemptAt === "string" ? parsed.nextAttemptAt : null,
  };
}

export async function ensureOutboxDefinition(
  admin: AdminGraphqlClient,
): Promise<void> {
  const existing = await adminJson<{
    metaobjectDefinitionByType: { id: string } | null;
  }>(admin, DEFINITION_QUERY, { type: OUTBOX_TYPE });
  if (existing.metaobjectDefinitionByType) return;
  const created = await adminJson<{
    metaobjectDefinitionCreate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CREATE_DEFINITION, {
    definition: {
      type: OUTBOX_TYPE,
      name: "Klaviyo outbox",
      access: { admin: "MERCHANT_READ" },
      fieldDefinitions: [
        { key: "event_id", name: "Event ID", type: "single_line_text_field", required: true },
        { key: "message_type", name: "Message type", type: "single_line_text_field", required: true },
        { key: "event_type", name: "Event type", type: "single_line_text_field", required: true },
        { key: "payload", name: "Payload", type: "json", required: true },
        { key: "customer_id", name: "Customer ID", type: "single_line_text_field" },
        { key: "market_key", name: "Market key", type: "single_line_text_field", required: true },
        { key: "occurred_at", name: "Occurred at", type: "date_time", required: true },
        { key: "enqueued_at", name: "Enqueued at", type: "date_time", required: true },
        { key: "queue_seq", name: "Queue sequence", type: "single_line_text_field", required: true },
        { key: "language_source", name: "Language source", type: "single_line_text_field", required: true },
      ],
    },
  });
  const errors = created.metaobjectDefinitionCreate.userErrors;
  if (!errors.length || errors.every((error) => error.code === "TAKEN")) return;
  throw new Error(errors.map((error) => error.message).join("; "));
}

async function shopId(admin: AdminGraphqlClient): Promise<string> {
  const data = await adminJson<{ shop: { id: string } }>(admin, SHOP_ID);
  return data.shop.id;
}

async function writeState(
  admin: AdminGraphqlClient,
  ownerId: string,
  handle: string,
  state: OutboxState,
  compareDigest: string | null,
): Promise<"written" | "stale"> {
  const result = await adminJson<{
    metafieldsSet: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_STATE, {
    metafields: [
      {
        ownerId,
        namespace: OUTBOX_STATE_NAMESPACE,
        key: stateKey(handle),
        type: "json",
        value: JSON.stringify(state),
        compareDigest,
      },
    ],
  });
  if (!result.metafieldsSet.userErrors.length) return "written";
  if (result.metafieldsSet.userErrors.some((error) => error.code === "STALE_OBJECT")) {
    return "stale";
  }
  throw new Error(
    result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

export async function enqueueOutboxEntry(
  admin: AdminGraphqlClient,
  input: {
    messageType: OutboxMessageType;
    eventType: string;
    payload: Record<string, unknown>;
    customerId: string;
    marketKey: string;
    occurredAt: string;
    languageSource: "shopper" | "background";
    eventId?: string;
  },
): Promise<string> {
  await ensureOutboxDefinition(admin);
  const eventId = input.eventId ?? randomUUID();
  const enqueuedAt = new Date().toISOString();
  const queueSeq = await reserveCustomerQueueSeq(admin, input.customerId);
  let created: {
    metaobjectCreate: {
      metaobject: { id: string; handle: string } | null;
      userErrors: Array<{ message: string }>;
    };
  };
  try {
    created = await adminJson(admin, CREATE_ENTRY, {
    metaobject: {
      type: OUTBOX_TYPE,
      handle: eventId,
      fields: [
        { key: "event_id", value: eventId },
        { key: "message_type", value: input.messageType },
        { key: "event_type", value: input.eventType },
        { key: "payload", value: JSON.stringify(input.payload) },
        { key: "customer_id", value: canonicalCustomerId(input.customerId) },
        { key: "market_key", value: input.marketKey },
        { key: "occurred_at", value: input.occurredAt },
        { key: "enqueued_at", value: enqueuedAt },
        { key: "queue_seq", value: String(queueSeq) },
        { key: "language_source", value: input.languageSource },
      ],
    },
  });
  } catch (error) {
    await closeCustomerQueueSeq(admin, input.customerId, queueSeq);
    throw error;
  }
  if (
    created.metaobjectCreate.userErrors.length ||
    !created.metaobjectCreate.metaobject
  ) {
    await closeCustomerQueueSeq(admin, input.customerId, queueSeq);
    throw new Error(
      created.metaobjectCreate.userErrors.map((error) => error.message).join("; ") ||
        "outbox create failed",
    );
  }
  const ownerId = await shopId(admin);
  const written = await writeState(
    admin,
    ownerId,
    created.metaobjectCreate.metaobject.handle,
    {
      status: "pending",
      attempts: 0,
      lastError: null,
      claimedBy: null,
      claimedAt: null,
      sentAt: null,
      nextAttemptAt: null,
    },
    null,
  );
  if (written !== "written") {
    throw new Error("outbox state create failed");
  }
  await closeCustomerQueueSeq(admin, input.customerId, queueSeq);
  return eventId;
}

export async function readOutboxClaim(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<OutboxState> {
  return (await readState(admin, handle)).state;
}

async function readState(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<{ state: OutboxState; digest: string | null }> {
  const data = await adminJson<{
    shop: { metafield: { value: string; compareDigest: string } | null };
  }>(admin, READ_STATE, { key: stateKey(handle) });
  return {
    state: parseState(data.shop.metafield?.value ?? null),
    digest: data.shop.metafield?.compareDigest ?? null,
  };
}

export async function listOutboxEntries(
  admin: AdminGraphqlClient,
): Promise<OutboxEntry[]> {
  await ensureOutboxDefinition(admin);
  const entries: OutboxEntry[] = [];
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
    } = await adminJson(admin, LIST_ENTRIES, { type: OUTBOX_TYPE, cursor });
    for (const node of data.metaobjects.nodes) {
      const fields = fieldMap(node.fields);
      const stored = await readState(admin, node.handle);
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(fields.payload ?? "{}") as Record<string, unknown>;
      } catch {
        payload = {};
      }
      entries.push({
        id: node.id,
        handle: node.handle,
        eventId: fields.event_id ?? node.handle,
        messageType:
          fields.message_type === "profile_summary" ? "profile_summary" : "event",
        eventType: fields.event_type ?? "",
        payload,
        customerId: fields.customer_id
          ? canonicalCustomerId(fields.customer_id)
          : null,
        marketKey: fields.market_key ?? "",
        occurredAt: fields.occurred_at ?? "",
        enqueuedAt: fields.enqueued_at ?? "",
        queueSeq: Number(fields.queue_seq ?? "0") || 0,
        languageSource:
          fields.language_source === "background" ? "background" : "shopper",
        state: stored.state,
        stateDigest: stored.digest,
      });
    }
    if (!data.metaobjects.pageInfo.hasNextPage) break;
    cursor = data.metaobjects.pageInfo.endCursor;
  }
  return entries;
}

function claimExpired(state: OutboxState, nowMs: number): boolean {
  if (!state.claimedAt) return true;
  const claimed = Date.parse(state.claimedAt);
  return Number.isNaN(claimed) || nowMs - claimed > claimTtlMs;
}

export function claimHasTimeForRequest(
  state: OutboxState,
  claimId: string,
  nowMs: number,
  requestMs: number,
): boolean {
  if (state.claimedBy !== claimId || state.status !== "pending") return false;
  if (!state.claimedAt) return false;
  const claimed = Date.parse(state.claimedAt);
  if (Number.isNaN(claimed)) return false;
  const remaining = claimTtlMs - (nowMs - claimed);
  const needed =
    claimTtlMs >= requestMs ? requestMs : Math.max(1, Math.floor(claimTtlMs / 2));
  return remaining >= needed;
}

export async function refreshOutboxClaim(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
  claimId: string,
  nowMs: number,
): Promise<OutboxEntry | null> {
  const stored = await readState(admin, entry.handle);
  if (
    stored.state.claimedBy !== claimId ||
    stored.state.status !== "pending" ||
    claimExpired(stored.state, nowMs)
  ) {
    return null;
  }
  const ownerId = await shopId(admin);
  const next: OutboxState = {
    ...stored.state,
    claimedBy: claimId,
    claimedAt: new Date(nowMs).toISOString(),
  };
  const written = await writeState(
    admin,
    ownerId,
    entry.handle,
    next,
    stored.digest,
  );
  if (written !== "written") return null;
  const confirmed = await readState(admin, entry.handle);
  if (confirmed.state.claimedBy !== claimId) return null;
  return { ...entry, state: confirmed.state, stateDigest: confirmed.digest };
}

export async function claimOutboxEntry(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
  claimId: string,
  nowMs: number,
): Promise<OutboxEntry | null> {
  if (entry.state.status !== "pending") return null;
  if (entry.state.claimedBy && !claimExpired(entry.state, nowMs)) return null;
  const ownerId = await shopId(admin);
  const next: OutboxState = {
    ...entry.state,
    claimedBy: claimId,
    claimedAt: new Date(nowMs).toISOString(),
  };
  const written = await writeState(
    admin,
    ownerId,
    entry.handle,
    next,
    entry.stateDigest,
  );
  if (written !== "written") return null;
  const stored = await readState(admin, entry.handle);
  if (stored.state.claimedBy !== claimId) return null;
  return { ...entry, state: stored.state, stateDigest: stored.digest };
}

export async function updateOutboxState(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
  state: OutboxState,
): Promise<boolean> {
  const stored = await readState(admin, entry.handle);
  if (
    entry.state.claimedBy &&
    stored.state.claimedBy !== entry.state.claimedBy
  ) {
    return false;
  }
  const ownerId = await shopId(admin);
  const written = await writeState(
    admin,
    ownerId,
    entry.handle,
    state,
    stored.digest,
  );
  return written === "written";
}

export async function deleteSentOutboxEntry(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
): Promise<void> {
  const deleted = await adminJson<{
    metaobjectDelete: {
      deletedId: string | null;
      userErrors: Array<{ message: string }>;
    };
  }>(admin, DELETE_ENTRY, { id: entry.id });
  if (deleted.metaobjectDelete.userErrors.length || !deleted.metaobjectDelete.deletedId) {
    logError("klaviyo_outbox_delete_failed", {
      error:
        deleted.metaobjectDelete.userErrors.map((error) => error.message).join("; ") ||
        "metaobject delete was not confirmed",
    });
    return;
  }
  const ownerId = await shopId(admin);
  const cleared = await adminJson<{
    metafieldsDelete: { userErrors: Array<{ message: string }> };
  }>(admin, DELETE_STATE, {
    metafields: [
      {
        ownerId,
        namespace: OUTBOX_STATE_NAMESPACE,
        key: stateKey(entry.handle),
      },
    ],
  });
  if (cleared.metafieldsDelete.userErrors.length) {
    logError("klaviyo_outbox_state_delete_failed", {
      error: cleared.metafieldsDelete.userErrors
        .map((error) => error.message)
        .join("; "),
    });
  }
}
