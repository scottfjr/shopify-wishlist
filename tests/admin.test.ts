import { afterEach, describe, expect, it } from "vitest";
import { adminJson, type AdminGraphqlClient } from "../app/lib/admin";
import {
  adminJsonWithCost,
  setThrottleSleepForTests,
} from "../app/lib/admin-cost.server";
import { callAdmin } from "../app/lib/import-process.server";

function adminReturning(body: unknown): AdminGraphqlClient {
  return {
    async graphql() {
      return Response.json(body);
    },
  };
}

describe("adminJson Shopify error shapes", () => {
  it("surfaces a string HTTP error", async () => {
    const admin = adminReturning({
      errors:
        "[API] Invalid API key or access token (unrecognized login or wrong password)",
    });

    await expect(adminJson(admin, "{ shop { id } }")).rejects.toThrow(
      "[API] Invalid API key or access token (unrecognized login or wrong password)",
    );
  });

  it("surfaces GraphQL errors from an array of objects", async () => {
    const admin = adminReturning({
      errors: [
        { message: "Field 'nope' doesn't exist on type 'Shop'" },
        { message: "Parse error" },
      ],
    });

    await expect(adminJson(admin, "{ shop { nope } }")).rejects.toThrow(
      "Field 'nope' doesn't exist on type 'Shop'; Parse error",
    );
  });

  it("surfaces an object error", async () => {
    const admin = adminReturning({
      errors: { message: "Throttled" },
    });

    await expect(adminJson(admin, "{ shop { id } }")).rejects.toThrow(
      "Throttled",
    );
  });

  it("returns data when the payload has no errors", async () => {
    const admin = adminReturning({ data: { shop: { id: "gid://shopify/Shop/1" } } });

    await expect(adminJson(admin, "{ shop { id } }")).resolves.toEqual({
      shop: { id: "gid://shopify/Shop/1" },
    });
  });
});

const COST = {
  throttleStatus: {
    maximumAvailable: 4000,
    currentlyAvailable: 3900,
    restoreRate: 200,
  },
};

describe("Admin API throttle classification", () => {
  afterEach(() => {
    setThrottleSleepForTests(null);
  });

  it("AC-11/14 surfaces ACCESS_DENIED with cost extensions and does not retry", async () => {
    let calls = 0;
    const waits: number[] = [];
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
    });
    const admin: AdminGraphqlClient = {
      async graphql() {
        calls += 1;
        return Response.json({
          errors: [
            {
              message: "Access denied for customer field.",
              extensions: { code: "ACCESS_DENIED" },
            },
          ],
          extensions: { cost: COST },
        });
      },
    };

    await expect(adminJsonWithCost(admin, "{ shop { id } }")).rejects.toThrow(
      "Access denied for customer field.",
    );
    await expect(callAdmin(admin, "{ shop { id } }")).rejects.toThrow(
      "Access denied for customer field.",
    );
    expect(calls).toBe(2);
    expect(waits).toEqual([]);
  });

  it("AC-14 retries and backs off a THROTTLED payload", async () => {
    let calls = 0;
    const waits: number[] = [];
    setThrottleSleepForTests(async (ms) => {
      waits.push(ms);
    });
    const admin: AdminGraphqlClient = {
      async graphql() {
        calls += 1;
        if (calls === 1) {
          return Response.json({
            errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
            extensions: { cost: COST },
          });
        }
        return Response.json({
          data: { shop: { id: "gid://shopify/Shop/1" } },
          extensions: { cost: COST },
        });
      },
    };

    await expect(callAdmin(admin, "{ shop { id } }")).resolves.toEqual({
      shop: { id: "gid://shopify/Shop/1" },
    });
    expect(calls).toBe(2);
    expect(waits.length).toBeGreaterThan(0);
  });
});
