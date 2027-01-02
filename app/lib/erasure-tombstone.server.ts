import { createHmac } from "node:crypto";
import { adminJson, type AdminGraphqlClient } from "./admin";
import {
  DefinitionBlockedError,
  settleDefinitionCreate,
} from "./definition-create.server";
import {
  canonicalCustomerId,
  listOutboxEntries,
} from "./klaviyo-outbox.server";
import { logError, logInfo } from "./log.server";

export const ERASURE_TOMBSTONE_TYPE = "$app:erasure_tombstone";
export const ERASURE_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const ERASURE_TOMBSTONE_SECRET_FAULT =
  "erasure_tombstone_secret_unreadable";

const DEFINITION_QUERY = `#graphql
  query ErasureTombstoneDefinition($type: String!) {
    metaobjectDefinitionByType(type: $type) {
      id
      fieldDefinitions { key }
    }
  }
`;

const TOMBSTONE_FIELD_KEYS = ["customer_hash", "completed_at"] as const;

const CREATE_DEFINITION = `#graphql
  mutation EnsureErasureTombstoneDefinition(
    $definition: MetaobjectDefinitionCreateInput!
  ) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition { id }
      userErrors { field message code }
    }
  }
`;

const CREATE_ENTRY = `#graphql
  mutation CreateErasureTombstone($metaobject: MetaobjectCreateInput!) {
    metaobjectCreate(metaobject: $metaobject) {
      metaobject { id handle }
      userErrors { field message code }
    }
  }
`;

const READ_ENTRY = `#graphql
  query ReadErasureTombstone($handle: MetaobjectHandleInput!) {
    metaobjectByHandle(handle: $handle) {
      id
      handle
      fields { key value }
    }
  }
`;

const LIST_ENTRIES = `#graphql
  query ListErasureTombstones($type: String!, $cursor: String) {
    metaobjects(type: $type, first: 50, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { id handle createdAt fields { key value } }
    }
  }
`;

const UPDATE_ENTRY = `#graphql
  mutation UpdateErasureTombstone($id: ID!, $metaobject: MetaobjectUpdateInput!) {
    metaobjectUpdate(id: $id, metaobject: $metaobject) {
      metaobject { id }
      userErrors { message code }
    }
  }
`;

const DELETE_ENTRY = `#graphql
  mutation DeleteErasureTombstone($id: ID!) {
    metaobjectDelete(id: $id) {
      deletedId
      userErrors { message code }
    }
  }
`;

const SHOP_DOMAIN = `#graphql
  query ErasureTombstoneShop {
    shop { myshopifyDomain }
  }
`;

export type TombstoneCheck = "hit" | "miss" | "unreadable";

const tombstoneLocks = new Map<string, Promise<void>>();
let sweepListedPauseForTests: Promise<void> | null = null;
let sweepListedForTests: (() => void) | null = null;
let sweepBeforeCandidateForTests:
  | ((handle: string) => Promise<void>)
  | null = null;
let sweepAfterHoldForTests: ((handle: string) => Promise<void>) | null = null;

export function pauseErasureTombstoneSweepForTests(
  pause: Promise<void> | null,
  onListed: (() => void) | null = null,
): void {
  sweepListedPauseForTests = pause;
  sweepListedForTests = onListed;
}

export function pauseErasureTombstoneCandidateForTests(
  beforeCandidate: ((handle: string) => Promise<void>) | null,
): void {
  sweepBeforeCandidateForTests = beforeCandidate;
}

export function pauseErasureTombstoneHoldForTests(
  afterHold: ((handle: string) => Promise<void>) | null,
): void {
  sweepAfterHoldForTests = afterHold;
}

export async function withTombstoneLock<T>(
  shop: string,
  work: () => Promise<T>,
): Promise<T> {
  const previous = tombstoneLocks.get(shop) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  tombstoneLocks.set(
    shop,
    previous.then(() => current),
  );
  await previous;
  try {
    return await work();
  } finally {
    release();
  }
}

function stillExpired(
  completedAt: string | null,
  nowMs: number,
): boolean {
  if (!completedAt) return false;
  const completed = Date.parse(completedAt);
  if (!Number.isFinite(completed)) return false;
  return nowMs - completed > ERASURE_TOMBSTONE_TTL_MS;
}

