import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  klaviyoScreenState,
  writeConfigurationFault,
} from "../app/lib/klaviyo-status.server";
import { existingDefinitionResponse } from "./definition-mocks";

afterEach(() => {
  delete process.env.KLAVIYO_API_KEY;
});

function faultAdmin(): AdminGraphqlClient {
  let fault: string | null = null;
  return {
    async graphql(query, request) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      if (query.includes("SetKlaviyoConfigurationFault")) {
        const metafields = (request?.variables?.metafields ?? []) as Array<{
          value: string;
        }>;
        fault = metafields[0]?.value ?? null;
        return Response.json({
          data: { metafieldsSet: { userErrors: [] } },
        });
      }
      if (query.includes("KlaviyoFaultShop")) {
        return Response.json({
          data: { shop: { id: "gid://shopify/Shop/1" } },
        });
      }
      if (query.includes("KlaviyoConfigurationFault")) {
        return Response.json({
          data: { shop: { metafield: fault ? { value: fault } : null } },
        });
      }
      return Response.json({ data: {} });
    },
  };
}

describe("settings Klaviyo state", () => {
  it("shows a configuration fault when the key is present", async () => {
    process.env.KLAVIYO_API_KEY = "pk_test";
    const admin = faultAdmin();
    await writeConfigurationFault(admin, "level 2 access missing");
    await expect(klaviyoScreenState(admin)).resolves.toBe("configuration fault");
  });

  it("shows no key and configured from the private key alone", async () => {
    await expect(klaviyoScreenState(faultAdmin())).resolves.toBe("not configured");
    process.env.KLAVIYO_API_KEY = "pk_test";
    await expect(klaviyoScreenState(faultAdmin())).resolves.toBe("configured");
  });
});
