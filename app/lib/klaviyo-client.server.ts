import {
  KLAVIYO_REVISION,
  type KlaviyoEventsConfig,
} from "./klaviyo-config.server";

export const KLAVIYO_REQUEST_TIMEOUT_MS = 15_000;
let klaviyoRequestTimeoutMs = KLAVIYO_REQUEST_TIMEOUT_MS;

export function klaviyoRequestTimeout(): number {
  return klaviyoRequestTimeoutMs;
}

export function setKlaviyoRequestTimeoutForTests(ms: number | null): void {
  klaviyoRequestTimeoutMs = ms ?? KLAVIYO_REQUEST_TIMEOUT_MS;
}

export type KlaviyoHttpResult = {
  status: number;
  body: string;
  retryAfterMs: number | null;
};

export type KlaviyoTransport = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
  },
) => Promise<KlaviyoHttpResult>;

let transport: KlaviyoTransport | null = null;

export function setKlaviyoTransportForTests(next: KlaviyoTransport | null): void {
  transport = next;
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return null;
}

async function defaultTransport(
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
): Promise<KlaviyoHttpResult> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(klaviyoRequestTimeoutMs),
  });
  return {
    status: response.status,
    body: await response.text(),
    retryAfterMs: retryAfterMs(response.headers.get("retry-after")),
  };
}

export async function klaviyoRequest(
  config: KlaviyoEventsConfig,
  path: string,
  payload: unknown,
): Promise<KlaviyoHttpResult> {
  const send = transport ?? defaultTransport;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      send(`${config.baseUrl}${path}`, {
        method: "POST",
        headers: {
          Authorization: `Klaviyo-API-Key ${config.apiKey}`,
          Accept: "application/vnd.api+json",
          "Content-Type": "application/vnd.api+json",
          revision: KLAVIYO_REVISION,
        },
        body: JSON.stringify(payload),
      }),
      new Promise<KlaviyoHttpResult>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Klaviyo request timed out"));
        }, klaviyoRequestTimeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createEventBody(input: {
  email: string;
  metric: string;
  properties: Record<string, unknown>;
  time: string;
  uniqueId: string;
  backfill: boolean;
}): unknown {
  return {
    data: {
      type: "event",
      attributes: {
        properties: input.properties,
        time: input.time,
        unique_id: input.uniqueId,
        backfill: input.backfill,
        metric: {
          data: {
            type: "metric",
            attributes: { name: input.metric },
          },
        },
        profile: {
          data: {
            type: "profile",
            attributes: { email: input.email },
          },
        },
      },
    },
  };
}

export function profileImportBody(input: {
  email: string;
  properties: Record<string, unknown>;
}): unknown {
  return {
    data: {
      type: "profile",
      attributes: {
        email: input.email,
        properties: input.properties,
      },
    },
  };
}

export function backInStockBody(input: {
  email: string;
  variantId: string;
}): unknown {
  return {
    data: {
      type: "back-in-stock-subscription",
      attributes: {
        channels: ["EMAIL"],
        profile: {
          data: {
            type: "profile",
            attributes: { email: input.email },
          },
        },
      },
      relationships: {
        variant: {
          data: {
            type: "catalog-variant",
            id: `$shopify:::$default:::${input.variantId}`,
          },
        },
      },
    },
  };
}

export function subscribeProfileBody(input: {
  email: string;
  listId: string;
}): unknown {
  return {
    data: {
      type: "profile-subscription-bulk-create-job",
      attributes: {
        custom_source: "Saved items back in stock",
        profiles: {
          data: [
            {
              type: "profile",
              attributes: {
                email: input.email,
                subscriptions: {
                  email: { marketing: { consent: "SUBSCRIBED" } },
                },
              },
            },
          ],
        },
      },
      relationships: {
        list: {
          data: { type: "list", id: input.listId },
        },
      },
    },
  };
}
