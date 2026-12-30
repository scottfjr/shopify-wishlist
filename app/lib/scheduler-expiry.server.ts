import { createHmac, timingSafeEqual } from "node:crypto";
import {
  adminFromOfflineShop,
  expiryRunInProgress,
  runExpiry,
} from "./expiry.server";
import { scheduleKlaviyoDrain } from "./klaviyo-drain.server";

const SHOP_DOMAIN = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;

function digest(value: string): Buffer {
  return createHmac("sha256", "saved-items-scheduler").update(value).digest();
}

function credentialMatches(provided: string, expected: string): boolean {
  return timingSafeEqual(digest(provided), digest(expected));
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1]! : null;
}

export async function handleSchedulerExpiry(
  request: Request,
  secret: string | undefined = process.env.SAVED_ITEMS_SCHEDULER_SECRET,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "method_not_allowed" }, { status: 405 });
  }
  if (!secret) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const token = bearerToken(request);
  if (!token || !credentialMatches(token, secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "missing_shop" }, { status: 400 });
  }
  const shop =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { shop?: unknown }).shop
      : undefined;
  if (typeof shop !== "string" || !shop.trim()) {
    return Response.json({ error: "missing_shop" }, { status: 400 });
  }
  if (!SHOP_DOMAIN.test(shop)) {
    return Response.json({ error: "unknown_shop" }, { status: 404 });
  }

  const admin = await adminFromOfflineShop(shop);
  if (!admin) {
    return Response.json({ error: "unknown_shop" }, { status: 404 });
  }
  if (expiryRunInProgress(shop)) {
    return Response.json({ error: "run_in_progress" }, { status: 409 });
  }

  try {
    const result = await runExpiry({
      shop,
      admin,
      actor: "scheduler",
    });
    if ("alreadyRunning" in result) {
      return Response.json({ error: "run_in_progress" }, { status: 409 });
    }
    if ("incomplete" in result) {
      return Response.json({ error: "incomplete" }, { status: 503 });
    }
    scheduleKlaviyoDrain(admin);
    return Response.json(result);
  } catch {
    return Response.json({ error: "incomplete" }, { status: 503 });
  }
}
