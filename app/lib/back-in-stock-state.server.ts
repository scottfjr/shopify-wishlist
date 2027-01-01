import { adminJson, type AdminGraphqlClient } from "./admin";
import { settleDefinitionCreate } from "./definition-create.server";
import { logError } from "./log.server";
import { customerGid } from "./saved-items.server";
import { isMarketKey, isShopifyResourceId } from "./saved-items-ids";

export const BACK_IN_STOCK_NAMESPACE = "$app";
export const BACK_IN_STOCK_KEY = "back_in_stock";
export const BACK_IN_STOCK_DEFINITION_TYPE = "$app:back_in_stock";

export type BackInStockSubscription = {
  variantId: string;
  createdAt: string;
};

export type BackInStockMarketState = {
  alerts: boolean;
  changedAt: string;
  subscriptions: BackInStockSubscription[];
};

export type BackInStockDocument = {
  markets: Record<string, BackInStockMarketState>;
};

export type BackInStockRead =
  | { status: "absent"; document: BackInStockDocument }
  | { status: "ok"; document: BackInStockDocument; compareDigest: string | null }
  | { status: "damaged" };

const READ_QUERY = `#graphql
  query CustomerBackInStockState($id: ID!) {
    customer(id: $id) {
      id
      metafield(namespace: "$app", key: "back_in_stock") {
        value
        compareDigest
      }
    }
  }
`;

const DEFINITION_QUERY = `#graphql
  query CustomerBackInStockDefinition {
    metafieldDefinitions(
      first: 1
      ownerType: CUSTOMER
      namespace: "$app"
      key: "back_in_stock"
    ) {
      nodes {
        id
      }
    }
  }
`;

const CREATE_DEFINITION = `#graphql
  mutation CreateCustomerBackInStockDefinition(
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

const SET_MUTATION = `#graphql
  mutation SetCustomerBackInStockState($metafields: [MetafieldsSetInput!]!) {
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

function emptyDocument(): BackInStockDocument {
  return { markets: {} };
}

function parseSubscription(value: unknown): BackInStockSubscription | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isShopifyResourceId(record.variantId)) return null;
  if (typeof record.createdAt !== "string" || Number.isNaN(Date.parse(record.createdAt))) {
    return null;
  }
  return { variantId: String(record.variantId), createdAt: record.createdAt };
}

function parseMarketState(value: unknown): BackInStockMarketState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.alerts !== true && record.alerts !== false) return null;
  if (typeof record.changedAt !== "string" || Number.isNaN(Date.parse(record.changedAt))) {
    return null;
  }
  if (!Array.isArray(record.subscriptions)) return null;
  const subscriptions: BackInStockSubscription[] = [];
  for (const entry of record.subscriptions) {
    const parsed = parseSubscription(entry);
    if (!parsed) return null;
    subscriptions.push(parsed);
  }
  return {
    alerts: record.alerts,
    changedAt: record.changedAt,
    subscriptions,
  };
}

