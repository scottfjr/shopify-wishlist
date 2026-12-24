export const KLAVIYO_REVISION = "2026-10-15";
export const DEFAULT_KLAVIYO_API_BASE_URL = "https://a.klaviyo.com";

export type KlaviyoConfig = {
  apiKey: string;
  listId: string;
  baseUrl: string;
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

// Both the private key and the consent list are required. A missing list ID
// is treated the same way as a missing key: the integration stays inert.
export function readKlaviyoConfig(): KlaviyoConfig | null {
  const apiKey = klaviyoApiKey();
  const listId = klaviyoListId();
  if (!apiKey || !listId) return null;
  return { apiKey, listId, baseUrl: klaviyoBaseUrl() };
}

export function klaviyoIsConfigured(): boolean {
  return readKlaviyoConfig() !== null;
}
