import { adminJson, type AdminGraphqlClient } from "./admin";
import { settleDefinitionCreate } from "./definition-create.server";
import { logError } from "./log.server";
import {
  parseSettingsDocument,
  resolveMarketSettings,
} from "./settings-document";
import { SYSTEM_MAX, readSettingsDocument } from "./settings.server";

export const LIST_NAMESPACE = "$app";
export const FIELD_SIZE_GUARD_BYTES = 120 * 1024;
export const MAX_WRITE_ATTEMPTS = 3;

// Compact item shape from design note section 3 (D-008). The module stores
// these keys as supplied, except `t`, which is rewritten to UTC on write.
// `p`/`v` identify the product and variant. `t` is the saved date used
// for newest-first reads and oldest-item removal.
export type SavedItemPrice = {
  amount: string;
  currency: string;
};

export type SavedItem = {
  p: string;
  v: string | null;
  t: string;
  i: string | null;
  s: string;
  // Storefront saves record a surface. Imports have none, so `w` is absent.
  w?: string;
  pr: SavedItemPrice | null;
};

export type AddItemResult = {
  list: SavedItem[];
  removed: SavedItem | null;
};

export class SavedItemsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SavedItemsError";
  }
}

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

const LIST_DEFINITION_QUERY = `#graphql
  query CustomerSavedItemsDefinition($key: String!) {
    metafieldDefinitions(
      first: 1
      ownerType: CUSTOMER
      namespace: "$app"
      key: $key
    ) {
      nodes {
        id
      }
    }
  }
`;

const CREATE_DEFINITION_MUTATION = `#graphql
  mutation CreateCustomerSavedItemsDefinition(
    $definition: MetafieldDefinitionInput!
  ) {
    metafieldDefinitionCreate(definition: $definition) {
      createdDefinition {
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
      }
    }
  }
`;

type StoredList = {
  customerGid: string;
  key: string;
  items: SavedItem[];
  compareDigest: string | null;
  rawValue: string | null;
};

export function listMetafieldKey(marketKey: string): string {
  const key = `list_${marketKey}`;
  if (key.length < 2 || key.length > 64) {
    throw new SavedItemsError(
      `saved-items metafield key ${key} is outside Shopify's 2-64 character limit`,
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(marketKey)) {
    throw new SavedItemsError("marketKey contains characters Shopify keys cannot use");
  }
  return key;
}

export function customerGid(customerId: string): string {
  if (customerId.startsWith("gid://shopify/Customer/")) {
    return customerId;
  }
  if (!/^\d+$/.test(customerId)) {
    throw new SavedItemsError("customerId must be a Shopify customer ID");
  }
  return `gid://shopify/Customer/${customerId}`;
}

export function fieldByteSize(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

// Fixed UTC form written for every `t`: YYYY-MM-DDTHH:mm:ss.sssZ.
// Reads and eviction still parse the instant, so a legacy offset value
// already on the customer record is ordered correctly until the next write.
export function normaliseSavedAt(value: string): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new SavedItemsError(
      `saved-items date ${value} is not a valid date/time`,
    );
  }
  return new Date(ms).toISOString();
}

function savedAtMs(value: string): number {
  return Date.parse(normaliseSavedAt(value));
}

function withUtcSavedAt(item: SavedItem): SavedItem {
  return { ...item, t: normaliseSavedAt(item.t) };
}

function newestFirst(items: SavedItem[]): SavedItem[] {
  return [...items].sort(
    (left, right) => savedAtMs(right.t) - savedAtMs(left.t),
  );
}

function oldestIndex(items: SavedItem[]): number {
  let index = 0;
  for (let i = 1; i < items.length; i += 1) {
    if (savedAtMs(items[i]!.t) < savedAtMs(items[index]!.t)) {
      index = i;
    }
  }
  return index;
}

function parseList(raw: string | null): SavedItem[] {
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new SavedItemsError("saved-items field is not a JSON array");
  }
  return parsed as SavedItem[];
}

function serializeList(items: SavedItem[]): string {
  return JSON.stringify(items);
}

function limitFromDocument(raw: Record<string, unknown>): number {
  const parsed = parseSettingsDocument(JSON.stringify(raw ?? {}));
  if (
    parsed.damage.document ||
    parsed.damage.savedItemsLimit ||
    parsed.savedItemsLimit == null
  ) {
    throw new SavedItemsError("saved-items limit is damaged");
  }
  return Math.min(parsed.savedItemsLimit, SYSTEM_MAX);
}

