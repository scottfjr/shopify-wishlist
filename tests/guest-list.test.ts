import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const SavedItems = require("../extensions/saved-items/assets/saved-items.js") as {
  storageKey: (marketKey: string) => string;
  addGuestItem: (
    marketKey: string,
    item: {
      p: string;
      v: string | null;
      t: string;
      w?: string;
      pr?: { amount: string; currency: string } | null;
    },
    limit: unknown,
    storage: StorageLike,
  ) => {
    list: Array<Record<string, unknown>>;
    removed: Record<string, unknown> | null;
    refused?: boolean;
  };
  removeGuestItem: (
    marketKey: string,
    productId: string,
    storage: StorageLike,
  ) => Array<Record<string, unknown>>;
  readGuestList: (
    marketKey: string,
    storage: StorageLike,
  ) => Array<{ p: string; v: string | null }>;
  changeGuestVariant: (
    marketKey: string,
    productId: string,
    variantId: string | null,
    storage: StorageLike,
    price?: { amount: string; currency: string } | null,
  ) => Array<Record<string, unknown>>;
  shouldContactProxy: (signedIn: boolean) => boolean;
  confirmOrRevert: (previousSaved: boolean, succeeded: boolean) => boolean;
  isSaved: (
    items: Array<{ p: string; v?: string | null }>,
    productId: string,
    variantId?: string | null,
  ) => boolean;
};

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

function memoryStorage(): StorageLike & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  return {
    data,
    getItem(key) {
      return data[key] ?? null;
    },
    setItem(key, value) {
      data[key] = value;
    },
  };
}

describe("AC-12 guest save stays in localStorage", () => {
  it("AC-12 writes the D-008 shape under the market key and does not use the proxy", () => {
    const storage = memoryStorage();
    const result = SavedItems.addGuestItem(
      "acb9f40e6001",
      { p: "111", v: "222", t: "2026-12-21T12:00:00+00:00", w: "pdp" },
      250,
      storage,
    );
    expect(SavedItems.shouldContactProxy(false)).toBe(false);
    expect(storage.data["saved_items_acb9f40e6001"]).toBeTruthy();
    expect(result.list[0]).toMatchObject({
      p: "111",
      v: "222",
      t: "2026-12-21T12:00:00.000Z",
      i: null,
      s: "storefront",
      w: "pdp",
      pr: null,
    });
  });
});

describe("AC-13 guest state is per market", () => {
  it("AC-13 reads the saved product back and leaves another market untouched", () => {
    const storage = memoryStorage();
    SavedItems.addGuestItem(
      "acb9f40e6001",
      { p: "111", v: null, t: "2026-12-21T12:00:00.000Z" },
      250,
      storage,
    );
    expect(
      SavedItems.isSaved(
        SavedItems.readGuestList("acb9f40e6001", storage),
        "111",
        null,
      ),
    ).toBe(true);
    SavedItems.removeGuestItem("acb9f40e6001", "111", storage);
    expect(SavedItems.readGuestList("acb9f40e6001", storage)).toEqual([]);
    expect(storage.data["saved_items_other"]).toBeUndefined();
    SavedItems.addGuestItem(
      "other",
      { p: "111", v: "333", t: "2026-12-21T13:00:00.000Z" },
      250,
      storage,
    );
    expect(SavedItems.readGuestList("acb9f40e6001", storage)).toEqual([]);
    expect(SavedItems.readGuestList("other", storage)[0]).toMatchObject({
      p: "111",
      v: "333",
    });
  });
});

