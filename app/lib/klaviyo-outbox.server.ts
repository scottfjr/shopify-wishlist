import { randomUUID } from "node:crypto";
import { adminJson, type AdminGraphqlClient } from "./admin";
import { settleDefinitionCreate } from "./definition-create.server";
import { recordUnresolvedCreateFireAndForget } from "./health-counters.server";
import { logError } from "./log.server";

export const OUTBOX_TYPE = "$app:klaviyo_outbox";
export const OUTBOX_STATE_NAMESPACE = "$app";
export const MAX_DELIVERY_ATTEMPTS = 8;

export type OutboxStatus =
  | "pending"
  | "sent"
  | "dead"
  | "skipped"
  | "deleting";
export type OutboxMessageType = "event" | "profile_summary";

export type OutboxClaimHolder = "drain" | "erasure";

export type OutboxState = {
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  nextAttemptAt: string | null;
  claimedBy: OutboxClaimHolder | null;
  claimedAt: string | null;
};

export const OUTBOX_CLAIM_MS = 2 * 60 * 1000;
let outboxClaimMs = OUTBOX_CLAIM_MS;
let drainClaimPauseForTests: Promise<void> | null = null;
let erasureClaimPauseForTests: Promise<void> | null = null;
let claimWriteAckDelayForTests: Promise<void> | null = null;
let erasureOwnershipPauseForTests: Promise<void> | null = null;
let drainClaimAcquirePauseForTests: Promise<void> | null = null;
let drainClaimMarkPauseForTests: Promise<void> | null = null;
let erasureDeletePauseForTests: Promise<void> | null = null;

export function outboxClaimLifetimeMs(): number {
  return outboxClaimMs;
}

export function setOutboxClaimMsForTests(ms: number | null): void {
  outboxClaimMs = ms ?? OUTBOX_CLAIM_MS;
}

export function setDrainClaimPauseForTests(pause: Promise<void> | null): void {
  drainClaimPauseForTests = pause;
}

export function setErasureClaimPauseForTests(pause: Promise<void> | null): void {
  erasureClaimPauseForTests = pause;
}

export function setClaimWriteAckDelayForTests(delay: Promise<void> | null): void {
  claimWriteAckDelayForTests = delay;
}

export function setErasureOwnershipPauseForTests(
  pause: Promise<void> | null,
): void {
  erasureOwnershipPauseForTests = pause;
}

export function setDrainClaimAcquirePauseForTests(
  pause: Promise<void> | null,
): void {
  drainClaimAcquirePauseForTests = pause;
}

export function setDrainClaimMarkPauseForTests(
  pause: Promise<void> | null,
): void {
  drainClaimMarkPauseForTests = pause;
}

export function setErasureDeletePauseForTests(
  pause: Promise<void> | null,
): void {
  erasureDeletePauseForTests = pause;
}

export async function waitForErasureDeletePauseForTests(): Promise<void> {
  if (erasureDeletePauseForTests) await erasureDeletePauseForTests;
}

export async function waitForErasureOwnershipPauseForTests(): Promise<void> {
  if (erasureOwnershipPauseForTests) await erasureOwnershipPauseForTests;
}

export async function waitForDrainClaimPauseForTests(): Promise<void> {
  if (drainClaimPauseForTests) await drainClaimPauseForTests;
}

export async function waitForErasureClaimPauseForTests(): Promise<void> {
  if (erasureClaimPauseForTests) await erasureClaimPauseForTests;
}

export function claimIsActive(
  state: OutboxState,
  nowMs = Date.now(),
): boolean {
  if (!state.claimedBy || !state.claimedAt) return false;
  const claimed = Date.parse(state.claimedAt);
  return Number.isFinite(claimed) && nowMs - claimed < outboxClaimMs;
}

export function claimCanFinishSend(
  state: OutboxState,
  timeoutMs: number,
  nowMs = Date.now(),
): boolean {
  if (state.claimedBy !== "drain" || !state.claimedAt) return false;
  const claimed = Date.parse(state.claimedAt);
  if (!Number.isFinite(claimed)) return false;
  return nowMs - claimed + timeoutMs <= outboxClaimMs;
}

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