async function configuredLimit(
  admin: AdminGraphqlClient,
  snapshot?: Record<string, unknown>,
): Promise<number> {
  if (snapshot) return limitFromDocument(snapshot);
  return limitFromDocument(await readSettingsDocument(admin));
}

export function marketIsWritable(
  raw: Record<string, unknown>,
  marketKey: string,
): boolean {
  const parsed = parseSettingsDocument(JSON.stringify(raw));
  return resolveMarketSettings(parsed, marketKey).enabled;
}

export type CustomerListSnapshot = StoredList;

export async function readCustomerListSnapshot(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  request: AdminRequest = adminJson,
): Promise<CustomerListSnapshot | null> {
  const customerIdGid = customerGid(customerId);
  const key = listMetafieldKey(marketKey);
  const data = await request<{
    customer: {
      id: string;
      metafield: { value: string; compareDigest: string } | null;
    } | null;
  }>(admin, CUSTOMER_LIST_QUERY, { id: customerIdGid, key });

  if (!data.customer) return null;

  return {
    customerGid: customerIdGid,
    key,
    items: parseList(data.customer.metafield?.value ?? null),
    compareDigest: data.customer.metafield?.compareDigest ?? null,
    rawValue: data.customer.metafield?.value ?? null,
  };
}

export async function writeCustomerListSnapshot(
  admin: AdminGraphqlClient,
  stored: CustomerListSnapshot,
  items: SavedItem[],
  request: AdminRequest = adminJson,
): Promise<"written" | "stale"> {
  const value = serializeList(items.map(withUtcSavedAt));
  if (fieldByteSize(value) > FIELD_SIZE_GUARD_BYTES) {
    logError("saved_items_field_size_refused", {
      customerId: stored.customerGid,
      key: stored.key,
      bytes: fieldByteSize(value),
      guardBytes: FIELD_SIZE_GUARD_BYTES,
    });
    throw new SavedItemsError(
      `saved-items field would exceed the ${FIELD_SIZE_GUARD_BYTES} byte guard`,
    );
  }

  const result = await request<{
    metafieldsSet: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_LIST_MUTATION, {
    metafields: [
      {
        ownerId: stored.customerGid,
        namespace: LIST_NAMESPACE,
        key: stored.key,
        type: "json",
        value,
        compareDigest: stored.compareDigest,
      },
    ],
  });

  if (!result.metafieldsSet.userErrors.length) {
    return "written";
  }
  if (isStaleWrite(result.metafieldsSet.userErrors)) {
    return "stale";
  }
  throw new SavedItemsError(
    result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

export function serializeSavedItems(items: SavedItem[]): string {
  return serializeList(items.map(withUtcSavedAt));
}

async function readStoredList(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
): Promise<StoredList> {
  const customerIdGid = customerGid(customerId);
  const key = listMetafieldKey(marketKey);
  const data = await adminJson<{
    customer: {
      id: string;
      metafield: { value: string; compareDigest: string } | null;
    } | null;
  }>(admin, CUSTOMER_LIST_QUERY, { id: customerIdGid, key });

  if (!data.customer) {
    throw new SavedItemsError(`customer ${customerIdGid} was not found`);
  }

  return {
    customerGid: customerIdGid,
    key,
    items: parseList(data.customer.metafield?.value ?? null),
    compareDigest: data.customer.metafield?.compareDigest ?? null,
    rawValue: data.customer.metafield?.value ?? null,
  };
}

export type AdminRequest = <T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
) => Promise<T>;

export async function ensureListDefinition(
  admin: AdminGraphqlClient,
  marketKey: string,
  request: AdminRequest = adminJson,
): Promise<void> {
  const key = listMetafieldKey(marketKey);
  const existing = await request<{
    metafieldDefinitions: { nodes: Array<{ id: string }> };
  }>(admin, LIST_DEFINITION_QUERY, { key });

  if (existing.metafieldDefinitions.nodes.length > 0) {
    return;
  }

  const created = await request<{
    metafieldDefinitionCreate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CREATE_DEFINITION_MUTATION, {
    definition: {
      name: "Saved items list",
      namespace: LIST_NAMESPACE,
      key,
      type: "json",
      ownerType: "CUSTOMER",
      access: {
        admin: "MERCHANT_READ",
        storefront: "NONE",
        customerAccount: "NONE",
      },
    },
  });

  settleDefinitionCreate(
    key,
    created.metafieldDefinitionCreate.userErrors,
    (message) => new SavedItemsError(message),
  );
}

function isStaleWrite(
  userErrors: Array<{ code?: string | null; message: string }>,
): boolean {
  return userErrors.some((error) => error.code === "STALE_OBJECT");
}

async function writeStoredList(
  admin: AdminGraphqlClient,
  stored: StoredList,
  items: SavedItem[],
): Promise<"written" | "stale"> {
  const value = serializeList(items.map(withUtcSavedAt));
  if (fieldByteSize(value) > FIELD_SIZE_GUARD_BYTES) {
    logError("saved_items_field_size_refused", {
      customerId: stored.customerGid,
      key: stored.key,
      bytes: fieldByteSize(value),
      guardBytes: FIELD_SIZE_GUARD_BYTES,
    });
    throw new SavedItemsError(
      `saved-items field would exceed the ${FIELD_SIZE_GUARD_BYTES} byte guard`,
    );
  }

  const result = await adminJson<{
    metafieldsSet: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, SET_LIST_MUTATION, {
    metafields: [
      {
        ownerId: stored.customerGid,
        namespace: LIST_NAMESPACE,
        key: stored.key,
        type: "json",
        value,
        compareDigest: stored.compareDigest,
      },
    ],
  });

  if (!result.metafieldsSet.userErrors.length) {
    return "written";
  }
  if (isStaleWrite(result.metafieldsSet.userErrors)) {
    return "stale";
  }
  throw new SavedItemsError(
    result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
  );
}

async function mutateList(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  mutate: (items: SavedItem[]) => { items: SavedItem[]; removed: SavedItem | null },
): Promise<AddItemResult> {
  await ensureListDefinition(admin, marketKey);
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    const stored = await readStoredList(admin, customerId, marketKey);
    const next = mutate(stored.items);
    const items = next.items.map(withUtcSavedAt);
    const sameItems = serializeList(stored.items) === serializeList(items);
    if (sameItems && (stored.rawValue !== null || items.length === 0)) {
      return { list: newestFirst(stored.items), removed: next.removed };
    }

    try {
      const outcome = await writeStoredList(admin, stored, items);
      if (outcome === "written") {
        return { list: newestFirst(items), removed: next.removed };
      }
    } catch (error) {
      lastError = error;
      if (error instanceof SavedItemsError && error.message.includes("byte guard")) {
        throw error;
      }
      logError("saved_items_write_failed", {
        customerId,
        marketKey,
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  logError("saved_items_compare_and_set_exhausted", {
    customerId,
    marketKey,
    attempts: MAX_WRITE_ATTEMPTS,
    error: lastError instanceof Error ? lastError.message : "stale write",
  });
  throw new SavedItemsError(
    "saved-items write failed after 3 compare-and-set attempts",
  );
}

export async function getList(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
): Promise<SavedItem[]> {
  const stored = await readStoredList(admin, customerId, marketKey);
  return newestFirst(stored.items);
}

export async function addItem(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  item: SavedItem,
  settingsSnapshot?: Record<string, unknown>,
): Promise<AddItemResult> {
  const limit = await configuredLimit(admin, settingsSnapshot);

  const saved = withUtcSavedAt(item);

  return mutateList(admin, customerId, marketKey, (items) => {
    const next = items.map((entry) => ({ ...entry }));
    const sameVariant = next.findIndex(
      (entry) => entry.p === saved.p && entry.v === saved.v,
    );
    if (sameVariant >= 0) {
      next[sameVariant] = { ...saved };
      return { items: next, removed: null };
    }

    const sameProduct = next.findIndex((entry) => entry.p === saved.p);
    if (sameProduct >= 0) {
      next[sameProduct] = { ...saved };
      return { items: next, removed: null };
    }

    let removed: SavedItem | null = null;
    if (next.length >= limit) {
      const index = oldestIndex(next);
      removed = next[index] ?? null;
      next.splice(index, 1);
    }
    next.push({ ...saved });
    if (next.length > SYSTEM_MAX) {
      throw new SavedItemsError(
        `saved-items list would exceed the system maximum of ${SYSTEM_MAX}`,
      );
    }
    return { items: next, removed };
  });
}

export async function removeItem(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  productId: string,
): Promise<{ list: SavedItem[]; removed: SavedItem | null }> {
  return mutateList(admin, customerId, marketKey, (items) => {
    const removed = items.find((entry) => entry.p === productId) ?? null;
    return {
      items: items.filter((entry) => entry.p !== productId),
      removed,
    };
  });
}

export type SavedItemMatch = {
  p: string;
  v: string | null;
  t: string;
};

function sameIdentity(entry: SavedItem, match: SavedItemMatch): boolean {
  const entryVariant = entry.v == null || entry.v === "" ? null : String(entry.v);
  const matchVariant = match.v == null || match.v === "" ? null : String(match.v);
  return (
    String(entry.p) === String(match.p) &&
    entryVariant === matchVariant &&
    entry.t === match.t
  );
}

// Targeted commit: remove an entry only when product, size and saved date
// still match what was staged. A re-save or size change wins and is kept.
export async function removeMatchingItems(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  matches: SavedItemMatch[],
): Promise<{ list: SavedItem[]; removed: SavedItem[] }> {
  await ensureListDefinition(admin, marketKey);
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    const stored = await readStoredList(admin, customerId, marketKey);
    const removed: SavedItem[] = [];
    const next = stored.items.filter((entry) => {
      const matched = matches.some((match) => sameIdentity(entry, match));
      if (matched) removed.push(entry);
      return !matched;
    });
    const items = next.map(withUtcSavedAt);
    const sameItems = serializeList(stored.items) === serializeList(items);
    if (sameItems && (stored.rawValue !== null || items.length === 0)) {
      return { list: newestFirst(stored.items), removed };
    }

    try {
      const outcome = await writeStoredList(admin, stored, items);
      if (outcome === "written") {
        return { list: newestFirst(items), removed };
      }
    } catch (error) {
      lastError = error;
      if (error instanceof SavedItemsError && error.message.includes("byte guard")) {
        throw error;
      }
      logError("saved_items_write_failed", {
        customerId,
        marketKey,
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  logError("saved_items_compare_and_set_exhausted", {
    customerId,
    marketKey,
    attempts: MAX_WRITE_ATTEMPTS,
    error: lastError instanceof Error ? lastError.message : "stale write",
  });
  throw new SavedItemsError(
    "saved-items write failed after 3 compare-and-set attempts",
  );
}

// Size change keeps the saved instant so the entry stays in the same
// newest-first position (Brief #4 AC-5). The price when saved is the new
// variant's price, or null when that price cannot be determined.
export async function changeVariant(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  productId: string,
  variantId: string | null,
  priceWhenSaved: SavedItemPrice | null = null,
): Promise<SavedItem[]> {
  const result = await mutateList(admin, customerId, marketKey, (items) => ({
    items: items.map((entry) =>
      entry.p === productId
        ? { ...entry, v: variantId, pr: priceWhenSaved }
        : entry,
    ),
    removed: null,
  }));
  return result.list;
}

export type MergeWriteResult = {
  list: SavedItem[];
  notKept: Array<{ p: string | null; v: string | null; reason: "invalid" | "limit" }>;
  added: SavedItem[];
};

// One compare-and-swap write of the merged market list. Guest `t` values
// are kept; a refused or unconfirmed write leaves the stored list unchanged.
export async function mergeGuestList(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  guestItems: SavedItem[],
  invalid: Array<{ p: string | null; v: string | null; reason: "invalid" | "limit" }>,
  settingsSnapshot?: Record<string, unknown>,
): Promise<MergeWriteResult> {
  const { computeMerge } = await import("./saved-items-merge.server");
  await ensureListDefinition(admin, marketKey);
  const limit = await configuredLimit(admin, settingsSnapshot);

  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    const stored = await readStoredList(admin, customerId, marketKey);
    const computed = computeMerge(stored.items, guestItems, invalid, limit);
    const items = computed.items.map(withUtcSavedAt);
    const sameItems = serializeList(stored.items) === serializeList(items);
    if (sameItems && (stored.rawValue !== null || items.length === 0)) {
      return {
        list: newestFirst(stored.items),
        notKept: computed.notKept,
        added: computed.added,
      };
    }

    try {
      const outcome = await writeStoredList(admin, stored, items);
      if (outcome === "written") {
        const confirmed = await readStoredList(admin, customerId, marketKey);
        const expected = serializeList(items);
        if (confirmed.rawValue !== expected) {
          throw new SavedItemsError(
            "saved-items merge write was not confirmed",
          );
        }
        return {
          list: newestFirst(items),
          notKept: computed.notKept,
          added: computed.added,
        };
      }
    } catch (error) {
      lastError = error;
      if (error instanceof SavedItemsError && error.message.includes("byte guard")) {
        throw error;
      }
      logError("saved_items_write_failed", {
        customerId,
        marketKey,
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  logError("saved_items_compare_and_set_exhausted", {
    customerId,
    marketKey,
    attempts: MAX_WRITE_ATTEMPTS,
    error: lastError instanceof Error ? lastError.message : "stale write",
  });
  throw new SavedItemsError(
    "saved-items write failed after 3 compare-and-set attempts",
  );
}