function envSecret(name: string): string | null {
  const value = (process.env[name] ?? "").trim();
  return value ? value : null;
}

export function erasureTombstoneSecretConfigured(): boolean {
  return envSecret("SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET") != null;
}

function currentSecret(): string | null {
  return envSecret("SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET");
}

function previousSecret(): string | null {
  return envSecret("SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET_PREVIOUS");
}

function perShopKey(secret: string, shopDomain: string): Buffer {
  return createHmac("sha256", secret).update(`shop:${shopDomain}`).digest();
}

export function erasureTombstoneHash(
  secret: string,
  shopDomain: string,
  customerId: string,
): string {
  return createHmac("sha256", perShopKey(secret, shopDomain))
    .update(canonicalCustomerId(customerId))
    .digest("hex");
}

async function shopDomain(admin: AdminGraphqlClient): Promise<string> {
  const data = await adminJson<{ shop: { myshopifyDomain: string } }>(
    admin,
    SHOP_DOMAIN,
  );
  const domain = data.shop?.myshopifyDomain?.trim();
  if (!domain) throw new Error("shop domain unreadable");
  return domain;
}

export async function ensureErasureTombstoneDefinition(
  admin: AdminGraphqlClient,
): Promise<void> {
  const existing = await adminJson<{
    metaobjectDefinitionByType: {
      id: string;
      fieldDefinitions?: Array<{ key: string }>;
    } | null;
  }>(admin, DEFINITION_QUERY, { type: ERASURE_TOMBSTONE_TYPE });
  if (existing.metaobjectDefinitionByType?.id) {
    const present = new Set(
      (existing.metaobjectDefinitionByType.fieldDefinitions ?? []).map(
        (field) => field.key,
      ),
    );
    const missing = TOMBSTONE_FIELD_KEYS.filter((key) => !present.has(key));
    if (missing.length) {
      const firstMessage = `erasure tombstone definition is missing ${missing.join(", ")}`;
      logError("definition_blocked", {
        type: ERASURE_TOMBSTONE_TYPE,
        error: firstMessage,
      });
      throw new DefinitionBlockedError(ERASURE_TOMBSTONE_TYPE, firstMessage);
    }
    return;
  }
  const created = await adminJson<{
    metaobjectDefinitionCreate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CREATE_DEFINITION, {
    definition: {
      type: ERASURE_TOMBSTONE_TYPE,
      name: "Erasure tombstone",
      description:
        "Keyed hash of an erased customer, kept so a late outbox row is never sent",
      access: { admin: "MERCHANT_READ" },
      fieldDefinitions: [
        {
          key: "customer_hash",
          name: "Customer hash",
          type: "single_line_text_field",
          required: true,
        },
        {
          key: "completed_at",
          name: "Erasure completed at",
          type: "single_line_text_field",
          required: false,
        },
      ],
    },
  });
  settleDefinitionCreate(
    ERASURE_TOMBSTONE_TYPE,
    created.metaobjectDefinitionCreate.userErrors,
  );
}

async function readTombstone(
  admin: AdminGraphqlClient,
  hash: string,
): Promise<{ id: string; hash: string; completedAt: string | null } | null> {
  const data = await adminJson<{
    metaobjectByHandle: {
      id: string;
      handle: string;
      fields: Array<{ key: string; value: string | null }>;
    } | null;
  }>(admin, READ_ENTRY, {
    handle: { type: ERASURE_TOMBSTONE_TYPE, handle: hash },
  });
  if (!data.metaobjectByHandle) return null;
  const field = data.metaobjectByHandle.fields.find(
    (entry) => entry.key === "customer_hash",
  );
  if (!field?.value) throw new Error("erasure tombstone unreadable");
  const completed = data.metaobjectByHandle.fields.find(
    (entry) => entry.key === "completed_at",
  );
  return {
    id: data.metaobjectByHandle.id,
    hash: field.value,
    completedAt: completed?.value || null,
  };
}

