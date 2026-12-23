import { createHmac, timingSafeEqual } from "node:crypto";

const SHOP_DOMAIN = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;
const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_RATE_LIMIT = 30;

export type ImportCaller = {
  name: string;
};

type CredentialMap = Record<string, string[]>;

const submissions = new Map<string, number[]>();

function digest(value: string): Buffer {
  return createHmac("sha256", "saved-items-import").update(value).digest();
}

function credentialMatches(provided: string, expected: string): boolean {
  return timingSafeEqual(digest(provided), digest(expected));
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1]! : null;
}

export function isShopDomain(shop: string): boolean {
  return SHOP_DOMAIN.test(shop);
}

function secretsFrom(value: unknown): string[] | null {
  if (typeof value === "string" && value) return [value];
  if (!Array.isArray(value) || value.length === 0) return null;
  const secrets: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !entry) return null;
    secrets.push(entry);
  }
  return secrets;
}

export function parseImportCredentials(
  raw: string | undefined = process.env.SAVED_ITEMS_IMPORT_CREDENTIALS,
): CredentialMap | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const map: CredentialMap = {};
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!name.trim()) return null;
      const secrets = secretsFrom(value);
      if (!secrets) return null;
      map[name] = secrets;
    }
    return Object.keys(map).length ? map : null;
  } catch {
    return null;
  }
}

// Compare every configured secret so a match does not return early on the
// first caller. The scheduler secret is never consulted here.
export function authenticateImportCaller(
  request: Request,
  rawCredentials: string | undefined = process.env.SAVED_ITEMS_IMPORT_CREDENTIALS,
): ImportCaller | null {
  const credentials = parseImportCredentials(rawCredentials);
  if (!credentials) return null;
  const token = bearerToken(request);
  if (!token) return null;

  let matched: string | null = null;
  for (const [name, secrets] of Object.entries(credentials)) {
    for (const secret of secrets) {
      if (credentialMatches(token, secret) && matched == null) {
        matched = name;
      }
    }
  }
  return matched ? { name: matched } : null;
}

export function importRateLimitPerHour(
  raw: string | undefined = process.env.SAVED_ITEMS_IMPORT_RATE_LIMIT_PER_HOUR,
): number {
  if (raw == null || raw.trim() === "") return DEFAULT_RATE_LIMIT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) return DEFAULT_RATE_LIMIT;
  return value;
}

export function takeImportSubmissionSlot(
  caller: string,
  nowMs: number = Date.now(),
  limit: number = importRateLimitPerHour(),
): boolean {
  const windowStart = nowMs - HOUR_MS;
  const recent = (submissions.get(caller) ?? []).filter((at) => at > windowStart);
  if (recent.length >= limit) {
    submissions.set(caller, recent);
    return false;
  }
  recent.push(nowMs);
  submissions.set(caller, recent);
  return true;
}

export function resetImportRateLimitForTests(): void {
  submissions.clear();
}
