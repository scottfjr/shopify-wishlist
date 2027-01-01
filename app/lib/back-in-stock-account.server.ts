import type { AdminGraphqlClient } from "./admin";
import {
  readCustomerConsent,
  type MarketingConsentState,
} from "./back-in-stock-consent.server";
import { reconcileBackInStockSafe } from "./back-in-stock-reconcile.server";
import {
  marketAlertsOn,
  readBackInStockState,
  withMarketAlerts,
  writeBackInStockState,
} from "./back-in-stock-state.server";
import { listMarketKeys } from "./market-keys.server";
import { readStoreDefaultLanguage } from "./store-default-language.server";
import {
  accountBlockWordingFor,
  type AccountBlockWording,
} from "./settings-document";
import { readStoredSettings } from "./settings.server";
import { isMarketKey } from "./saved-items-ids";

export type AccountAlertState =
  | "on"
  | "off"
  | "pending"
  | "no_consent"
  | "damaged";

export type AccountMarketRow = {
  marketKey: string;
  marketName: string;
  state: AccountAlertState;
  alerts: boolean | null;
};

export type AccountBlockPayload =
  | { live: false }
  | {
      live: true;
      wording: AccountBlockWording;
      language: string;
      markets: AccountMarketRow[];
    };

export function displayAccountState(input: {
  consent: MarketingConsentState;
  alerts: boolean | null;
  damaged: boolean;
}): AccountAlertState {
  if (input.damaged || input.alerts == null) return "damaged";
  if (input.consent === "pending") return "pending";
  if (input.consent !== "granted") return "no_consent";
  return input.alerts ? "on" : "off";
}

export async function readAccountBlock(
  admin: AdminGraphqlClient,
  customerId: string,
  shopperLanguage: string | null,
): Promise<AccountBlockPayload> {
  const stored = await readStoredSettings(admin);
  if (stored.parsed.accountBlockLive !== true) {
    return { live: false };
  }
  const defaultLanguage = await readStoreDefaultLanguage(admin);
  const wording = accountBlockWordingFor(
    stored.parsed,
    shopperLanguage,
    defaultLanguage,
  );
  if (!wording || !defaultLanguage) {
    return { live: false };
  }
  const consent = await readCustomerConsent(admin, customerId);
  if (!consent.ok) {
    throw new Error(consent.error);
  }
  const state = await readBackInStockState(admin, customerId);
  const markets = await listMarketKeys(admin);
  const rows: AccountMarketRow[] = [];
  for (const market of markets) {
    if (!market.key) continue;
    const alerts = marketAlertsOn(state, market.key);
    rows.push({
      marketKey: market.key,
      marketName: market.marketName,
      alerts,
      state: displayAccountState({
        consent: consent.consent,
        alerts,
        damaged: state.status === "damaged",
      }),
    });
  }
  return {
    live: true,
    wording: wording.copy,
    language: wording.language,
    markets: rows,
  };
}

export async function setAccountAlerts(input: {
  admin: AdminGraphqlClient;
  customerId: string;
  marketKey: string;
  alerts: boolean;
}): Promise<void> {
  if (!isMarketKey(input.marketKey)) {
    throw new Error("market key is invalid");
  }
  const current = await readBackInStockState(input.admin, input.customerId);
  if (current.status === "damaged") {
    throw new Error("back-in-stock setting is damaged");
  }
  const next = withMarketAlerts(
    current.document,
    input.marketKey,
    input.alerts,
    new Date().toISOString(),
  );
  await writeBackInStockState(
    input.admin,
    input.customerId,
    next,
    current.status === "ok" ? current.compareDigest : null,
  );
  await reconcileBackInStockSafe(
    input.admin,
    input.customerId,
    input.marketKey,
  );
}
