export function adminIssuedToken(iss: unknown): boolean {
  return typeof iss === "string" && iss.endsWith("/admin");
}
