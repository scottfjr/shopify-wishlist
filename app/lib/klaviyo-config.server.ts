export const KLAVIYO_REVISION = "2026-10-15";
export const DEFAULT_KLAVIYO_API_BASE_URL = "https://a.klaviyo.com";

export type KlaviyoEventsConfig = {
  apiKey: string;
  baseUrl: string;
};

export type KlaviyoConfig = KlaviyoEventsConfig & {
  listId: string;
};

function envValue(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function klaviyoApiKey(): string {
  return envValue("KLAVIYO_API_KEY");
}

export function klaviyoListId(): string {
  return envValue("KLAVIYO_LIST_ID");
}

export function klaviyoBaseUrl(): string {
  return envValue("KLAVIYO_API_BASE_URL") || DEFAULT_KLAVIYO_API_BASE_URL;
}

// Events and profile summaries need only the private key. A missing list ID
// gates back-in-stock, not the rest of the integration.
export function readKlaviyoEventsConfig(): KlaviyoEventsConfig | null {
  const apiKey = klaviyoApiKey();
  if (!apiKey) return null;
  return { apiKey, baseUrl: klaviyoBaseUrl() };
}

export function readKlaviyoConfig(): KlaviyoConfig | null {
  const events = readKlaviyoEventsConfig();
  const listId = klaviyoListId();
  if (!events || !listId) return null;
  return { ...events, listId };
}

export function klaviyoEventsConfigured(): boolean {
  return readKlaviyoEventsConfig() !== null;
}

export function klaviyoIsConfigured(): boolean {
  return readKlaviyoConfig() !== null;
}
