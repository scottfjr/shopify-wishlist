import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { listMarketKeys } from "../lib/market-keys.server";
import {
  SettingsConflictError,
  SettingsIdentityError,
  SettingsValidationError,
  readStoredSettings,
  saveSettings,
  settingsAreDamaged,
} from "../lib/settings.server";
import {
  DEFAULT_SETTINGS,
  MARKER_DEFAULTS,
  footprintPixels,
  markerValue,
  resolvedKlaviyoListId,
} from "../lib/settings-document";
import {
  defaultMarkerForm,
  validateSettingsForm,
  type SettingsFormInput,
} from "../lib/settings-validate";
import { staffIdentity } from "../lib/staff.server";
import { scheduleKlaviyoDrain } from "../lib/klaviyo-drain.server";
import { klaviyoApiKey } from "../lib/klaviyo-config.server";
import { klaviyoScreenState } from "../lib/klaviyo-status.server";
import { logError } from "../lib/log.server";

function markerFormFrom(raw: Record<string, unknown>) {
  const defaults = defaultMarkerForm();
  const parsed = {
    raw,
    damage: { footprint: false },
  } as { raw: Record<string, unknown>; damage: { footprint: boolean } };
  void parsed;
  return {
    tileContainerSelector: String(
      markerValue(raw, "tileContainerSelector") ?? defaults.tileContainerSelector,
    ),
    productIdSources: JSON.stringify(
      markerValue(raw, "productIdSources") ?? MARKER_DEFAULTS.productIdSources,
      null,
      2,
    ),
    heartPlaceholderSelector: String(
      markerValue(raw, "heartPlaceholderSelector") ??
        defaults.heartPlaceholderSelector,
    ),
    heartFootprintWidth: String(
      raw.heartFootprintWidth ?? MARKER_DEFAULTS.heartFootprintWidth,
    ),
    heartFootprintHeight: String(
      raw.heartFootprintHeight ?? MARKER_DEFAULTS.heartFootprintHeight,
    ),
    priceSelector: String(markerValue(raw, "priceSelector") ?? defaults.priceSelector),
    priceAmountAttribute: String(
      markerValue(raw, "priceAmountAttribute") ?? defaults.priceAmountAttribute,
    ),
    priceCurrencyAttribute: String(
      markerValue(raw, "priceCurrencyAttribute") ?? defaults.priceCurrencyAttribute,
    ),
    priceMaxAttribute: String(
      markerValue(raw, "priceMaxAttribute") ?? defaults.priceMaxAttribute,
    ),
    formProductIdSelector: String(
      markerValue(raw, "formProductIdSelector") ?? defaults.formProductIdSelector,
    ),
    variantInputSelector: String(
      markerValue(raw, "variantInputSelector") ?? defaults.variantInputSelector,
    ),
    quickViewSelector: String(
      markerValue(raw, "quickViewSelector") ?? defaults.quickViewSelector,
    ),
    quickViewProductIdSelector: String(
      markerValue(raw, "quickViewProductIdSelector") ??
        defaults.quickViewProductIdSelector,
    ),
    quickViewProductIdAttribute: String(
      markerValue(raw, "quickViewProductIdAttribute") ??
        defaults.quickViewProductIdAttribute,
    ),
    countMarkerSelector: String(
      markerValue(raw, "countMarkerSelector") ?? defaults.countMarkerSelector,
    ),
    tileNameSelector: String(
      markerValue(raw, "tileNameSelector") ?? defaults.tileNameSelector,
    ),
    surfaceRules: JSON.stringify(
      markerValue(raw, "surfaceRules") ?? MARKER_DEFAULTS.surfaceRules,
      null,
      2,
    ),
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  scheduleKlaviyoDrain(admin);
  const stored = await readStoredSettings(admin);
  const markets = await listMarketKeys(admin);
  const raw = stored.parsed.absent ? {} : stored.parsed.raw;
  return {
    version: stored.compareDigest ?? "",
    damaged: settingsAreDamaged(stored.parsed.damage),
    savedItemsLimit: String(
      stored.parsed.savedItemsLimit ?? DEFAULT_SETTINGS.savedItemsLimit,
    ),
    unavailableItems:
      stored.parsed.unavailableItems ?? DEFAULT_SETTINGS.unavailableItems,
    retentionDays: String(
      stored.parsed.retentionDays ?? DEFAULT_SETTINGS.retentionDays,
    ),
    expiryEnabled: stored.parsed.expiryEnabled === false ? "off" : "on",
    importBatchRetentionDays: String(
      stored.parsed.importBatchRetentionDays ??
        DEFAULT_SETTINGS.importBatchRetentionDays,
    ),
    sendImportEvents: stored.parsed.sendImportEvents === true ? "on" : "off",
    klaviyoEnabled: stored.parsed.klaviyoEnabled === false ? "off" : "on",
    klaviyoOutboxRetentionDays: String(
      stored.parsed.klaviyoOutboxRetentionDays ??
        DEFAULT_SETTINGS.klaviyoOutboxRetentionDays,
    ),
    outboxPendingFaultHours: String(
      stored.parsed.outboxPendingFaultHours ??
        DEFAULT_SETTINGS.outboxPendingFaultHours,
    ),
    backInStockConsentLabels: JSON.stringify(
      stored.parsed.backInStockConsentLabels ?? {},
      null,
      2,
    ),
    klaviyoState: await klaviyoScreenState(admin),
    klaviyoApiKeyPresent: Boolean(klaviyoApiKey()),
    klaviyoListId: resolvedKlaviyoListId(stored.parsed),
    markets: markets
      .filter((market) => market.key)
      .map((market) => {
        const override = stored.parsed.markets[market.key!] ?? {};
        return {
          key: market.key!,
          name: market.marketName,
          enabled: override.enabled !== false,
          unavailableItems: override.unavailableItems ?? "",
          retentionDays:
            override.retentionDays == null ? "" : String(override.retentionDays),
          expiryEnabled:
            override.expiryEnabled === undefined
              ? ""
              : override.expiryEnabled
                ? "on"
                : "off",
          klaviyoEnabled:
            override.klaviyoEnabled === undefined
              ? ""
              : override.klaviyoEnabled
                ? "on"
                : "off",
          backInStockConsentLabels: override.backInStockConsentLabels
            ? JSON.stringify(override.backInStockConsentLabels, null, 2)
            : "",
        };
      }),
    markers: markerFormFrom(raw),
    footprint: footprintPixels(stored.parsed),
  };
};

function readForm(form: FormData): SettingsFormInput {
  const markets: SettingsFormInput["markets"] = {};
  for (const key of form.getAll("marketKey").map(String)) {
    markets[key] = {
      enabled: form.get(`market.${key}.enabled`) === "on",
      unavailableItems: String(
        form.get(`market.${key}.unavailableItems`) ?? "",
      ) as SettingsFormInput["markets"][string]["unavailableItems"],
      retentionDays: String(form.get(`market.${key}.retentionDays`) ?? ""),
      expiryEnabled: String(
        form.get(`market.${key}.expiryEnabled`) ?? "",
      ) as SettingsFormInput["markets"][string]["expiryEnabled"],
      klaviyoEnabled: String(
        form.get(`market.${key}.klaviyoEnabled`) ?? "",
      ) as SettingsFormInput["markets"][string]["klaviyoEnabled"],
      backInStockConsentLabels: String(
        form.get(`market.${key}.backInStockConsentLabels`) ?? "",
      ),
    };
  }
  return {
    savedItemsLimit: String(form.get("savedItemsLimit") ?? ""),
    unavailableItems: String(form.get("unavailableItems") ?? ""),
    retentionDays: String(form.get("retentionDays") ?? ""),
    expiryEnabled: String(form.get("expiryEnabled") ?? ""),
    importBatchRetentionDays: String(form.get("importBatchRetentionDays") ?? ""),
    sendImportEvents: String(form.get("sendImportEvents") ?? ""),
    klaviyoEnabled: String(form.get("klaviyoEnabled") ?? ""),
    klaviyoOutboxRetentionDays: String(form.get("klaviyoOutboxRetentionDays") ?? ""),
    outboxPendingFaultHours: String(form.get("outboxPendingFaultHours") ?? ""),
    klaviyoListId: String(form.get("klaviyoListId") ?? ""),
    backInStockConsentLabels: String(form.get("backInStockConsentLabels") ?? ""),
    markets,
    tileContainerSelector: String(form.get("tileContainerSelector") ?? ""),
    productIdSources: String(form.get("productIdSources") ?? ""),
    heartPlaceholderSelector: String(form.get("heartPlaceholderSelector") ?? ""),
    heartFootprintWidth: String(form.get("heartFootprintWidth") ?? ""),
    heartFootprintHeight: String(form.get("heartFootprintHeight") ?? ""),
    priceSelector: String(form.get("priceSelector") ?? ""),
    priceAmountAttribute: String(form.get("priceAmountAttribute") ?? ""),
    priceCurrencyAttribute: String(form.get("priceCurrencyAttribute") ?? ""),
    priceMaxAttribute: String(form.get("priceMaxAttribute") ?? ""),
    formProductIdSelector: String(form.get("formProductIdSelector") ?? ""),
    variantInputSelector: String(form.get("variantInputSelector") ?? ""),
    quickViewSelector: String(form.get("quickViewSelector") ?? ""),
    quickViewProductIdSelector: String(
      form.get("quickViewProductIdSelector") ?? "",
    ),
    quickViewProductIdAttribute: String(
      form.get("quickViewProductIdAttribute") ?? "",
    ),
    countMarkerSelector: String(form.get("countMarkerSelector") ?? ""),
    tileNameSelector: String(form.get("tileNameSelector") ?? ""),
    surfaceRules: String(form.get("surfaceRules") ?? ""),
  };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, sessionToken } = await authenticate.admin(request);
  const form = await request.formData();
  try {
    const write = validateSettingsForm(readForm(form));
    const result = await saveSettings({
      admin,
      actor: staffIdentity(sessionToken),
      version: String(form.get("version") ?? "") || null,
      write,
    });
    return { ok: true as const, changed: result.changed };
  } catch (error) {
    if (
      error instanceof SettingsValidationError ||
      error instanceof SettingsConflictError ||
      error instanceof SettingsIdentityError
    ) {
      return { ok: false as const, error: error.message };
    }
    logError("admin_settings_save_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false as const,
      error:
        error instanceof Error
          ? `The change did not take effect. ${error.message}`
          : "The change did not take effect.",
    };
  }
};