export function parseBackInStockDocument(raw: string | null): BackInStockRead {
  if (raw == null || raw.trim() === "") {
    return { status: "absent", document: emptyDocument() };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    logError("back_in_stock_damaged", { reason: "unparseable" });
    return { status: "damaged" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    logError("back_in_stock_damaged", { reason: "not_object" });
    return { status: "damaged" };
  }
  const record = parsed as Record<string, unknown>;
  if (!record.markets || typeof record.markets !== "object" || Array.isArray(record.markets)) {
    logError("back_in_stock_damaged", { reason: "markets" });
    return { status: "damaged" };
  }
  const markets: Record<string, BackInStockMarketState> = {};
  for (const [marketKey, entry] of Object.entries(
    record.markets as Record<string, unknown>,
  )) {
    if (!isMarketKey(marketKey)) {
      logError("back_in_stock_damaged", { reason: "market_key", marketKey });
      return { status: "damaged" };
    }
    const state = parseMarketState(entry);
    if (!state) {
      logError("back_in_stock_damaged", { reason: "market_state", marketKey });
      return { status: "damaged" };
    }
    markets[marketKey] = state;
  }
  return {
    status: "ok",
    document: { markets },
    compareDigest: null,
  };
}

export function marketAlertsOn(
  read: BackInStockRead,
  marketKey: string,
): boolean | null {
  if (read.status === "damaged") return null;
  const market = read.document.markets[marketKey];
  // Absence means never set, which this brief defines as off.
  if (!market) return false;
  return market.alerts;
}

export function recordedSubscriptions(
  read: BackInStockRead,
): Array<BackInStockSubscription & { marketKey: string }> {
  if (read.status === "damaged") return [];
  const recorded: Array<BackInStockSubscription & { marketKey: string }> = [];
  for (const [marketKey, state] of Object.entries(read.document.markets)) {
    for (const subscription of state.subscriptions) {
      recorded.push({ ...subscription, marketKey });
    }
  }
  return recorded;
}

export async function readBackInStockState(
  admin: AdminGraphqlClient,
  customerId: string,
): Promise<BackInStockRead> {
  const data = await adminJson<{
    customer: {
      metafield: { value: string; compareDigest: string } | null;
    } | null;
  }>(admin, READ_QUERY, { id: customerGid(customerId) });
  if (!data.customer) {
    throw new Error("customer was not found");
  }
  const parsed = parseBackInStockDocument(data.customer.metafield?.value ?? null);
  if (parsed.status === "ok") {
    return {
      ...parsed,
      compareDigest: data.customer.metafield?.compareDigest ?? null,
    };
  }
  return parsed;
}

async function ensureDefinition(admin: AdminGraphqlClient): Promise<void> {
  const existing = await adminJson<{
    metafieldDefinitions: { nodes: Array<{ id: string }> };
  }>(admin, DEFINITION_QUERY);
  if (existing.metafieldDefinitions.nodes.length > 0) return;
  const created = await adminJson<{
    metafieldDefinitionCreate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CREATE_DEFINITION, {
    definition: {
      name: "Back-in-stock alerts",
      namespace: BACK_IN_STOCK_NAMESPACE,
      key: BACK_IN_STOCK_KEY,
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
    BACK_IN_STOCK_DEFINITION_TYPE,
    created.metafieldDefinitionCreate.userErrors,
    (message) => new Error(message),
  );
}

export async function writeBackInStockState(
  admin: AdminGraphqlClient,
  customerId: string,
  document: BackInStockDocument,
  compareDigest: string | null,
): Promise<void> {
  await ensureDefinition(admin);
  const result = await adminJson<{
    metafieldsSet: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, SET_MUTATION, {
    metafields: [
      {
        ownerId: customerGid(customerId),
        namespace: BACK_IN_STOCK_NAMESPACE,
        key: BACK_IN_STOCK_KEY,
        type: "json",
        value: JSON.stringify(document),
        compareDigest,
      },
    ],
  });
  if (result.metafieldsSet.userErrors.length) {
    throw new Error(
      result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
    );
  }
}

export function withMarketAlerts(
  document: BackInStockDocument,
  marketKey: string,
  alerts: boolean,
  changedAt: string,
): BackInStockDocument {
  const current = document.markets[marketKey] ?? {
    alerts: false,
    changedAt,
    subscriptions: [],
  };
  return {
    markets: {
      ...document.markets,
      [marketKey]: {
        ...current,
        alerts,
        changedAt,
      },
    },
  };
}

export function withRecordedSubscription(
  document: BackInStockDocument,
  marketKey: string,
  variantId: string,
  createdAt: string,
): BackInStockDocument {
  const current = document.markets[marketKey] ?? {
    alerts: false,
    changedAt: createdAt,
    subscriptions: [],
  };
  if (current.subscriptions.some((entry) => entry.variantId === variantId)) {
    return document;
  }
  return {
    markets: {
      ...document.markets,
      [marketKey]: {
        ...current,
        subscriptions: [...current.subscriptions, { variantId, createdAt }],
      },
    },
  };
}