const READ_ENTRY = `#graphql
  query ReadKlaviyoOutboxEntry($handle: MetaobjectHandleInput!) {
    metaobjectByHandle(handle: $handle) {
      id
      handle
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

const LIST_CLAIM_STATE = `#graphql
  query OutboxClaimMetafields($cursor: String) {
    shop {
      id
      metafields(first: 50, after: $cursor, namespace: "$app") {
        pageInfo { hasNextPage endCursor }
        nodes { key value }
      }
    }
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

function deletingKey(handle: string): string {
  return `klaviyo_del_${handle}`.slice(0, 64);
}

function sequenceKey(customerId: string): string {
  return `klaviyo_qseq_${canonicalCustomerId(customerId)}`.slice(0, 64);
}

export type OpenReservation = { seq: number; at: string | null };
type QueueRecord = { seq: number; open: OpenReservation[] };

export const ENQUEUE_REQUEST_BOUND_MS = 30_000;
const DEFAULT_RESERVATION_ABANDON_MS = 2 * 60 * 1000;
let reservationAbandonMs = DEFAULT_RESERVATION_ABANDON_MS;
let enqueueRequestBoundMs = ENQUEUE_REQUEST_BOUND_MS;
const activeReservations = new Map<string, string>();

export function setReservationAbandonMsForTests(ms: number | null): void {
  reservationAbandonMs = ms ?? DEFAULT_RESERVATION_ABANDON_MS;
}

export function reservationAbandonAfterMs(): number {
  return reservationAbandonMs;
}

export function setEnqueueRequestBoundForTests(ms: number | null): void {
  enqueueRequestBoundMs = ms ?? ENQUEUE_REQUEST_BOUND_MS;
}

function reservationKey(customerId: string, seq: number): string {
  return `${canonicalCustomerId(customerId)}:${seq}`;
}

function holdReservation(customerId: string, seq: number): string {
  const token = randomUUID();
  activeReservations.set(token, reservationKey(customerId, seq));
  return token;
}

function releaseReservation(token: string): void {
  activeReservations.delete(token);
}

export function reservationIsActive(customerId: string, seq: number): boolean {
  const key = reservationKey(customerId, seq);
  for (const held of activeReservations.values()) {
    if (held === key) return true;
  }
  return false;
}

export function clearActiveReservationsForTests(): void {
  activeReservations.clear();
}

async function boundedAdminJson<T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  return adminJson<T>(
    admin,
    query,
    variables,
    AbortSignal.timeout(enqueueRequestBoundMs),
  );
}

function parseOpen(raw: unknown): OpenReservation[] {
  if (!Array.isArray(raw)) return [];
  const open: OpenReservation[] = [];
  for (const value of raw) {
    if (typeof value === "number" && Number.isFinite(value)) {
      open.push({ seq: value, at: null });
      continue;
    }
    if (
      value &&
      typeof value === "object" &&
      typeof (value as { seq?: unknown }).seq === "number"
    ) {
      const at = (value as { at?: unknown }).at;
      open.push({
        seq: (value as { seq: number }).seq,
        at: typeof at === "string" ? at : null,
      });
    }
  }
  return open;
}

function parseQueueRecord(raw: string | null): QueueRecord {
  if (!raw) return { seq: 0, open: [] };
  if (/^\d+$/.test(raw)) return { seq: Number(raw), open: [] };
  try {
    const parsed = JSON.parse(raw) as { seq?: unknown; open?: unknown };
    const seq = typeof parsed.seq === "number" && Number.isFinite(parsed.seq) ? parsed.seq : 0;
    return { seq, open: parseOpen(parsed.open) };
  } catch {
    return { seq: 0, open: [] };
  }
}

export function reservationToken(record: QueueRecord): string {
  return JSON.stringify({
    seq: record.seq,
    open: record.open.map((item) => [item.seq, item.at]),
  });
}