export async function writeErasureTombstone(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<void> {
  const secret = currentSecret();
  if (!secret) {
    throw new Error("erasure tombstone secret unreadable");
  }
  await ensureErasureTombstoneDefinition(admin);
  const domain = await shopDomain(admin);
  await withTombstoneLock(domain, async () => {
    const hash = erasureTombstoneHash(secret, domain, customerId);
    const existing = await readTombstone(admin, hash);
    if (existing) {
      if (existing.hash !== hash) {
        throw new Error("erasure tombstone write was not confirmed");
      }
      return;
    }
    const created = await adminJson<{
      metaobjectCreate: {
        metaobject: { id: string; handle: string } | null;
        userErrors: Array<{ message: string }>;
      };
    }>(admin, CREATE_ENTRY, {
      metaobject: {
        type: ERASURE_TOMBSTONE_TYPE,
        handle: hash,
        fields: [{ key: "customer_hash", value: hash }],
      },
    });
    if (
      created.metaobjectCreate.userErrors.length ||
      !created.metaobjectCreate.metaobject
    ) {
      const raced = await readTombstone(admin, hash);
      if (raced?.hash === hash) return;
      throw new Error(
        created.metaobjectCreate.userErrors.map((error) => error.message).join("; ") ||
          "erasure tombstone write was not confirmed",
      );
    }
    const confirmed = await readTombstone(admin, hash);
    if (confirmed?.hash !== hash) {
      throw new Error("erasure tombstone write was not confirmed");
    }
  });
}

export async function markErasureTombstoneCompleted(
  admin: AdminGraphqlClient,
  customerId: string,
  completedAt = new Date().toISOString(),
): Promise<void> {
  const secret = currentSecret();
  if (!secret) {
    throw new Error("erasure tombstone secret unreadable");
  }
  await ensureErasureTombstoneDefinition(admin);
  const domain = await shopDomain(admin);
  await withTombstoneLock(domain, async () => {
    const hash = erasureTombstoneHash(secret, domain, customerId);
    const existing = await readTombstone(admin, hash);
    if (!existing) {
      throw new Error("erasure tombstone write was not confirmed");
    }
    const updated = await adminJson<{
      metaobjectUpdate: { userErrors: Array<{ message: string }> };
    }>(admin, UPDATE_ENTRY, {
      id: existing.id,
      metaobject: {
        fields: [{ key: "completed_at", value: completedAt }],
      },
    });
    if (updated.metaobjectUpdate.userErrors.length) {
      throw new Error(
        updated.metaobjectUpdate.userErrors.map((error) => error.message).join("; "),
      );
    }
    const confirmed = await readTombstone(admin, hash);
    if (confirmed?.completedAt !== completedAt) {
      throw new Error("erasure tombstone completion was not confirmed");
    }
  });
}

export type TombstoneCheckResult = {
  result: TombstoneCheck;
  domain: string | null;
};

export async function checkErasureTombstone(
  admin: AdminGraphqlClient,
  customerId: string | null,
): Promise<TombstoneCheckResult> {
  const secret = currentSecret();
  if (!secret || !customerId) return { result: "unreadable", domain: null };
  try {
    await ensureErasureTombstoneDefinition(admin);
    const domain = await shopDomain(admin);
    const hashes = [erasureTombstoneHash(secret, domain, customerId)];
    const previous = previousSecret();
    if (previous) hashes.push(erasureTombstoneHash(previous, domain, customerId));
    for (const hash of hashes) {
      const found = await readTombstone(admin, hash);
      if (found) return { result: "hit", domain };
    }
    return { result: "miss", domain };
  } catch (error) {
    logError("erasure_tombstone_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { result: "unreadable", domain: null };
  }
}

async function listTombstones(
  admin: AdminGraphqlClient,
): Promise<Array<{ id: string; handle: string; completedAt: string | null }>> {
  const nodes: Array<{
    id: string;
    handle: string;
    completedAt: string | null;
  }> = [];
  let cursor: string | null = null;
  for (;;) {
    const data: {
      metaobjects: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          id: string;
          handle: string;
          fields?: Array<{ key: string; value: string | null }>;
        }>;
      };
    } = await adminJson(admin, LIST_ENTRIES, {
      type: ERASURE_TOMBSTONE_TYPE,
      cursor,
    });
    for (const node of data.metaobjects.nodes) {
      const completed = node.fields?.find((field) => field.key === "completed_at");
      nodes.push({
        id: node.id,
        handle: node.handle,
        completedAt: completed?.value || null,
      });
    }
    if (!data.metaobjects.pageInfo.hasNextPage) break;
    cursor = data.metaobjects.pageInfo.endCursor;
  }
  return nodes;
}

