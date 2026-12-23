import { isShopifyResourceId } from "./saved-items-ids";

export const MAX_IMPORT_OPERATIONS = 1000;

export type ImportAction = "add" | "delete";

export type ImportOperation = {
  action: ImportAction;
  customerId: string;
  marketKey: string;
  productId: string;
  variantId: string | null;
  savedAt: string | null;
};

export type ImportSubmission = {
  shop: string;
  validateOnly: boolean;
  operations: ImportOperation[];
};

const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

export function parseImportInstant(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return null;
  const match = INSTANT.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return null;
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

function resourceId(value: unknown): string | null {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 1) return null;
    const asString = String(value);
    return isShopifyResourceId(asString) ? asString : null;
  }
  if (typeof value === "string" && value.startsWith("gid://shopify/")) {
    const id = value.slice(value.lastIndexOf("/") + 1);
    return isShopifyResourceId(id) ? id : null;
  }
  return isShopifyResourceId(value) ? value : null;
}

export function readShopFromBody(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const shop = (body as { shop?: unknown }).shop;
  if (typeof shop !== "string" || !shop.trim()) return null;
  return shop.trim();
}

export function validateImportSubmission(
  body: unknown,
  nowMs: number = Date.now(),
):
  | { ok: true; submission: ImportSubmission }
  | { ok: false; status: 400; error: string; position?: number } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "missing_shop" };
  }
  const record = body as Record<string, unknown>;
  const shop = readShopFromBody(body);
  if (!shop) {
    return { ok: false, status: 400, error: "missing_shop" };
  }
  if (!Array.isArray(record.operations)) {
    return { ok: false, status: 400, error: "invalid_operations" };
  }
  if (record.operations.length > MAX_IMPORT_OPERATIONS) {
    return { ok: false, status: 400, error: "too_many_operations" };
  }

  const operations: ImportOperation[] = [];
  for (let index = 0; index < record.operations.length; index += 1) {
    const raw = record.operations[index];
    const position = index + 1;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {
        ok: false,
        status: 400,
        error: `operation ${position} is malformed`,
        position,
      };
    }
    const operation = raw as Record<string, unknown>;
    if (operation.action !== "add" && operation.action !== "delete") {
      return {
        ok: false,
        status: 400,
        error: `operation ${position} has an unknown action`,
        position,
      };
    }
    const customerId = resourceId(operation.customerId);
    const productId = resourceId(operation.productId);
    const marketKey =
      typeof operation.marketKey === "string" ? operation.marketKey : "";
    if (!customerId || !productId || !marketKey) {
      return {
        ok: false,
        status: 400,
        error: `operation ${position} is missing a required field`,
        position,
      };
    }

    let variantId: string | null = null;
    if (operation.variantId != null && operation.variantId !== "") {
      variantId = resourceId(operation.variantId);
      if (!variantId) {
        return {
          ok: false,
          status: 400,
          error: `operation ${position} is missing a required field`,
          position,
        };
      }
    }

    let savedAt: string | null = null;
    if (operation.savedAt != null && operation.savedAt !== "") {
      savedAt = parseImportInstant(operation.savedAt);
      if (!savedAt) {
        return {
          ok: false,
          status: 400,
          error: `operation ${position} has an unreadable savedAt`,
          position,
        };
      }
      if (Date.parse(savedAt) > nowMs) {
        return {
          ok: false,
          status: 400,
          error: `operation ${position} has a savedAt in the future`,
          position,
        };
      }
    }

    operations.push({
      action: operation.action,
      customerId,
      marketKey,
      productId,
      variantId,
      savedAt,
    });
  }

  return {
    ok: true,
    submission: {
      shop,
      validateOnly: record.validateOnly === true,
      operations,
    },
  };
}
