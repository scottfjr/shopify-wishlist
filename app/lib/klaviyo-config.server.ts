export const KLAVIYO_REVISION = "2026-10-15";
export const DEFAULT_KLAVIYO_API_BASE_URL = "https://a.klaviyo.com";

export type KlaviyoEventsConfig = {
  apiKey: string;
  baseUrl: string;
};

function envValue(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function klaviyoApiKey(): string {
  return envValue("KLAVIYO_API_KEY");
}

export function klaviyoBaseUrl(): string {
  return envValue("KLAVIYO_API_BASE_URL") || DEFAULT_KLAVIYO_API_BASE_URL;
}

// Events, profile summaries and back-in-stock creates need only the private key.
export function readKlaviyoEventsConfig(): KlaviyoEventsConfig | null {
  const apiKey = klaviyoApiKey();
  if (!apiKey) return null;
  return { apiKey, baseUrl: klaviyoBaseUrl() };
}

export function klaviyoEventsConfigured(): boolean {
  return readKlaviyoEventsConfig() !== null;
}
