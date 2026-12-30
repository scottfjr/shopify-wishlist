export type AdminGraphqlClient = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown>; signal?: AbortSignal },
  ) => Promise<Response>;
};

type AdminJsonPayload = {
  data?: unknown;
  errors?: unknown;
};

// Shopify uses more than one `errors` shape. GraphQL failures are an array
// of objects with `message`. HTTP-level failures, including a bad access
// token, send `errors` as a plain string. Field errors can also arrive as
// an object. Always throw the real Shopify text.
export function shopifyErrorMessage(errors: unknown): string | null {
  if (errors == null) {
    return null;
  }
  if (typeof errors === "string") {
    const text = errors.trim();
    return text.length > 0 ? text : null;
  }
  if (Array.isArray(errors)) {
    const parts = errors
      .map((entry) => shopifyErrorMessage(entry))
      .filter((part): part is string => Boolean(part));
    return parts.length > 0 ? parts.join("; ") : null;
  }
  if (typeof errors === "object") {
    const record = errors as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim();
    }
    const parts = Object.entries(record)
      .map(([key, value]) => {
        const nested = shopifyErrorMessage(value);
        return nested ? `${key}: ${nested}` : null;
      })
      .filter((part): part is string => Boolean(part));
    return parts.length > 0 ? parts.join("; ") : null;
  }
  return String(errors);
}

export async function adminJson<T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await admin.graphql(
    query,
    variables || signal ? { variables, signal } : undefined,
  );
  const payload = (await response.json()) as AdminJsonPayload;
  const message = shopifyErrorMessage(payload.errors);
  if (message) {
    throw new Error(message);
  }
  if (!payload.data) {
    throw new Error("Admin API response had no data");
  }
  return payload.data as T;
}