export default function SettingsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();

  return (
    <s-page heading="Saved items settings">
      {data.damaged && (
        <s-banner tone="critical">
          Settings are damaged. Repair or replace the damaged values on this
          page.
        </s-banner>
      )}
      {actionData?.ok === false && (
        <s-banner tone="critical">{actionData.error}</s-banner>
      )}
      {actionData?.ok && (
        <s-banner tone="success">
          {actionData.changed
            ? "Settings saved."
            : "No settings were changed."}
        </s-banner>
      )}
      <Form method="post" key={data.version}>
        <input type="hidden" name="version" value={data.version} />
        <s-section heading="Saved items limit">
          <label>
            Limit per market
            <input
              name="savedItemsLimit"
              defaultValue={data.savedItemsLimit}
            />
          </label>
          <s-paragraph>
            One value applies to every market separately. The system maximum
            of 500 cannot be raised here.
          </s-paragraph>
        </s-section>

        <s-section heading="Unavailable items">
          <label>
            Global display
            <select name="unavailableItems" defaultValue={data.unavailableItems}>
              <option value="show">Show labelled</option>
              <option value="hide">Hide</option>
            </select>
          </label>
        </s-section>

        <s-section heading="Retention and expiry">
          <label>
            Retention period in days
            <input name="retentionDays" defaultValue={data.retentionDays} />
          </label>
          <label>
            Expiry
            <select name="expiryEnabled" defaultValue={data.expiryEnabled}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
          <label>
            Import batch retention in days
            <input
              name="importBatchRetentionDays"
              defaultValue={data.importBatchRetentionDays}
            />
          </label>
        </s-section>

        <s-section heading="Klaviyo connection">
          <s-paragraph>
            API key: {data.klaviyoApiKeyPresent ? "present" : "missing"}
          </s-paragraph>
          <label>
            Consent list ID
            <input name="klaviyoListId" defaultValue={data.klaviyoListId} />
          </label>
          <s-paragraph>
            Enablement: {data.klaviyoEnabled === "off" ? "off" : "on"}
          </s-paragraph>
          <s-paragraph>Integration: {data.klaviyoState}</s-paragraph>
        </s-section>

        <s-section heading="Klaviyo">
          <label>
            Send import events
            <select name="sendImportEvents" defaultValue={data.sendImportEvents}>
              <option value="off">Off</option>
              <option value="on">On</option>
            </select>
          </label>
          <s-paragraph>
            Leave import events off until the CRM team confirms their flows
            filter out historical events.
          </s-paragraph>
          <label>
            Klaviyo integration
            <select name="klaviyoEnabled" defaultValue={data.klaviyoEnabled}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
          <label>
            Sent outbox retention in days
            <input
              name="klaviyoOutboxRetentionDays"
              defaultValue={data.klaviyoOutboxRetentionDays}
            />
          </label>
          <label>
            Pending outbox fault threshold in hours
            <input
              name="outboxPendingFaultHours"
              defaultValue={data.outboxPendingFaultHours}
            />
          </label>
          <label>
            Back-in-stock consent labels
            <textarea
              name="backInStockConsentLabels"
              defaultValue={data.backInStockConsentLabels}
              rows={6}
            />
          </label>
        </s-section>

        <s-section heading="Markets">
          {data.markets.map((market) => (
            <s-box
              key={market.key}
              padding="base"
              borderWidth="base"
              borderRadius="base"
            >
              <input type="hidden" name="marketKey" value={market.key} />
              <s-paragraph>
                {market.name} ({market.key})
              </s-paragraph>
              <label>
                <input
                  type="checkbox"
                  name={`market.${market.key}.enabled`}
                  defaultChecked={market.enabled}
                />
                Saved items on
              </label>
              <label>
                Unavailable items
                <select
                  name={`market.${market.key}.unavailableItems`}
                  defaultValue={market.unavailableItems}
                >
                  <option value="">Follow global</option>
                  <option value="show">Show labelled</option>
                  <option value="hide">Hide</option>
                </select>
              </label>
              <label>
                Retention override in days
                <input
                  name={`market.${market.key}.retentionDays`}
                  defaultValue={market.retentionDays}
                />
              </label>
              <label>
                Expiry override
                <select
                  name={`market.${market.key}.expiryEnabled`}
                  defaultValue={market.expiryEnabled}
                >
                  <option value="">Follow global</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </label>
              <label>
                Klaviyo override
                <select
                  name={`market.${market.key}.klaviyoEnabled`}
                  defaultValue={market.klaviyoEnabled}
                >
                  <option value="">Follow global</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </label>
              <label>
                Back-in-stock consent labels override
                <textarea
                  name={`market.${market.key}.backInStockConsentLabels`}
                  defaultValue={market.backInStockConsentLabels}
                  rows={4}
                />
              </label>
            </s-box>
          ))}
        </s-section>

        <s-section heading="Tile markers and footprint">
          {Object.entries(data.markers).map(([name, value]) => (
            <label key={name}>
              {name}
              {name === "productIdSources" || name === "surfaceRules" ? (
                <textarea name={name} defaultValue={value} rows={8} />
              ) : (
                <input name={name} defaultValue={value} />
              )}
            </label>
          ))}
        </s-section>

        <s-button type="submit">Save settings</s-button>
      </Form>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
