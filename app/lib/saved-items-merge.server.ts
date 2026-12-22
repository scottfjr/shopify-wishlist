import { SYSTEM_MAX } from "./settings.server";
import { isShopifyResourceId } from "./saved-items-ids";
import type { SavedItem, SavedItemPrice } from "./saved-items.server";

import { isAllowedSurface } from "./saved-items-surfaces";

const SOURCES = new Set(["storefront", "import"]);
const PRICE_AMOUNT = /^\d+(\.\d+)?$/;
const CURRENCY = /^[A-Z]{3}$/;

export type NotKeptReason = "invalid" | "limit";

export type NotKeptEntry = {
  p: string | null;
  v: string | null;
  reason: NotKeptReason;
};

export type MergeComputation = {
  items: SavedItem[];
  notKept: NotKeptEntry[];
  added: SavedItem[];
};

function resourceId(value: unknown): string | null {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 1) return null;
    const asString = String(value);
    return isShopifyResourceId(asString) ? asString : null;
  }
  if (isShopifyResourceId(value)) return value;
  return null;
}

function parsePrice(value: unknown): SavedItemPrice | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object") return undefined;
  const record = value as { amount?: unknown; currency?: unknown };
  const amount =
    typeof record.amount === "number" ? String(record.amount) : record.amount;
  const currency = record.currency;
  if (
    typeof amount !== "string" ||
    !PRICE_AMOUNT.test(amount) ||
    typeof currency !== "string" ||
    !CURRENCY.test(currency)
  ) {
    return undefined;
  }
  return { amount, currency };
}

const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

function parseInstant(value: unknown): string | null {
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

function identify(raw: unknown): { p: string | null; v: string | null } {
  if (!raw || typeof raw !== "object") return { p: null, v: null };
  const record = raw as { p?: unknown; v?: unknown };
  const p = resourceId(record.p);
  if (record.v == null || record.v === "") return { p, v: null };
  return { p, v: resourceId(record.v) };
}

export function parseGuestMergeItem(
  raw: unknown,
  extraSurfaces: readonly string[] = [],
): SavedItem | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const p = resourceId(record.p);
  if (!p) return null;

  let v: string | null = null;
  if (record.v != null && record.v !== "") {
    v = resourceId(record.v);
    if (!v) return null;
  }

  const t = parseInstant(record.t);
  if (!t) return null;

  let i: string | null = null;
  if (record.i != null) {
    i = parseInstant(record.i);
    if (!i) return null;
  }

  if (typeof record.s !== "string" || !SOURCES.has(record.s)) return null;
  if (!isAllowedSurface(record.w, extraSurfaces)) return null;

  if (!("pr" in record)) return null;
  const pr = parsePrice(record.pr);
  if (pr === undefined) return null;

  return { p, v, t, i, s: record.s, w: record.w, pr };
}

export function readMergePayload(body: unknown):
  | { ok: true; items: unknown[] }
  | { ok: false } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false };
  }
  const items = (body as { items?: unknown }).items;
  if (!Array.isArray(items) || items.length > SYSTEM_MAX) {
    return { ok: false };
  }
  return { ok: true, items };
}

function savedAtMs(item: SavedItem): number {
  return Date.parse(item.t);
}

function collapseByProduct(items: SavedItem[]): SavedItem[] {
  const byProduct = new Map<string, SavedItem>();
  for (const item of items) {
    const existing = byProduct.get(item.p);
    if (!existing || savedAtMs(item) > savedAtMs(existing)) {
      byProduct.set(item.p, item);
    }
  }
  return [...byProduct.values()];
}

function pickEntry(account: SavedItem | undefined, guest: SavedItem | undefined): SavedItem {
  if (!account) return guest!;
  if (!guest) return account;
  if (savedAtMs(guest) > savedAtMs(account)) return guest;
  return account;
}

function newestFirst(items: SavedItem[]): SavedItem[] {
  return [...items].sort((left, right) => {
    const delta = savedAtMs(right) - savedAtMs(left);
    if (delta !== 0) return delta;
    return left.p.localeCompare(right.p);
  });
}

export function computeMerge(
  accountItems: SavedItem[],
  guestItems: SavedItem[],
  invalid: NotKeptEntry[],
  limit: number,
): MergeComputation {
  const account = collapseByProduct(accountItems);
  const guest = collapseByProduct(guestItems);
  const products = new Set([
    ...account.map((item) => item.p),
    ...guest.map((item) => item.p),
  ]);
  const accountByProduct = new Map(account.map((item) => [item.p, item]));
  const guestByProduct = new Map(guest.map((item) => [item.p, item]));

  const combined: SavedItem[] = [];
  const added: SavedItem[] = [];
  for (const productId of products) {
    const accountEntry = accountByProduct.get(productId);
    const guestEntry = guestByProduct.get(productId);
    const kept = pickEntry(accountEntry, guestEntry);
    combined.push(kept);
    if (!accountEntry || kept !== accountEntry) {
      added.push(kept);
    }
  }

  const ordered = newestFirst(combined);
  const kept = ordered.slice(0, limit);
  const dropped = ordered.slice(limit);
  const keptProducts = new Set(kept.map((item) => item.p));

  return {
    items: kept,
    added: added.filter((item) => keptProducts.has(item.p)),
    notKept: [
      ...invalid,
      ...dropped.map((item) => ({
        p: item.p,
        v: item.v,
        reason: "limit" as const,
      })),
    ],
  };
}

export function partitionGuestItems(
  rawItems: unknown[],
  extraSurfaces: readonly string[] = [],
): {
  valid: SavedItem[];
  invalid: NotKeptEntry[];
} {
  const valid: SavedItem[] = [];
  const invalid: NotKeptEntry[] = [];
  for (const raw of rawItems) {
    const parsed = parseGuestMergeItem(raw, extraSurfaces);
    if (parsed) {
      valid.push(parsed);
    } else {
      invalid.push({ ...identify(raw), reason: "invalid" });
    }
  }
  return { valid, invalid };
}
