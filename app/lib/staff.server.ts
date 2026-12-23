export function staffIdentity(sessionToken: { sub?: unknown } | null | undefined): string | null {
  if (!sessionToken || typeof sessionToken.sub !== "string") return null;
  const actor = sessionToken.sub.trim();
  return actor ? actor : null;
}
