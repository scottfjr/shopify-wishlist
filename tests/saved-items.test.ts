import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  FIELD_SIZE_GUARD_BYTES,
  addItem,
  changeVariant,
  fieldByteSize,
  getList,
  removeItem,
  removeMatchingItems,
  type SavedItem,
} from "../app/lib/saved-items.server";
import * as log from "../app/lib/log.server";

const CUSTOMER = "gid://shopify/Customer/11";
const MARKET_A = "aaaaaaaaaaaa";
const MARKET_B = "bbbbbbbbbbbb";

type FieldState = {
  value: string | null;
  digest: string | null;
};

function digestOf(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function item(
  product: string,
  variant: string,
  savedAt: string,
  extras: Partial<SavedItem> = {},
): SavedItem {
  return {
    p: product,
    v: variant,
    t: savedAt,
    i: extras.i ?? null,
    s: extras.s ?? "storefront",
    w: extras.w ?? "pdp",
    pr: extras.pr ?? null,
  };
}

function mockCustomerAdmin(  options?: {
  limit?: number;
  fields?: Record<string, FieldState>;
  yieldToConcurrent?: boolean;
  alwaysStale?: boolean;
}): {
  admin: AdminGraphqlClient;
  fields: Record<string, FieldState>;
  writes: Array<Record<string, unknown>>;
  staleWrites: { count: number };
  definitions: Set<string>;
  otherMarketSnapshot: () => string | null;
} {
  const fields = options?.fields ?? {};
  const writes: Array<Record<string, unknown>> = [];
  const staleWrites = { count: 0 };
  const definitions = new Set<string>();
  const limit = options?.limit ?? 250;

  const admin: AdminGraphqlClient = {
    async graphql(query, graphqlOptions) {
      if (options?.yieldToConcurrent) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      } else {
        await Promise.resolve();
      }

      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({
                  savedItemsLimit: limit,
                  systemMax: 500,
                }),
              },
            },
          },
        });
      }

      if (query.includes("CreateCustomerSavedItemsDefinition")) {
        const definition = graphqlOptions?.variables?.definition as {
          key: string;
        };
        definitions.add(definition.key);
        return Response.json({
          data: {
            metafieldDefinitionCreate: {
              createdDefinition: { id: `def-${definition.key}` },
              userErrors: [],
            },
          },
        });
      }

      if (query.includes("CustomerSavedItemsDefinition")) {
        const key = graphqlOptions?.variables?.key as string;
        return Response.json({
          data: {
            metafieldDefinitions: {
              nodes: definitions.has(key) ? [{ id: `def-${key}` }] : [],
            },
          },
        });
      }

      if (query.includes("SetCustomerSavedItemsList")) {
        const metafields = (graphqlOptions?.variables?.metafields ?? []) as Array<{
          key: string;
          value: string;
          compareDigest?: string | null;
        }>;
        for (const field of metafields) {
          const current = fields[field.key] ?? { value: null, digest: null };
          const expected = field.compareDigest ?? null;
          const actual = current.value === null ? null : current.digest;
          if (options?.alwaysStale || expected !== actual) {
            staleWrites.count += 1;
            return Response.json({
              data: {
                metafieldsSet: {
                  metafields: [],
                  userErrors: [
                    {
                      field: ["metafields"],
                      message: "The metafield has been modified since it was loaded.",
                      code: "STALE_OBJECT",
                    },
                  ],
                },
              },
            });
          }
          const nextDigest = digestOf(field.value);
          fields[field.key] = { value: field.value, digest: nextDigest };
          writes.push(field);
        }
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
        });
      }

      if (query.includes("CustomerSavedItemsList")) {
        const key = graphqlOptions?.variables?.key as string;
        const field = fields[key] ?? { value: null, digest: null };
        return Response.json({
          data: {
            customer: {
              id: CUSTOMER,
              metafield: field.value
                ? { value: field.value, compareDigest: field.digest }
                : null,
            },
          },
        });
      }

      throw new Error(`Unexpected query: ${query}`);
    },
  };

  return {
    admin,
    fields,
    writes,
    staleWrites,
    definitions,
    otherMarketSnapshot: () => fields[`list_${MARKET_B}`]?.value ?? null,
  };
}

