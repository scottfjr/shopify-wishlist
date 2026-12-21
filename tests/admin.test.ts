import { describe, expect, it } from "vitest";
import { adminJson, type AdminGraphqlClient } from "../app/lib/admin";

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