async function deleteTombstone(
  admin: AdminGraphqlClient,
  id: string,
): Promise<void> {
  const deleted = await adminJson<{
    metaobjectDelete: {
      deletedId: string | null;
      userErrors: Array<{ message: string }>;
    };
  }>(admin, DELETE_ENTRY, { id });
  if (
    deleted.metaobjectDelete.userErrors.length ||
    !deleted.metaobjectDelete.deletedId
  ) {
    throw new Error(
      deleted.metaobjectDelete.userErrors.map((error) => error.message).join("; ") ||
        "erasure tombstone delete was not confirmed",
    );
  }
}

async function hashesForUnsentCustomers(
  admin: AdminGraphqlClient,
): Promise<Set<string>> {
  const secret = currentSecret();
  if (!secret) {
    throw new Error("erasure tombstone secret unreadable");
  }
  const domain = await shopDomain(admin);
  const previous = previousSecret();
  const hashes = new Set<string>();
  const entries = await listOutboxEntries(admin);
  for (const entry of entries) {
    if (
      !entry.customerId ||
      (entry.state.status !== "pending" && entry.state.status !== "deleting")
    ) {
      continue;
    }
    hashes.add(erasureTombstoneHash(secret, domain, entry.customerId));
    if (previous) {
      hashes.add(erasureTombstoneHash(previous, domain, entry.customerId));
    }
  }
  return hashes;
}

export async function sweepExpiredErasureTombstones(
  admin: AdminGraphqlClient,
  nowMs = Date.now(),
): Promise<void> {
  try {
    await ensureErasureTombstoneDefinition(admin);
    const nodes = await listTombstones(admin);
    const expired = nodes.filter((node) => stillExpired(node.completedAt, nowMs));
    if (!expired.length) return;
    sweepListedForTests?.();
    if (sweepListedPauseForTests) await sweepListedPauseForTests;
    const domain = await shopDomain(admin);
    for (const node of expired) {
      if (sweepBeforeCandidateForTests) {
        await sweepBeforeCandidateForTests(node.handle);
      }
      await withTombstoneLock(domain, async () => {
        let fresh: { id: string; completedAt: string | null } | null;
        try {
          fresh = await readTombstone(admin, node.handle);
        } catch {
          // An unreadable re-read is not a confirmed expiry.
          return;
        }
        if (!fresh || !stillExpired(fresh.completedAt, nowMs)) return;
        // Re-list immediately before this delete. An entry that was invisible
        // when an earlier candidate was checked can surface before this one.
        const held = await hashesForUnsentCustomers(admin);
        if (sweepAfterHoldForTests) await sweepAfterHoldForTests(node.handle);
        // A hit entry must never become sendable because the tombstone expired
        // while the row was still pending or deleting.
        if (held.has(node.handle)) return;
        // The listing is not atomic. An entry can surface after that read
        // and before this delete, so list again immediately before deleting.
        const heldAgain = await hashesForUnsentCustomers(admin);
        if (heldAgain.has(node.handle)) return;
        await deleteTombstone(admin, fresh.id);
      });
    }
  } catch (error) {
    logError("erasure_tombstone_sweep_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function deleteAllErasureTombstones(
  admin: AdminGraphqlClient,
): Promise<void> {
  // Shop deletion must remove existing records even when a legacy
  // definition is missing a declared field.
  const nodes = await listTombstones(admin);
  for (const node of nodes) {
    await deleteTombstone(admin, node.id);
  }
}

export function noteTombstoneHits(count: number): void {
  if (count <= 0) return;
  logInfo("erasure_tombstone_hits", { count });
}
