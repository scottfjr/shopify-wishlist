import { afterEach, describe, expect, it, vi } from "vitest";
import { handleSchedulerExpiry } from "../app/lib/scheduler-expiry.server";

vi.mock("../app/lib/expiry.server", () => ({
  adminFromOfflineShop: vi.fn(),
  expiryRunInProgress: vi.fn(() => false),
  runExpiry: vi.fn(),
}));

import {
  adminFromOfflineShop,
  expiryRunInProgress,
  runExpiry,
} from "../app/lib/expiry.server";

const adminMock = vi.mocked(adminFromOfflineShop);
const runningMock = vi.mocked(expiryRunInProgress);
const runMock = vi.mocked(runExpiry);

afterEach(() => {
  adminMock.mockReset();
  runningMock.mockReset();
  runningMock.mockReturnValue(false);
  runMock.mockReset();
});

function request(
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  return new Request("https://app.example/scheduler/expiry", {
    method: options.method ?? "POST",
    headers,
    body: JSON.stringify(options.body ?? { shop: "sfjr-wishlist-dev.myshopify.com" }),
  });
}

describe("AC-18 scheduler route", () => {
  it("refuses a call with no header", async () => {
    const response = await handleSchedulerExpiry(request(), "secret");
    expect(response.status).toBe(401);
    expect(runMock).not.toHaveBeenCalled();
  });

  it("refuses a wrong secret", async () => {
    const response = await handleSchedulerExpiry(
      request({ token: "nope" }),
      "secret",
    );
    expect(response.status).toBe(401);
    expect(runMock).not.toHaveBeenCalled();
  });

  it("refuses every call when the credential is unconfigured", async () => {
    const response = await handleSchedulerExpiry(
      request({ token: "secret" }),
      "",
    );
    expect(response.status).toBe(401);
    expect(runMock).not.toHaveBeenCalled();
  });

  it("refuses a missing shop", async () => {
    const response = await handleSchedulerExpiry(
      request({ token: "secret", body: {} }),
      "secret",
    );
    expect(response.status).toBe(400);
    expect(runMock).not.toHaveBeenCalled();
  });

  it("refuses an unknown shop", async () => {
    adminMock.mockResolvedValue(null);
    const response = await handleSchedulerExpiry(
      request({ token: "secret" }),
      "secret",
    );
    expect(response.status).toBe(404);
    expect(runMock).not.toHaveBeenCalled();
  });

  it("starts a run when the credential and shop are valid", async () => {
    adminMock.mockResolvedValue({ graphql: async () => Response.json({}) });
    runMock.mockResolvedValue({
      customersScanned: 2,
      itemsRemoved: 1,
      listsSkipped: 0,
    });
    const response = await handleSchedulerExpiry(
      request({ token: "secret" }),
      "secret",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      customersScanned: 2,
      itemsRemoved: 1,
      listsSkipped: 0,
    });
  });

  it("AC-19 returns 409 when a run is already in progress", async () => {
    adminMock.mockResolvedValue({ graphql: async () => Response.json({}) });
    runningMock.mockReturnValue(true);
    const response = await handleSchedulerExpiry(
      request({ token: "secret" }),
      "secret",
    );
    expect(response.status).toBe(409);
    expect(runMock).not.toHaveBeenCalled();
  });
});
