import {
  backInStockBody,
  klaviyoRequest,
} from "./klaviyo-client.server";
import { readKlaviyoEventsConfig } from "./klaviyo-config.server";
import { logError } from "./log.server";

function subscriptionAccepted(status: number): boolean {
  // Klaviyo accepts a duplicate back-in-stock request with 202 and keeps the
  // first subscription. There is no separate duplicate error code.
  return status === 202 || status === 200;
}

export async function createBackInStockSubscription(input: {
  email: string;
  variantId: string;
}): Promise<boolean> {
  const config = readKlaviyoEventsConfig();
  if (!config) return false;
  try {
    const result = await klaviyoRequest(
      config,
      "/api/back-in-stock-subscriptions",
      backInStockBody({ email: input.email, variantId: input.variantId }),
    );
    if (!subscriptionAccepted(result.status)) {
      logError("klaviyo_back_in_stock_failed", { error: result.body });
      return false;
    }
    return true;
  } catch (error) {
    logError("klaviyo_back_in_stock_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
