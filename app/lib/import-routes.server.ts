import { adminFromOfflineShop } from "./expiry.server";
import {
  authenticateImportCaller,
  isShopDomain,
  takeImportSubmissionSlot,
} from "./import-auth.server";
import {
  callAdmin,
  processImportBatch,
  recordImportBatch,
  recoverImportBatch,
  resolveVersionlessImportBatches,
  resultsForGet,
  startImportBatch,
  sweepExpiredImportBatches,
  waitForImportIdle,
} from "./import-process.server";
import { readImportBatch } from "./import-records.server";
import {
  readShopFromBody,
  validateImportSubmission,
} from "./import-validate.server";
import { scheduleKlaviyoDrain } from "./klaviyo-drain.server";
import type { AdminGraphqlClient } from "./admin";

export type ImportRouteDeps = {
  credentials?: string;
  rateLimit?: number;
  adminFromShop?: (shop: string) => Promise<AdminGraphqlClient | null>;
  processInline?: boolean;
};

function unauthorized(): Response {
  return Response.json({ error: "unauthorized" }, { status: 401 });
}

async function adminForShop(
  shop: string,
  deps: ImportRouteDeps,
): Promise<AdminGraphqlClient | null> {
  const load = deps.adminFromShop ?? adminFromOfflineShop;
  return load(shop);
}

export async function handleImportSubmit(
  request: Request,
  deps: ImportRouteDeps = {},
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "method_not_allowed" }, { status: 405 });
  }

  const caller = authenticateImportCaller(request, deps.credentials);
  if (!caller) return unauthorized();

  if (
    !takeImportSubmissionSlot(
      caller.name,
      Date.now(),
      deps.rateLimit,
    )
  ) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "missing_shop" }, { status: 400 });
  }

  const shop = readShopFromBody(body);
  if (!shop) {
    return Response.json({ error: "missing_shop" }, { status: 400 });
  }
  if (!isShopDomain(shop)) {
    return Response.json({ error: "unknown_shop" }, { status: 404 });
  }

  const validated = validateImportSubmission(body);
  if (!validated.ok) {
    return Response.json(
      { error: validated.error, position: validated.position },
      { status: 400 },
    );
  }

  const admin = await adminForShop(validated.submission.shop, deps);
  if (!admin) {
    return Response.json({ error: "unknown_shop" }, { status: 404 });
  }

  await sweepExpiredImportBatches(admin);
  scheduleKlaviyoDrain(admin);
  const adopted = await resolveVersionlessImportBatches(admin);
  for (const handle of adopted) {
    startImportBatch(admin, handle);
  }
  const record = await recordImportBatch(admin, {
    caller: caller.name,
    shop: validated.submission.shop,
    validateOnly: validated.submission.validateOnly,
    operations: validated.submission.operations,
  });

  if (deps.processInline) {
    await processImportBatch(admin, record.handle);
  } else {
    startImportBatch(admin, record.handle);
  }

  return Response.json({ id: record.id });
}

export async function handleImportRead(
  request: Request,
  batchId: string,
  deps: ImportRouteDeps = {},
): Promise<Response> {
  if (request.method !== "GET") {
    return Response.json({ error: "method_not_allowed" }, { status: 405 });
  }

  const caller = authenticateImportCaller(request, deps.credentials);
  if (!caller) return unauthorized();

  const shop = request.headers.get("x-saved-items-shop")?.trim() ?? "";
  if (!shop) {
    return Response.json({ error: "missing_shop" }, { status: 400 });
  }
  if (!isShopDomain(shop)) {
    return Response.json({ error: "unknown_shop" }, { status: 404 });
  }

  const admin = await adminForShop(shop, deps);
  if (!admin) {
    return Response.json({ error: "unknown_shop" }, { status: 404 });
  }

  const existing = await readImportBatch(admin, batchId, callAdmin);
  if (
    !existing ||
    existing.caller !== caller.name ||
    existing.deleting ||
    !existing.hasVersion
  ) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  await recoverImportBatch(admin, batchId);
  if (deps.processInline) {
    await waitForImportIdle();
  }

  const record = await readImportBatch(admin, batchId, callAdmin);
  if (
    !record ||
    record.caller !== caller.name ||
    record.deleting ||
    !record.hasVersion
  ) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  return Response.json({
    id: record.id,
    status: record.status,
    validateOnly: record.validateOnly,
    caller: record.caller,
    shop: record.shop,
    createdAt: record.createdAt,
    results: resultsForGet(record),
  });
}