function seedList(fields: Record<string, FieldState>, marketKey: string, items: SavedItem[]) {
  const value = JSON.stringify(items);
  fields[`list_${marketKey}`] = { value, digest: digestOf(value) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("saved items storage", () => {
  it("AC-1 re-saving the same product and variant keeps one entry and refreshes the date", async () => {
    const { admin, fields } = mockCustomerAdmin();
    seedList(fields, MARKET_A, [item("P", "M", "2026-01-01T00:00:00.000Z")]);

    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("P", "M", "2026-02-01T00:00:00.000Z"),
    );

    expect(result.list).toHaveLength(1);
    expect(result.list[0]?.p).toBe("P");
    expect(result.list[0]?.v).toBe("M");
    expect(result.list[0]?.t).toBe("2026-02-01T00:00:00.000Z");
  });

  it("AC-2 saving a different variant updates the existing product entry", async () => {
    const { admin, fields } = mockCustomerAdmin();
    seedList(fields, MARKET_A, [item("P", "M", "2026-01-01T00:00:00.000Z")]);

    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("P", "L", "2026-02-01T00:00:00.000Z"),
    );

    expect(result.list).toHaveLength(1);
    expect(result.list[0]?.p).toBe("P");
    expect(result.list[0]?.v).toBe("L");
  });

  it("AC-3 adding at the configured limit removes the oldest item and reports it", async () => {
    const { admin, fields } = mockCustomerAdmin({ limit: 250 });
    const existing = Array.from({ length: 250 }, (_, index) =>
      item(
        `P${index}`,
        "M",
        new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      ),
    );
    seedList(fields, MARKET_A, existing);

    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("NEW", "M", "2026-03-01T00:00:00.000Z"),
    );

    expect(result.list).toHaveLength(250);
    expect(result.list.some((entry) => entry.p === "NEW")).toBe(true);
    expect(result.list.some((entry) => entry.p === "P0")).toBe(false);
    expect(result.removed?.p).toBe("P0");
    expect(result.removed?.pr).toBeNull();
  });

  it("FR-KLV-02 eviction returns the removed item's stored price", async () => {
    const { admin, fields } = mockCustomerAdmin({ limit: 1 });
    seedList(fields, MARKET_A, [
      item("A", "M", "2026-12-21T12:00:00.000Z", {
        pr: { amount: "20.00", currency: "GBP" },
      }),
    ]);
    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("B", "L", "2026-12-22T12:00:00.000Z", {
        pr: { amount: "40.00", currency: "GBP" },
      }),
    );
    expect(result.removed).toMatchObject({
      p: "A",
      v: "M",
      pr: { amount: "20.00", currency: "GBP" },
    });
  });

  it("AC-4 a lowered limit does not shrink the list until the next new save", async () => {
    const { admin, fields } = mockCustomerAdmin({ limit: 250 });
    const existing = Array.from({ length: 260 }, (_, index) =>
      item(`P${index}`, "M", `2026-01-01T00:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`),
    );
    seedList(fields, MARKET_A, existing);

    const listed = await getList(admin, CUSTOMER, MARKET_A);
    expect(listed).toHaveLength(260);

    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("NEW", "M", "2026-04-01T00:00:00.000Z"),
    );
    expect(result.list).toHaveLength(260);
    expect(result.removed?.p).toBe("P0");
    expect(result.list.some((entry) => entry.p === "NEW")).toBe(true);
  });

  it("AC-5 a hidden unavailable item can be the one removed at the limit", async () => {
    const { admin, fields } = mockCustomerAdmin({ limit: 3 });
    seedList(fields, MARKET_A, [
      item("OLD-HIDDEN", "M", "2026-01-01T00:00:00.000Z", { w: "pdp" }),
      item("MID", "M", "2026-01-02T00:00:00.000Z"),
      item("NEWISH", "M", "2026-01-03T00:00:00.000Z"),
    ]);

    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("NEXT", "M", "2026-01-04T00:00:00.000Z"),
    );

    expect(result.removed?.p).toBe("OLD-HIDDEN");
    expect(result.list).toHaveLength(3);
  });

  it("AC-6 concurrent adds keep both products after a real compare-and-set conflict", async () => {
    const { admin, fields, writes, staleWrites } = mockCustomerAdmin({
      yieldToConcurrent: true,
    });
    seedList(fields, MARKET_A, [item("START", "M", "2026-01-01T00:00:00.000Z")]);

    const [first, second] = await Promise.all([
      addItem(admin, CUSTOMER, MARKET_A, item("A", "M", "2026-01-02T00:00:00.000Z")),
      addItem(admin, CUSTOMER, MARKET_A, item("B", "M", "2026-01-03T00:00:00.000Z")),
    ]);

    const stored = JSON.parse(fields[`list_${MARKET_A}`]!.value!) as SavedItem[];
    const products = stored.map((entry) => entry.p).sort();
    expect(products).toEqual(["A", "B", "START"]);
    expect(first.list.some((entry) => entry.p === "A") || second.list.some((entry) => entry.p === "A")).toBe(true);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(staleWrites.count).toBeGreaterThanOrEqual(1);
  });

  it("AC-6 fails after 3 compare-and-set attempts and logs the exhaustion", async () => {
    const errorSpy = vi.spyOn(log, "logError");
    const { admin, staleWrites } = mockCustomerAdmin({ alwaysStale: true });

    await expect(
      addItem(
        admin,
        CUSTOMER,
        MARKET_A,
        item("A", "M", "2026-01-02T00:00:00.000Z"),
      ),
    ).rejects.toThrow(/after 3 compare-and-set attempts/);

    expect(staleWrites.count).toBe(3);
    expect(errorSpy).toHaveBeenCalledWith(
      "saved_items_compare_and_set_exhausted",
      expect.objectContaining({ attempts: 3 }),
    );
  });

  it("AC-3 evicts the oldest instant when saved dates use different offsets", async () => {
    const { admin, fields } = mockCustomerAdmin({ limit: 2 });
    seedList(fields, MARKET_A, [
      item("NEWER", "M", "2026-01-01T23:00:00Z"),
      item("OLDER", "M", "2026-01-02T00:30:00+02:00"),
    ]);

    const listed = await getList(admin, CUSTOMER, MARKET_A);
    expect(listed.map((entry) => entry.p)).toEqual(["NEWER", "OLDER"]);

    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("NEXT", "M", "2026-01-03T00:00:00.000Z"),
    );

    expect(result.removed?.p).toBe("OLDER");
    expect(result.list.map((entry) => entry.p)).toEqual(["NEXT", "NEWER"]);
    const stored = JSON.parse(fields[`list_${MARKET_A}`]!.value!) as SavedItem[];
    expect(stored.find((entry) => entry.p === "OLDER")).toBeUndefined();
    expect(stored.find((entry) => entry.p === "NEWER")?.t).toBe(
      "2026-01-01T23:00:00.000Z",
    );
    expect(stored.find((entry) => entry.p === "NEXT")?.t).toBe(
      "2026-01-03T00:00:00.000Z",
    );
  });

  it("AC-3 normalises t to UTC on write and keeps out-of-order offset dates", async () => {
    const { admin, fields } = mockCustomerAdmin();

    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("P", "M", "2026-01-02T00:30:00+02:00"),
    );

    expect(result.list[0]?.t).toBe("2026-01-01T22:30:00.000Z");
    const stored = JSON.parse(fields[`list_${MARKET_A}`]!.value!) as SavedItem[];
    expect(stored[0]?.t).toBe("2026-01-01T22:30:00.000Z");
  });

  it("AC-7 writing one market leaves the other market field byte-for-byte unchanged", async () => {
    const { admin, fields, otherMarketSnapshot } = mockCustomerAdmin();
    seedList(fields, MARKET_A, [item("A", "M", "2026-01-01T00:00:00.000Z")]);
    seedList(fields, MARKET_B, [item("B", "M", "2026-01-01T00:00:00.000Z")]);
    const before = otherMarketSnapshot();

    await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("C", "M", "2026-01-02T00:00:00.000Z"),
    );

    expect(otherMarketSnapshot()).toBe(before);
  });

  it("AC-8 refuses a write that would exceed the 120KB guard and leaves the list unchanged", async () => {
    const errorSpy = vi.spyOn(log, "logError");
    const { admin, fields } = mockCustomerAdmin({ limit: 500 });
    const bulky = "x".repeat(2000);
    const existing: SavedItem[] = [];
    const nextItem = () =>
      item(`P${existing.length}`, "M", "2026-01-01T00:00:00.000Z", {
        pr: { amount: bulky, currency: "GBP" },
      });
    while (
      fieldByteSize(JSON.stringify([...existing, nextItem()])) <=
      FIELD_SIZE_GUARD_BYTES
    ) {
      existing.push(nextItem());
    }
    seedList(fields, MARKET_A, existing);
    const before = fields[`list_${MARKET_A}`]!.value!;
    const incoming = item("NEW", "M", "2026-02-01T00:00:00.000Z", {
      pr: { amount: bulky, currency: "GBP" },
    });

    expect(fieldByteSize(before)).toBeLessThanOrEqual(FIELD_SIZE_GUARD_BYTES);
    expect(
      fieldByteSize(JSON.stringify([...existing, incoming])),
    ).toBeGreaterThan(FIELD_SIZE_GUARD_BYTES);

    await expect(
      addItem(admin, CUSTOMER, MARKET_A, incoming),
    ).rejects.toThrow(/byte guard/);

    expect(fields[`list_${MARKET_A}`]!.value).toBe(before);
    expect(errorSpy).toHaveBeenCalledWith(
      "saved_items_field_size_refused",
      expect.objectContaining({ guardBytes: FIELD_SIZE_GUARD_BYTES }),
    );
  });

  it("AC-5 size change keeps saved date and writes once", async () => {
    const { admin, fields, writes } = mockCustomerAdmin();
    seedList(fields, MARKET_A, [
      item("P", "M", "2026-01-01T00:00:00.000Z", {
        pr: { amount: "20.00", currency: "GBP" },
      }),
      item("Q", "S", "2026-01-02T00:00:00.000Z"),
    ]);

    const list = await changeVariant(admin, CUSTOMER, MARKET_A, "P", "L", {
      amount: "24.00",
      currency: "GBP",
    });
    expect(list.find((entry) => entry.p === "P")).toMatchObject({
      p: "P",
      v: "L",
      t: "2026-01-01T00:00:00.000Z",
      pr: { amount: "24.00", currency: "GBP" },
    });
    expect(list.map((entry) => entry.p)).toEqual(["Q", "P"]);
    expect(writes).toHaveLength(1);
  });

  it("AC-5 size change stores a null price when the new price is unknown", async () => {
    const { admin, fields } = mockCustomerAdmin();
    seedList(fields, MARKET_A, [
      item("P", "M", "2026-01-01T00:00:00.000Z", {
        pr: { amount: "20.00", currency: "GBP" },
      }),
    ]);

    const list = await changeVariant(admin, CUSTOMER, MARKET_A, "P", "L");
    expect(list.find((entry) => entry.p === "P")).toMatchObject({
      p: "P",
      v: "L",
      t: "2026-01-01T00:00:00.000Z",
      pr: null,
    });
  });

  it("AC-11 removes only entries whose saved date and size still match", async () => {
    const { admin, fields } = mockCustomerAdmin();
    seedList(fields, MARKET_A, [
      item("11", "111", "2026-01-01T00:00:00.000Z"),
      item("22", "221", "2026-01-02T00:00:00.000Z"),
      item("33", "331", "2026-01-03T00:00:00.000Z"),
    ]);

    const result = await removeMatchingItems(admin, CUSTOMER, MARKET_A, [
      { p: "11", v: "111", t: "2026-01-01T00:00:00.000Z" },
      { p: "22", v: "999", t: "2026-01-02T00:00:00.000Z" },
      { p: "33", v: "331", t: "2026-01-09T00:00:00.000Z" },
    ]);
    expect(result.removed.map((entry) => entry.p)).toEqual(["11"]);
    expect(result.list.map((entry) => entry.p).sort()).toEqual(["22", "33"]);
  });

  it("AC-9 removing a product that is not in the list succeeds and changes nothing", async () => {
    const { admin, fields, writes } = mockCustomerAdmin();
    seedList(fields, MARKET_A, [item("P", "M", "2026-01-01T00:00:00.000Z")]);
    const before = fields[`list_${MARKET_A}`]!.value;

    const result = await removeItem(admin, CUSTOMER, MARKET_A, "MISSING");
    expect(result.list).toHaveLength(1);
    expect(result.removed).toBeNull();
    expect(fields[`list_${MARKET_A}`]!.value).toBe(before);
    expect(writes).toHaveLength(0);
  });

  it("AC-10 a customer with no field reads as empty, then the first save creates the definition and field", async () => {
    const { admin, fields, definitions } = mockCustomerAdmin();

    await expect(getList(admin, CUSTOMER, MARKET_A)).resolves.toEqual([]);

    const result = await addItem(
      admin,
      CUSTOMER,
      MARKET_A,
      item("P", "M", "2026-01-01T00:00:00.000Z"),
    );

    expect(result.list).toHaveLength(1);
    expect(definitions.has(`list_${MARKET_A}`)).toBe(true);
    expect(fields[`list_${MARKET_A}`]?.value).toBeTruthy();
  });
});
