import { createHmac } from "node:crypto";
import { adminJson, type AdminGraphqlClient } from "./admin";
import { settleDefinitionCreate } from "./definition-create.server";
import { canonicalCustomerId } from "./klaviyo-outbox.server";
import { logError, logInfo } from "./log.server";

export const ERASURE_TOMBSTONE_TYPE = "$app:erasure_tombstone";
export const ERASURE_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const ERASURE_TOMBSTONE_SECRET_FAULT =
  "erasure_tombstone_secret_unreadable";

const DEFINITION_QUERY = `#graphql
  query ErasureTombstoneDefinition($type: String!) {
    metaobjectDefinitionByType(type: $type) { id }
  }
`;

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
    metaobjectDefinitionByType: { id: string } | null;
  }>(admin, DEFINITION_QUERY, { type: ERASURE_TOMBSTONE_TYPE });
  if (existing.metaobjectDefinitionByType?.id) return;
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
): Promise<{ id: string; hash: string } | null> {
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
  return { id: data.metaobjectByHandle.id, hash: field.value };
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
}

export async function checkErasureTombstone(
  admin: AdminGraphqlClient,
  customerId: string | null,
): Promise<TombstoneCheck> {
  const secret = currentSecret();
  if (!secret || !customerId) return "unreadable";
  try {
    await ensureErasureTombstoneDefinition(admin);
    const domain = await shopDomain(admin);
    const hashes = [erasureTombstoneHash(secret, domain, customerId)];
    const previous = previousSecret();
    if (previous) hashes.push(erasureTombstoneHash(previous, domain, customerId));
    for (const hash of hashes) {
      const found = await readTombstone(admin, hash);
      if (found) return "hit";
    }
    return "miss";
  } catch (error) {
    logError("erasure_tombstone_unreadable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return "unreadable";
  }
}

async function listTombstones(
  admin: AdminGraphqlClient,
): Promise<Array<{ id: string; createdAt: string | null }>> {
  const nodes: Array<{ id: string; createdAt: string | null }> = [];
  let cursor: string | null = null;
  for (;;) {
    const data: {
      metaobjects: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{ id: string; createdAt: string | null }>;
      };
    } = await adminJson(admin, LIST_ENTRIES, {
      type: ERASURE_TOMBSTONE_TYPE,
      cursor,
    });
    for (const node of data.metaobjects.nodes) {
      nodes.push({ id: node.id, createdAt: node.createdAt ?? null });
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

export async function sweepExpiredErasureTombstones(
  admin: AdminGraphqlClient,
  nowMs = Date.now(),
): Promise<void> {
  try {
    await ensureErasureTombstoneDefinition(admin);
    const nodes = await listTombstones(admin);
    for (const node of nodes) {
      if (!node.createdAt) continue;
      const created = Date.parse(node.createdAt);
      if (!Number.isFinite(created)) continue;
      if (nowMs - created <= ERASURE_TOMBSTONE_TTL_MS) continue;
      await deleteTombstone(admin, node.id);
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
  await ensureErasureTombstoneDefinition(admin);
  const nodes = await listTombstones(admin);
  for (const node of nodes) {
    await deleteTombstone(admin, node.id);
  }
}

export function noteTombstoneHits(count: number): void {
  if (count <= 0) return;
  logInfo("erasure_tombstone_hits", { count });
}
