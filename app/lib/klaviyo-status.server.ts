import { adminJson, type AdminGraphqlClient } from "./admin";
import { klaviyoEventsConfigured } from "./klaviyo-config.server";
import { resolvedKlaviyoListId } from "./settings-document";
import { readStoredSettings } from "./settings.server";

const READ_FAULT = `#graphql
  query KlaviyoConfigurationFault {
    shop {
      metafield(namespace: "$app", key: "klaviyo_configuration_fault") {
        value
      }
    }
  }
`;

const SHOP_ID = `#graphql
  query KlaviyoFaultShop {
    shop { id }
  }
`;

const SET_FAULT = `#graphql
  mutation SetKlaviyoConfigurationFault($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { message }
    }
  }
`;

const DELETE_FAULT = `#graphql
  mutation ClearKlaviyoConfigurationFault($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
      userErrors { message }
    }
  }
`;

const READ_BACKOFF = `#graphql
  query KlaviyoQueueBackoff {
    shop {
      metafield(namespace: "$app", key: "klaviyo_queue_backoff_until") {
        value
        compareDigest
      }
    }
  }
`;

const SET_BACKOFF = `#graphql
  mutation SetKlaviyoQueueBackoff($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { message code }
    }
  }
`;

export async function readConfigurationFault(
  admin: AdminGraphqlClient,
): Promise<string | null> {
  const data = await adminJson<{
    shop: { metafield: { value: string } | null };
  }>(admin, READ_FAULT);
  return data.shop.metafield?.value ?? null;
}

export async function writeConfigurationFault(
  admin: AdminGraphqlClient,
  reason: string,
): Promise<void> {
  const shop = await adminJson<{ shop: { id: string } }>(admin, SHOP_ID);
  await adminJson(admin, SET_FAULT, {
    metafields: [
      {
        ownerId: shop.shop.id,
        namespace: "$app",
        key: "klaviyo_configuration_fault",
        type: "single_line_text_field",
        value: reason,
      },
    ],
  });
}

async function readBackoffRecord(
  admin: AdminGraphqlClient,
): Promise<{ untilMs: number; digest: string | null }> {
  const data = await adminJson<{
    shop: {
      metafield: { value: string; compareDigest: string } | null;
    } | null;
  }>(admin, READ_BACKOFF);
  const parsed = Date.parse(data.shop?.metafield?.value ?? "");
  return {
    untilMs: Number.isNaN(parsed) ? 0 : parsed,
    digest: data.shop?.metafield?.compareDigest ?? null,
  };
}

let processBackoffUntil = 0;

export function rememberQueueBackoff(untilMs: number): void {
  if (untilMs > processBackoffUntil) processBackoffUntil = untilMs;
}

export function processQueueBackoffUntil(): number {
  return processBackoffUntil;
}

export function resetProcessQueueBackoffForTests(): void {
  processBackoffUntil = 0;
}

export async function readQueueBackoffUntil(
  admin: AdminGraphqlClient,
): Promise<number> {
  return Math.max((await readBackoffRecord(admin)).untilMs, processBackoffUntil);
}

export async function writeQueueBackoffUntil(
  admin: AdminGraphqlClient,
  untilMs: number,
): Promise<void> {
  rememberQueueBackoff(untilMs);
  const shop = await adminJson<{ shop: { id: string } }>(admin, SHOP_ID);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await readBackoffRecord(admin);
    if (untilMs <= current.untilMs) return;
    const result = await adminJson<{
      metafieldsSet: { userErrors: Array<{ code?: string | null; message: string }> };
    }>(admin, SET_BACKOFF, {
      metafields: [
        {
          ownerId: shop.shop.id,
          namespace: "$app",
          key: "klaviyo_queue_backoff_until",
          type: "date_time",
          value: new Date(untilMs).toISOString(),
          compareDigest: current.digest,
        },
      ],
    });
    if (!result.metafieldsSet.userErrors.length) return;
    if (
      result.metafieldsSet.userErrors.some((error) => error.code === "STALE_OBJECT")
    ) {
      continue;
    }
    throw new Error(
      result.metafieldsSet.userErrors.map((error) => error.message).join("; "),
    );
  }
  throw new Error("queue backoff write failed");
}

export async function klaviyoScreenState(
  admin: AdminGraphqlClient,
): Promise<
  | "not configured"
  | "back-in-stock not configured"
  | "configuration fault"
  | "configuration fault; back-in-stock not configured"
  | "configured"
> {
  if (!klaviyoEventsConfigured()) return "not configured";
  const stored = await readStoredSettings(admin);
  const listId = resolvedKlaviyoListId(stored.parsed);
  const fault = await readConfigurationFault(admin);
  if (fault && !listId) {
    return "configuration fault; back-in-stock not configured";
  }
  if (fault) return "configuration fault";
  if (!listId) return "back-in-stock not configured";
  return "configured";
}

export async function clearConfigurationFault(
  admin: AdminGraphqlClient,
): Promise<void> {
  const shop = await adminJson<{ shop: { id: string } }>(admin, SHOP_ID);
  await adminJson(admin, DELETE_FAULT, {
    metafields: [
      {
        ownerId: shop.shop.id,
        namespace: "$app",
        key: "klaviyo_configuration_fault",
      },
    ],
  });
}