async function readQueueRecord(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<{ record: QueueRecord; digest: string | null }> {
  const stored = await boundedAdminJson<{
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
  ownerId?: string,
): Promise<boolean> {
  const shop = ownerId ?? (await shopId(admin));
  const written = await boundedAdminJson<{
    metafieldsSet: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_STATE, {
    metafields: [
      {
          ownerId: shop,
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
): Promise<{ seq: number; token: string; ownerId: string }> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const stored = await readQueueRecord(admin, customerId);
    const next = stored.record.seq + 1;
    const token = holdReservation(customerId, next);
    try {
      const ownerId = await shopId(admin);
      const written = await writeQueueRecord(
        admin,
        customerId,
        {
          seq: next,
          open: [...stored.record.open, { seq: next, at: new Date().toISOString() }],
        },
        stored.digest,
        ownerId,
      );
      if (written) return { seq: next, token, ownerId };
    } catch (error) {
      releaseReservation(token);
      throw error;
    }
    releaseReservation(token);
  }
  throw new Error("outbox sequence write failed");
}

async function reservationStillOpen(
  admin: AdminGraphqlClient,
  customerId: string,
  seq: number,
): Promise<boolean> {
  const stored = await readQueueRecord(admin, customerId);
  return stored.record.open.some((item) => item.seq === seq);
}

async function closeCustomerQueueSeq(
  admin: AdminGraphqlClient,
  customerId: string,
  seq: number,
  ownerId?: string,
): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const stored = await readQueueRecord(admin, customerId);
      if (!stored.record.open.some((item) => item.seq === seq)) return;
      const written = await writeQueueRecord(
        admin,
        customerId,
        {
          seq: stored.record.seq,
          open: stored.record.open.filter((item) => item.seq !== seq),
        },
        stored.digest,
        ownerId,
      );
      if (written) return;
    } catch (error) {
      try {
        if (!(await reservationStillOpen(admin, customerId, seq))) return;
      } catch {
        // The close outcome is still unknown. Keep retrying rather than
        // leaving a published position open after one failed re-read.
      }
      if (attempt === 7) throw error;
    }
  }
  throw new Error("outbox sequence close failed");
}

async function closePublishedReservation(
  admin: AdminGraphqlClient,
  customerId: string,
  seq: number,
  ownerId: string,
  eventId: string,
): Promise<void> {
  try {
    await closeCustomerQueueSeq(admin, customerId, seq, ownerId);
  } catch (error) {
    logError("klaviyo_outbox_cleanup_failed", {
      error: error instanceof Error ? error.message : String(error),
      eventId,
      customerId: canonicalCustomerId(customerId),
      queueSeq: seq,
    });
  }
}

export async function readQueueReservations(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<{ seq: number; open: OpenReservation[]; token: string }> {
  const stored = await readQueueRecord(admin, customerId);
  return {
    seq: stored.record.seq,
    open: stored.record.open,
    token: reservationToken(stored.record),
  };
}

export async function readOpenQueueSeqs(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<number[]> {
  return (await readQueueRecord(admin, customerId)).record.open.map(
    (item) => item.seq,
  );
}

export async function abandonStaleReservations(
  admin: AdminGraphqlClient,
  customerId: string,
  publishedSeqs: Set<number>,
  nowMs: number,
): Promise<void> {
  const stored = await readQueueRecord(admin, customerId);
  for (const item of stored.record.open) {
    if (reservationIsActive(customerId, item.seq)) continue;
    const published = publishedSeqs.has(item.seq);
    if (!published) {
      const reservedAt = item.at ? Date.parse(item.at) : Number.NaN;
      const stale =
        item.at == null ||
        Number.isNaN(reservedAt) ||
        nowMs - reservedAt > reservationAbandonMs;
      if (!stale) continue;
    }
    try {
      await closeCustomerQueueSeq(admin, customerId, item.seq);
    } catch (error) {
      // One position's close must not stop recovery of later positions
      // or, through the drain, another customer's delivery.
      logError("klaviyo_outbox_cleanup_failed", {
        error: error instanceof Error ? error.message : String(error),
        customerId: canonicalCustomerId(customerId),
        queueSeq: item.seq,
      });
    }
  }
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

function pendingState(): OutboxState {
  return {
    status: "pending",
    attempts: 0,
    lastError: null,
    sentAt: null,
    nextAttemptAt: null,
    claimedBy: null,
    claimedAt: null,
  };
}

function parseState(raw: string | null): OutboxState {
  // Missing state is pending only after a fresh read has confirmed the
  // metaobject still exists and is unmarked. The send gate does that
  // check; a listed row whose first state write has not landed can
  // still deliver under D-090.
  if (!raw) return pendingState();
  const parsed = JSON.parse(raw) as Partial<OutboxState>;
  return {
    status:
      parsed.status === "sent" ||
      parsed.status === "dead" ||
      parsed.status === "skipped" ||
      parsed.status === "deleting"
        ? parsed.status
        : "pending",
    attempts: typeof parsed.attempts === "number" ? parsed.attempts : 0,
    lastError: typeof parsed.lastError === "string" ? parsed.lastError : null,
    sentAt: typeof parsed.sentAt === "string" ? parsed.sentAt : null,
    nextAttemptAt:
      typeof parsed.nextAttemptAt === "string" ? parsed.nextAttemptAt : null,
    claimedBy:
      parsed.claimedBy === "drain" || parsed.claimedBy === "erasure"
        ? parsed.claimedBy
        : null,
    claimedAt: typeof parsed.claimedAt === "string" ? parsed.claimedAt : null,
  };
}

export async function ensureOutboxDefinition(
  admin: AdminGraphqlClient,
): Promise<void> {
  const existing = await boundedAdminJson<{
    metaobjectDefinitionByType: { id: string } | null;
  }>(admin, DEFINITION_QUERY, { type: OUTBOX_TYPE });
  if (existing.metaobjectDefinitionByType) return;
  const created = await boundedAdminJson<{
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
  settleDefinitionCreate(
    OUTBOX_TYPE,
    created.metaobjectDefinitionCreate.userErrors,
  );
}

async function shopId(admin: AdminGraphqlClient): Promise<string> {
  const data = await boundedAdminJson<{ shop: { id: string } }>(admin, SHOP_ID);
  return data.shop.id;
}

async function writeState(
  admin: AdminGraphqlClient,
  ownerId: string,
  handle: string,
  state: OutboxState,
  compareDigest: string | null,
  bounded = false,
): Promise<"written" | "stale"> {
  const variables = {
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
  };
  const result = bounded
    ? await boundedAdminJson<{
        metafieldsSet: {
          userErrors: Array<{ code?: string | null; message: string }>;
        };
      }>(admin, SET_STATE, variables)
    : await adminJson<{
        metafieldsSet: {
          userErrors: Array<{ code?: string | null; message: string }>;
        };
      }>(admin, SET_STATE, variables);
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
  const reserved = await reserveCustomerQueueSeq(admin, input.customerId);
  const queueSeq = reserved.seq;
  const ownerId = reserved.ownerId;
  try {
    let created:
      | {
          metaobjectCreate: {
            metaobject: { id: string; handle: string } | null;
            userErrors: Array<{ message: string }>;
          };
        }
      | undefined;
    let unresolved = false;
    let confirmedPublished = false;
    try {
      created = await boundedAdminJson(admin, CREATE_ENTRY, {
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
      const published = await publishedHandle(admin, eventId);
      if (published.published && !published.unresolved) {
        confirmedPublished = true;
      } else {
        unresolved = published.unresolved;
      }
      if (!published.published) {
        await closeCustomerQueueSeq(admin, input.customerId, queueSeq, ownerId);
        throw error;
      }
    }
    const explicitErrors = Boolean(created?.metaobjectCreate.userErrors.length);
    if (explicitErrors || !created?.metaobjectCreate.metaobject) {
      if (!confirmedPublished) {
        const published = await publishedHandle(admin, eventId);
        if (published.published && !published.unresolved) {
          confirmedPublished = true;
          unresolved = false;
        } else if (explicitErrors) {
          // Explicit create errors are a known failure, never unresolved.
          await closeCustomerQueueSeq(admin, input.customerId, queueSeq, ownerId);
          throw new Error(
            created?.metaobjectCreate.userErrors.map((error) => error.message).join("; ") ||
              "outbox create failed",
          );
        } else {
          unresolved = unresolved || published.unresolved;
          if (!published.published) {
            await closeCustomerQueueSeq(admin, input.customerId, queueSeq, ownerId);
            throw new Error("outbox create failed");
          }
        }
      }
    }
    if (unresolved) recordUnresolvedCreateFireAndForget(admin);
    try {
      await initializeOutboxState(admin, eventId, ownerId);
    } catch (error) {
      logError("klaviyo_outbox_init_failed", {
        error: error instanceof Error ? error.message : String(error),
        eventId,
        customerId: canonicalCustomerId(input.customerId),
        queueSeq,
      });
    }
    await closePublishedReservation(
      admin,
      input.customerId,
      queueSeq,
      ownerId,
      eventId,
    );
    return eventId;
  } finally {
    releaseReservation(reserved.token);
  }
}

async function readState(
  admin: AdminGraphqlClient,
  handle: string,
  bounded = false,
): Promise<{ state: OutboxState; digest: string | null }> {
  const data = bounded
    ? await boundedAdminJson<{
        shop: { metafield: { value: string; compareDigest: string } | null };
      }>(admin, READ_STATE, { key: stateKey(handle) })
    : await adminJson<{
        shop: { metafield: { value: string; compareDigest: string } | null };
      }>(admin, READ_STATE, { key: stateKey(handle) });
  if (!data.shop.metafield?.value) {
    return { state: pendingState(), digest: null };
  }
  return {
    state: parseState(data.shop.metafield.value),
    digest: data.shop.metafield.compareDigest ?? null,
  };
}

async function initializeOutboxState(
  admin: AdminGraphqlClient,
  handle: string,
  ownerId: string,
): Promise<void> {
  const pending: OutboxState = pendingState();
  try {
    const written = await writeState(admin, ownerId, handle, pending, null, true);
    if (written === "written") return;
  } catch (error) {
    try {
      const existing = await readState(admin, handle, true);
      if (existing.digest) return;
    } catch {
      throw error;
    }
    throw error;
  }
  const existing = await readState(admin, handle, true);
  if (existing.digest) return;
  throw new Error("outbox state create failed");
}

async function publishedHandle(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<{ published: boolean; unresolved: boolean }> {
  try {
    const data = await boundedAdminJson<{
      metaobjectByHandle: { id: string; handle: string } | null;
    }>(admin, READ_ENTRY, {
      handle: { type: OUTBOX_TYPE, handle },
    });
    return {
      published: Boolean(data.metaobjectByHandle),
      unresolved: false,
    };
  } catch {
    // Reconciliation failed, so absence is not confirmed. Stay on the
    // publication path rather than closing a row that may already exist.
    return { published: true, unresolved: true };
  }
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
      const marked = await readDeletingMark(admin, node.handle);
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
        state: marked
          ? { ...stored.state, status: "deleting" }
          : stored.state,
        stateDigest: stored.digest,
      });
    }
    if (!data.metaobjects.pageInfo.hasNextPage) break;
    cursor = data.metaobjects.pageInfo.endCursor;
  }
  return entries;
}

export type OutboxClaimResult =
  | { outcome: "claimed"; state: OutboxState }
  | { outcome: "held" }
  | { outcome: "gone" };

export async function claimOutboxEntry(
  admin: AdminGraphqlClient,
  handle: string,
  holder: OutboxClaimHolder,
): Promise<OutboxClaimResult> {
  const data = await adminJson<{
    metaobjectByHandle: { id: string; handle: string } | null;
  }>(admin, READ_ENTRY, {
    handle: { type: OUTBOX_TYPE, handle },
  });
  if (!data.metaobjectByHandle) return { outcome: "gone" };
  if (holder === "drain" && drainClaimAcquirePauseForTests) {
    await drainClaimAcquirePauseForTests;
  }
  if (await readDeletingMark(admin, handle)) {
    if (holder !== "erasure") return { outcome: "held" };
    const marked = await readState(admin, handle);
    return { outcome: "claimed", state: marked.state };
  }
  if (holder === "drain" && drainClaimMarkPauseForTests) {
    await drainClaimMarkPauseForTests;
  }
  const stored = await readState(admin, handle);
  const stillThere = await adminJson<{
    metaobjectByHandle: { id: string; handle: string } | null;
  }>(admin, READ_ENTRY, {
    handle: { type: OUTBOX_TYPE, handle },
  });
  if (!stillThere.metaobjectByHandle) return { outcome: "gone" };
  if (await readDeletingMark(admin, handle)) {
    if (holder !== "erasure") return { outcome: "held" };
  }
  if (claimIsActive(stored.state) && stored.state.claimedBy !== holder) {
    return { outcome: "held" };
  }
  if (holder === "drain" && stored.state.status !== "pending") {
    return { outcome: "held" };
  }
  const ownerId = await shopId(admin);
  const claimed: OutboxState = {
    ...stored.state,
    claimedBy: holder,
    claimedAt: new Date().toISOString(),
  };
  const written = await writeState(
    admin,
    ownerId,
    handle,
    claimed,
    stored.digest,
  );
  if (written === "written") {
    if (holder === "drain" && claimWriteAckDelayForTests) {
      await claimWriteAckDelayForTests;
    }
    const persisted = await readState(admin, handle);
    if (
      persisted.state.claimedBy === holder &&
      persisted.state.claimedAt &&
      claimIsActive(persisted.state)
    ) {
      return { outcome: "claimed", state: persisted.state };
    }
    return { outcome: "held" };
  }
  return { outcome: "held" };
}

export type ErasureOwnership =
  | { held: true; digest: string | null; state: OutboxState; marked: boolean }
  | { held: false };

export async function readErasureOwnership(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<ErasureOwnership> {
  const data = await adminJson<{
    metaobjectByHandle: { id: string; handle: string } | null;
  }>(admin, READ_ENTRY, {
    handle: { type: OUTBOX_TYPE, handle },
  });
  if (!data.metaobjectByHandle) return { held: false };
  if (await readDeletingMark(admin, handle)) {
    const marked = await readState(admin, handle);
    return {
      held: true,
      digest: marked.digest,
      state: marked.state,
      marked: true,
    };
  }
  const stored = await readState(admin, handle);
  if (stored.state.status === "deleting" && stored.state.claimedBy === "erasure") {
    return {
      held: true,
      digest: stored.digest,
      state: stored.state,
      marked: false,
    };
  }
  if (stored.state.claimedBy === "erasure" && claimIsActive(stored.state)) {
    return {
      held: true,
      digest: stored.digest,
      state: stored.state,
      marked: false,
    };
  }
  return { held: false };
}

export async function transitionErasureClaimToDeleting(
  admin: AdminGraphqlClient,
  handle: string,
  ownership: Extract<ErasureOwnership, { held: true }>,
): Promise<boolean> {
  if (ownership.marked || ownership.state.status === "deleting") return true;
  const ownerId = await shopId(admin);
  const written = await writeState(
    admin,
    ownerId,
    handle,
    { ...ownership.state, status: "deleting" },
    ownership.digest,
  );
  if (written !== "written") return false;
  await writeDeletingMark(admin, ownerId, handle);
  return true;
}

async function deleteDrainClaimState(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<void> {
  const ownerId = await shopId(admin);
  const cleared = await adminJson<{
    metafieldsDelete: { userErrors: Array<{ message: string }> };
  }>(admin, DELETE_STATE, {
    metafields: [
      {
        ownerId,
        namespace: OUTBOX_STATE_NAMESPACE,
        key: stateKey(handle),
      },
    ],
  });
  if (cleared.metafieldsDelete.userErrors.length) {
    throw new Error(
      cleared.metafieldsDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
}

export async function collectOrphanedClaimStates(
  admin: AdminGraphqlClient,
): Promise<void> {
  let cursor: string | null = null;
  for (;;) {
    const data: {
      shop: {
        metafields: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ key: string; value: string | null }>;
        };
      };
    } = await adminJson(admin, LIST_CLAIM_STATE, { cursor });
    for (const node of data.shop.metafields.nodes) {
      if (!node.key.startsWith("klaviyo_outbox_") || !node.value) continue;
      const state = parseState(node.value);
      if (!state.claimedBy) continue;
      const handle = node.key.slice("klaviyo_outbox_".length);
      try {
        const entry = await adminJson<{
          metaobjectByHandle: { id: string; handle: string } | null;
        }>(admin, READ_ENTRY, {
          handle: { type: OUTBOX_TYPE, handle },
        });
        if (entry.metaobjectByHandle) continue;
        await deleteDrainClaimState(admin, handle);
      } catch (error) {
        logError("klaviyo_orphan_claim_cleanup_failed", {
          error: error instanceof Error ? error.message : String(error),
          handle,
        });
      }
    }
    if (!data.shop.metafields.pageInfo.hasNextPage) break;
    cursor = data.shop.metafields.pageInfo.endCursor;
  }
}

export async function releaseDrainClaim(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<void> {
  const stored = await readState(admin, handle);
  let entry: { metaobjectByHandle: { id: string; handle: string } | null };
  try {
    entry = await adminJson<{
      metaobjectByHandle: { id: string; handle: string } | null;
    }>(admin, READ_ENTRY, {
      handle: { type: OUTBOX_TYPE, handle },
    });
  } catch (error) {
    logError("klaviyo_claim_release_unknown", {
      error: error instanceof Error ? error.message : String(error),
      handle,
    });
    return;
  }
  const marked = await readDeletingMark(admin, handle).catch(() => null);
  if (marked === null) {
    logError("klaviyo_claim_release_unknown", {
      error: "deletion mark unreadable",
      handle,
    });
    return;
  }
  if (!entry.metaobjectByHandle || marked) {
    if (stored.digest && stored.state.claimedBy === "drain") {
      await deleteDrainClaimState(admin, handle);
    }
    return;
  }
  if (!stored.digest) return;
  if (stored.state.claimedBy !== "drain") return;
  const ownerId = await shopId(admin);
  await writeState(
    admin,
    ownerId,
    handle,
    { ...stored.state, claimedBy: null, claimedAt: null },
    stored.digest,
  );
}

export async function updateOutboxState(
  admin: AdminGraphqlClient,
  entry: OutboxEntry,
  state: OutboxState,
): Promise<boolean> {
  const stored = await readState(admin, entry.handle);
  if (stored.state.status !== "pending" && entry.state.status === "pending") {
    return false;
  }
  if (
    claimIsActive(stored.state) &&
    stored.state.claimedBy === "erasure"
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

export type OutboxIdentity = {
  id: string;
  handle: string;
  customerId: string | null;
};

export async function listOutboxIdentities(
  admin: AdminGraphqlClient,
): Promise<OutboxIdentity[]> {
  await ensureOutboxDefinition(admin);
  const entries: OutboxIdentity[] = [];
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
      entries.push({
        id: node.id,
        handle: node.handle,
        customerId: fields.customer_id
          ? canonicalCustomerId(fields.customer_id)
          : null,
      });
    }
    if (!data.metaobjects.pageInfo.hasNextPage) break;
    cursor = data.metaobjects.pageInfo.endCursor;
  }
  return entries;
}

export async function outboxEntryIsDeliverable(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<boolean> {
  const marked = await readDeletingMark(admin, handle);
  if (marked) return false;
  const stored = await readState(admin, handle);
  if (stored.state.status !== "pending") return false;
  const data = await adminJson<{
    metaobjectByHandle: { id: string; handle: string } | null;
  }>(admin, READ_ENTRY, {
    handle: { type: OUTBOX_TYPE, handle },
  });
  if (!data.metaobjectByHandle) return false;
  return !(await readDeletingMark(admin, handle));
}

async function readDeletingMark(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<boolean> {
  const data = await adminJson<{
    shop: { metafield: { value: string } | null };
  }>(admin, READ_STATE, { key: deletingKey(handle) });
  return Boolean(data.shop.metafield?.value);
}

async function writeDeletingMark(
  admin: AdminGraphqlClient,
  ownerId: string,
  handle: string,
): Promise<void> {
  const result = await adminJson<{
    metafieldsSet: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_STATE, {
    metafields: [
      {
        ownerId,
        namespace: OUTBOX_STATE_NAMESPACE,
        key: deletingKey(handle),
        type: "single_line_text_field",
        value: "1",
        compareDigest: null,
      },
    ],
  });
  if (!result.metafieldsSet.userErrors.length) return;
  if (result.metafieldsSet.userErrors.some((error) => error.code === "STALE_OBJECT")) {
    return;
  }
  throw new Error(
    result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

async function clearDeletingMark(
  admin: AdminGraphqlClient,
  ownerId: string,
  handle: string,
): Promise<void> {
  const cleared = await adminJson<{
    metafieldsDelete: { userErrors: Array<{ message: string }> };
  }>(admin, DELETE_STATE, {
    metafields: [
      {
        ownerId,
        namespace: OUTBOX_STATE_NAMESPACE,
        key: deletingKey(handle),
      },
    ],
  });
  if (cleared.metafieldsDelete.userErrors.length) {
    logError("klaviyo_outbox_deleting_mark_delete_failed", {
      error: cleared.metafieldsDelete.userErrors
        .map((error) => error.message)
        .join("; "),
    });
  }
}

async function markOutboxDeleting(
  admin: AdminGraphqlClient,
  handle: string,
): Promise<void> {
  if (await readDeletingMark(admin, handle)) return;
  const ownerId = await shopId(admin);
  // The deleting mark is a separate metafield so it survives state
  // deletion. Missing state alone cannot identify a partial erasure.
  await writeDeletingMark(admin, ownerId, handle);
  const stored = await readState(admin, handle);
  if (stored.state.status === "deleting") return;
  const marked: OutboxState = { ...stored.state, status: "deleting" };
  const written = await writeState(
    admin,
    ownerId,
    handle,
    marked,
    stored.digest,
  );
  if (written === "written") return;
  const again = await readState(admin, handle);
  if (again.state.status === "deleting" || (await readDeletingMark(admin, handle))) {
    return;
  }
  throw new Error("outbox delete mark was not confirmed");
}

export async function deleteOutboxEntryConfirmed(
  admin: AdminGraphqlClient,
  entry: Pick<OutboxIdentity, "id" | "handle">,
): Promise<void> {
  // Take the entry out of circulation before either deletion. The
  // deleting mark stays until the metaobject is gone, so a failed
  // second deletion cannot make a dead row look pending again.
  await markOutboxDeleting(admin, entry.handle);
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
    throw new Error(
      cleared.metafieldsDelete.userErrors.map((error) => error.message).join("; "),
    );
  }
  await waitForErasureDeletePauseForTests();
  const deleted = await adminJson<{
    metaobjectDelete: {
      deletedId: string | null;
      userErrors: Array<{ message: string }>;
    };
  }>(admin, DELETE_ENTRY, { id: entry.id });
  if (deleted.metaobjectDelete.userErrors.length || !deleted.metaobjectDelete.deletedId) {
    throw new Error(
      deleted.metaobjectDelete.userErrors.map((error) => error.message).join("; ") ||
        "outbox delete was not confirmed",
    );
  }
  await clearDeletingMark(admin, ownerId, entry.handle);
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