describe("AC-5 guest size change", () => {
  it("keeps the saved date and sets the new variant price", () => {
    const storage = memoryStorage();
    SavedItems.addGuestItem(
      "acb9f40e6001",
      {
        p: "111",
        v: "222",
        t: "2026-12-21T12:00:00.000Z",
        pr: { amount: "12.00", currency: "GBP" },
      },
      250,
      storage,
    );
    const changed = SavedItems.changeGuestVariant(
      "acb9f40e6001",
      "111",
      "333",
      storage,
      { amount: "15.00", currency: "GBP" },
    );
    expect(changed[0]).toMatchObject({
      p: "111",
      v: "333",
      t: "2026-12-21T12:00:00.000Z",
      pr: { amount: "15.00", currency: "GBP" },
    });
  });

  it("stores a null price when the new variant price is unknown", () => {
    const storage = memoryStorage();
    SavedItems.addGuestItem(
      "acb9f40e6001",
      {
        p: "111",
        v: "222",
        t: "2026-12-21T12:00:00.000Z",
        pr: { amount: "12.00", currency: "GBP" },
      },
      250,
      storage,
    );
    const changed = SavedItems.changeGuestVariant(
      "acb9f40e6001",
      "111",
      "333",
      storage,
    );
    expect(changed[0]).toMatchObject({
      p: "111",
      v: "333",
      t: "2026-12-21T12:00:00.000Z",
      pr: null,
    });
  });
});

describe("AC-14 guest list rules", () => {
  it("AC-14 updates the variant in place and removes the oldest item at the limit", () => {
    const storage = memoryStorage();
    SavedItems.addGuestItem(
      "m1",
      { p: "1", v: "m", t: "2026-12-21T10:00:00.000Z" },
      2,
      storage,
    );
    SavedItems.addGuestItem(
      "m1",
      { p: "2", v: null, t: "2026-12-21T11:00:00.000Z" },
      2,
      storage,
    );
    const updated = SavedItems.addGuestItem(
      "m1",
      { p: "1", v: "l", t: "2026-12-21T12:00:00.000Z" },
      2,
      storage,
    );
    expect(updated.list).toHaveLength(2);
    expect(updated.list.find((item) => item.p === "1")?.v).toBe("l");

    const limited = SavedItems.addGuestItem(
      "m1",
      { p: "3", v: null, t: "2026-12-21T13:00:00.000Z" },
      2,
      storage,
    );
    expect(limited.removed).toMatchObject({ p: "2" });
    expect(limited.list.map((item) => item.p).sort()).toEqual(["1", "3"]);
  });
});

describe("AC-3 and AC-5 variant identity", () => {
  it("treats a different selected variant as unsaved until it is written", () => {
    const storage = memoryStorage();
    SavedItems.addGuestItem(
      "m1",
      { p: "11", v: "22", t: "2026-12-21T10:00:00.000Z" },
      250,
      storage,
    );
    const items = SavedItems.readGuestList("m1", storage);
    expect(SavedItems.isSaved(items, "11", "22")).toBe(true);
    expect(SavedItems.isSaved(items, "11", "33")).toBe(false);

    const updated = SavedItems.addGuestItem(
      "m1",
      { p: "11", v: "33", t: "2026-12-21T11:00:00.000Z" },
      250,
      storage,
    );
    expect(updated.list).toHaveLength(1);
    expect(updated.list[0]).toMatchObject({ p: "11", v: "33" });
    expect(
      SavedItems.isSaved(
        updated.list as Array<{ p: string; v?: string | null }>,
        "11",
        "33",
      ),
    ).toBe(true);
    expect(
      SavedItems.isSaved(
        updated.list as Array<{ p: string; v?: string | null }>,
        "11",
        "22",
      ),
    ).toBe(false);
  });
});

describe("damaged guest limit", () => {
  it("refuses a guest save and leaves the stored list unchanged", () => {
    const storage = memoryStorage();
    SavedItems.addGuestItem(
      "m1",
      { p: "1", v: null, t: "2026-12-21T10:00:00.000Z" },
      250,
      storage,
    );
    const before = storage.data["saved_items_m1"];
    const refused = SavedItems.addGuestItem(
      "m1",
      { p: "2", v: null, t: "2026-12-21T11:00:00.000Z" },
      "1",
      storage,
    );
    expect(refused.refused).toBe(true);
    expect(storage.data["saved_items_m1"]).toBe(before);
    expect(SavedItems.readGuestList("m1", storage).map((item) => item.p)).toEqual([
      "1",
    ]);
  });
});

describe("AC-9 control confirmation", () => {
  it("AC-9 keeps the previous saved state when the server does not confirm", () => {
    expect(SavedItems.confirmOrRevert(false, false)).toBe(false);
    expect(SavedItems.confirmOrRevert(true, false)).toBe(true);
    expect(SavedItems.confirmOrRevert(false, true)).toBe(true);
  });
});
