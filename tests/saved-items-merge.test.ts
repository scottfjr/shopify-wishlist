import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  computeMerge,
  parseGuestMergeItem,
  partitionGuestItems,
  readMergePayload,
} from "../app/lib/saved-items-merge.server";
import {
  mergeGuestList,
  type SavedItem,
} from "../app/lib/saved-items.server";

const CUSTOMER = "gid://shopify/Customer/11";
const MARKET_A = "aaaaaaaaaaaa";
const MARKET_B = "bbbbbbbbbbbb";

type FieldState = { value: string | null; digest: string | null };

function digestOf(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function item(
  product: string,
  variant: string | null,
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

function mockCustomerAdmin(options?: {
  limit?: number;
  fields?: Record<string, FieldState>;
  alwaysStale?: boolean;
  refuseGuard?: boolean;
  emptyWriteResult?: boolean;
}): {
  admin: AdminGraphqlClient;
  fields: Record<string, FieldState>;
  writes: Array<Record<string, unknown>>;
} {
  const fields = options?.fields ?? {};
  const writes: Array<Record<string, unknown>> = [];
  const definitions = new Set<string>();
  const limit = options?.limit ?? 250;

  const admin: AdminGraphqlClient = {
    async graphql(query, graphqlOptions) {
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
        const definition = graphqlOptions?.variables?.definition as { key: string };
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
        if (options?.refuseGuard) {
          throw new Error("saved-items field would exceed the 122880 byte guard");
        }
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
            return Response.json({
              data: {
                metafieldsSet: {
                  metafields: [],
                  userErrors: [
                    {
                      field: ["metafields"],
                      message: "stale",
                      code: "STALE_OBJECT",
                    },
                  ],
                },
              },
            });
          }
          if (!options?.emptyWriteResult) {
            fields[field.key] = { value: field.value, digest: digestOf(field.value) };
            writes.push(field);
          }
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

  return { admin, fields, writes };
}

function seedList(
  fields: Record<string, FieldState>,
  marketKey: string,
  items: SavedItem[],
) {
  const value = JSON.stringify(items);
  fields[`list_${marketKey}`] = { value, digest: digestOf(value) };
}

describe("merge payload validation", () => {
  it("AC-9 refuses a payload that is not a list or exceeds 500 entries", () => {
    expect(readMergePayload(null).ok).toBe(false);
    expect(readMergePayload([]).ok).toBe(false);
    expect(readMergePayload({ items: "nope" }).ok).toBe(false);
    expect(
      readMergePayload({ items: Array.from({ length: 501 }, () => ({})) }).ok,
    ).toBe(false);
    expect(readMergePayload({ items: [] }).ok).toBe(true);
  });

  it("AC-10 excludes an invalid entry and keeps a valid one", () => {
    const partitioned = partitionGuestItems([
      item("111", "222", "2026-12-21T12:00:00.000Z"),
      { p: "not-an-id", v: "222", t: "2026-12-21T12:00:00.000Z", s: "storefront", w: "pdp" },
    ]);
    expect(partitioned.valid).toHaveLength(1);
    expect(partitioned.invalid).toEqual([
      { p: null, v: "222", reason: "invalid" },
    ]);
    expect(parseGuestMergeItem({ p: "111", v: "222" })).toBeNull();
  });

  it("rejects unsafe numeric IDs and malformed timestamps or prices", () => {
    const valid = item("111", "222", "2026-12-21T12:00:00.000Z");
    expect(parseGuestMergeItem({ ...valid, p: 1e21 })).toBeNull();
    expect(
      parseGuestMergeItem({ ...valid, v: Number("9007199254740993") }),
    ).toBeNull();
    expect(parseGuestMergeItem({ ...valid, p: 111 })).toMatchObject({ p: "111" });
    expect(parseGuestMergeItem({ ...valid, t: "2026-02-30T12:00:00Z" })).toBeNull();
    expect(parseGuestMergeItem({ ...valid, t: "1" })).toBeNull();
    expect(
      parseGuestMergeItem({ ...valid, t: "2026-12-21T12:00:00+00:00" }),
    ).toMatchObject({ t: "2026-12-21T12:00:00.000Z" });
    expect(parseGuestMergeItem({ ...valid, pr: "" })).toBeNull();
    expect(parseGuestMergeItem({ ...valid, pr: null })).toMatchObject({ pr: null });
    expect(parseGuestMergeItem({ ...valid, i: "" })).toBeNull();
    expect(parseGuestMergeItem({ ...valid, i: null })).toMatchObject({ i: null });

    const partitioned = partitionGuestItems([
      valid,
      { ...valid, p: 1e21 },
      { ...valid, p: "333", t: "2026-02-30T12:00:00Z" },
      { ...valid, p: "444", pr: "" },
      { ...valid, p: "555", i: "" },
    ]);
    expect(partitioned.valid).toHaveLength(1);
    expect(partitioned.invalid).toHaveLength(4);
    expect(partitioned.invalid).toContainEqual({
      p: "555",
      v: "222",
      reason: "invalid",
    });
  });
});

describe("merge semantics", () => {
  it("AC-2 keeps the most recently saved variant of the same product", () => {
    const result = computeMerge(
      [item("111", "M", "2026-12-21T10:00:00.000Z")],
      [item("111", "L", "2026-12-21T12:00:00.000Z")],
      [],
      50,
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ p: "111", v: "L" });
  });

  it("keeps a newer account entry whole, including variant and metadata", () => {
    const account = item("111", "M", "2026-12-21T13:00:00.000Z", {
      w: "saved-page",
      pr: { amount: "20.00", currency: "GBP" },
    });
    const guest = item("111", "L", "2026-12-21T12:00:00.000Z", {
      w: "pdp",
      pr: { amount: "10.00", currency: "GBP" },
    });
    const result = computeMerge([account], [guest], [], 50);
    expect(result.items).toEqual([account]);
  });

  it("keeps the account entry on an exact timestamp tie", () => {
    const result = computeMerge(
      [item("111", "M", "2026-12-21T12:00:00.000Z")],
      [item("111", "L", "2026-12-21T12:00:00.000Z")],
      [],
      50,
    );
    expect(result.items[0]).toMatchObject({ p: "111", v: "M" });
  });

  it("AC-3 keeps one entry when both lists hold the same product and variant", () => {
    const result = computeMerge(
      [item("111", "222", "2026-12-21T10:00:00.000Z")],
      [item("111", "222", "2026-12-21T12:00:00.000Z")],
      [],
      50,
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      p: "111",
      v: "222",
      t: "2026-12-21T12:00:00.000Z",
    });
  });

  it("AC-4 keeps the 50 most recently saved items and reports the 5 dropped", () => {
    const account = Array.from({ length: 45 }, (_, index) =>
      item(
        `A${index}`,
        "1",
        new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      ),
    );
    const guest = Array.from({ length: 10 }, (_, index) =>
      item(
        `G${index}`,
        "1",
        new Date(Date.UTC(2026, 0, 2, 0, 0, index)).toISOString(),
      ),
    );
    const result = computeMerge(account, guest, [], 50);
    expect(result.items).toHaveLength(50);
    expect(result.notKept).toHaveLength(5);
    expect(result.notKept.every((entry) => entry.reason === "limit")).toBe(true);
    expect(result.items.some((entry) => entry.p === "A0")).toBe(false);
    expect(result.items.some((entry) => entry.p === "G9")).toBe(true);
  });

  it("AC-4 drops the exact oldest IDs when guest and account times interleave", () => {
    const account = Array.from({ length: 45 }, (_, index) =>
      item(
        `A${index}`,
        "1",
        new Date(Date.UTC(2026, 0, 1, 0, 0, index * 2)).toISOString(),
      ),
    );
    const guest = Array.from({ length: 10 }, (_, index) =>
      item(
        `G${index}`,
        "1",
        new Date(Date.UTC(2026, 0, 1, 0, 0, index * 2 + 1)).toISOString(),
      ),
    );
    const result = computeMerge(account, guest, [], 50);
    expect(result.notKept.map((entry) => entry.p).sort()).toEqual([
      "A0",
      "A1",
      "A2",
      "G0",
      "G1",
    ]);
    expect(result.items.map((entry) => entry.p)).not.toContain("A0");
    expect(result.items.map((entry) => entry.p)).toContain("G9");
  });
});

describe("merge storage write", () => {
  it("AC-1 writes the merged list in one compare-and-swap", async () => {
    const { admin, fields, writes } = mockCustomerAdmin();
    seedList(fields, MARKET_A, [item("111", "222", "2026-12-21T10:00:00.000Z")]);
    const result = await mergeGuestList(
      admin,
      CUSTOMER,
      MARKET_A,
      [item("333", "444", "2026-12-21T12:00:00.000Z")],
      [],
    );
    expect(result.list.map((entry) => entry.p).sort()).toEqual(["111", "333"]);
    expect(writes).toHaveLength(1);
  });

  it("AC-5 does not write another market's list", async () => {
    const { admin, fields } = mockCustomerAdmin();
    seedList(fields, MARKET_A, []);
    seedList(fields, MARKET_B, [item("999", "888", "2026-12-21T10:00:00.000Z")]);
    await mergeGuestList(
      admin,
      CUSTOMER,
      MARKET_A,
      [item("111", "222", "2026-12-21T12:00:00.000Z")],
      [],
    );
    expect(JSON.parse(fields[`list_${MARKET_B}`]!.value!)).toEqual([
      item("999", "888", "2026-12-21T10:00:00.000Z"),
    ]);
  });

  it("AC-6 leaves the stored list unchanged when compare-and-swap is exhausted", async () => {
    const { admin, fields } = mockCustomerAdmin({ alwaysStale: true });
    const original = [item("111", "222", "2026-12-21T10:00:00.000Z")];
    seedList(fields, MARKET_A, original);
    await expect(
      mergeGuestList(
        admin,
        CUSTOMER,
        MARKET_A,
        [item("333", "444", "2026-12-21T12:00:00.000Z")],
        [],
      ),
    ).rejects.toThrow(/compare-and-set/);
    expect(JSON.parse(fields[`list_${MARKET_A}`]!.value!)).toEqual(original);
  });

  it("AC-7 merging the same guest list twice leaves the first result", async () => {
    const { admin, fields, writes } = mockCustomerAdmin({ limit: 50 });
    const account = Array.from({ length: 45 }, (_, index) =>
      item(
        `${1000 + index}`,
        "1",
        new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      ),
    );
    const guest = Array.from({ length: 10 }, (_, index) =>
      item(
        `${2000 + index}`,
        "1",
        new Date(Date.UTC(2026, 0, 2, 0, 0, index)).toISOString(),
      ),
    );
    seedList(fields, MARKET_A, account);
    const first = await mergeGuestList(admin, CUSTOMER, MARKET_A, guest, []);
    const writesAfterFirst = writes.length;
    const second = await mergeGuestList(admin, CUSTOMER, MARKET_A, guest, []);
    expect(second.list).toEqual(first.list);
    expect(second.list).toHaveLength(50);
    expect(writesAfterFirst).toBe(1);
    expect(writes).toHaveLength(1);
  });

  it("refuses a merge whose mutation result did not persist the list", async () => {
    const { admin, fields } = mockCustomerAdmin({ emptyWriteResult: true });
    const original = [item("111", "222", "2026-12-21T10:00:00.000Z")];
    seedList(fields, MARKET_A, original);
    await expect(
      mergeGuestList(
        admin,
        CUSTOMER,
        MARKET_A,
        [item("333", "444", "2026-12-21T12:00:00.000Z")],
        [],
      ),
    ).rejects.toThrow(/not confirmed/);
    expect(JSON.parse(fields[`list_${MARKET_A}`]!.value!)).toEqual(original);
  });
});
