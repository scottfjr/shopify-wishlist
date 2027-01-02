import { logError } from "./log.server";

// Captured 1 Jan 2027 from metaobjectDefinitionCreate on
// sfjr-wishlist-dev: one userError per field, code INVALID, message
// "Namespace and key is already in use for a set of your metafields."
// The metafield-definition variant of this family starts with the same
// words. Classification is by this prefix, not by the generic INVALID
// code.
export const DEFINITION_NAME_IN_USE_PREFIX =
  "Namespace and key is already in use";

export type DefinitionCreateUserError = {
  code?: string | null;
  message: string;
};

export type DefinitionCreateClass =
  | { kind: "ok" }
  | { kind: "taken" }
  | { kind: "blocked"; firstMessage: string }
  | { kind: "failed"; message: string };

export class DefinitionBlockedError extends Error {
  readonly definitionType: string;
  readonly firstMessage: string;

  constructor(definitionType: string, firstMessage: string) {
    super(`definition blocked: ${definitionType}`);
    this.name = "DefinitionBlockedError";
    this.definitionType = definitionType;
    this.firstMessage = firstMessage;
  }
}

export function isDefinitionBlockedError(
  error: unknown,
): error is DefinitionBlockedError {
  return error instanceof DefinitionBlockedError;
}

export function classifyDefinitionCreate(
  errors: DefinitionCreateUserError[],
): DefinitionCreateClass {
  if (!errors.length) return { kind: "ok" };
  if (errors.every((error) => error.code === "TAKEN")) return { kind: "taken" };
  if (
    errors.every((error) =>
      error.message.startsWith(DEFINITION_NAME_IN_USE_PREFIX),
    )
  ) {
    return { kind: "blocked", firstMessage: errors[0]!.message };
  }
  return {
    kind: "failed",
    message: errors.map((error) => error.message).join("; "),
  };
}

export function blockedFaultCode(definitionType: string): string | null {
  switch (definitionType) {
    case "$app:klaviyo_outbox":
      return "definition_blocked_outbox";
    case "$app:import_batch":
      return "definition_blocked_import";
    case "$app:settings_change_log":
      return "definition_blocked_change_log";
    case "$app:erasure_job":
      return "definition_blocked_erasure";
    case "$app:data_request":
      return "definition_blocked_data_request";
    case "$app:expiry_outcome":
      return "definition_blocked_expiry";
    case "$app:erasure_tombstone":
      return "definition_blocked_erasure_tombstone";
    case "$app:settings":
      return "definition_blocked_settings";
    case "$app:saved_items_key":
      return "definition_blocked_market_keys";
    default:
      return null;
  }
}

// Every definition ensure uses this after a create. ok and taken proceed.
// blocked logs the type and the first message once, then throws a typed
// error so callers can degrade without repeating the per-field text.
// Anything else keeps today's throw of the joined messages.
export function settleDefinitionCreate(
  definitionType: string,
  errors: DefinitionCreateUserError[],
  failedError: (message: string) => Error = (message) => new Error(message),
): void {
  const classified = classifyDefinitionCreate(errors);
  if (classified.kind === "ok" || classified.kind === "taken") return;
  if (classified.kind === "blocked") {
    logError("definition_blocked", {
      type: definitionType,
      error: classified.firstMessage,
    });
    throw new DefinitionBlockedError(definitionType, classified.firstMessage);
  }
  throw failedError(classified.message);
}
