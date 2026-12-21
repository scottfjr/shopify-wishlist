import { afterEach, describe, expect, it } from "vitest";
import { isDevPingEnabled } from "../app/lib/proxy-auth.server";
import { action, loader } from "../app/routes/apps.saved-items.ping";

const originalNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  process.env.NODE_ENV = originalNodeEnv;
});

async function pingStatus(
  nodeEnv: string | undefined,
  method: "GET" | "POST",
): Promise<number> {
  if (nodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = nodeEnv;
  }

  const request = new Request("https://app.example/apps/saved-items/ping", {
    method,
  });
  const handler = method === "GET" ? loader : action;
  const response = await handler({
    request,
    params: {},
    context: {},
  } as never);
  return response.status;
}

describe("dev-only ping route environment guard", () => {
  it("enables the ping route only when NODE_ENV is exactly development", () => {
    expect(isDevPingEnabled("development")).toBe(true);
    expect(isDevPingEnabled("staging")).toBe(false);
    expect(isDevPingEnabled("production")).toBe(false);
    expect(isDevPingEnabled("test")).toBe(false);
    expect(isDevPingEnabled(undefined)).toBe(false);
  });

  it("returns 404 for the loader and action when NODE_ENV is unset", async () => {
    expect(await pingStatus(undefined, "GET")).toBe(404);
    expect(await pingStatus(undefined, "POST")).toBe(404);
  });

  it("returns 404 for the loader and action when NODE_ENV is staging", async () => {
    expect(await pingStatus("staging", "GET")).toBe(404);
    expect(await pingStatus("staging", "POST")).toBe(404);
  });
});
