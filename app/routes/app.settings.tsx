import { Fragment } from "react";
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
import { handleAdminExpiryForm } from "../lib/admin-expiry.server";
import { PAGE_HEADINGS } from "../lib/admin-presentation";
import {
  AnnotatedSection,
  SettingWarning,
} from "../components/admin/AnnotatedSection";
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
    damage: stored.parsed.damage,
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
          damage: stored.parsed.damage.markets[market.key!] ?? {
            enabled: false,
            unavailableItems: false,
            retentionDays: false,
            expiryEnabled: false,
            klaviyoEnabled: false,
            backInStockConsentLabels: false,
          },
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

export const action = async (args: ActionFunctionArgs) => {
  const form = await args.request.formData();
  const intent = String(form.get("intent") ?? "");
  if (intent === "dry-run" || intent === "run") {
    return handleAdminExpiryForm(args, form);
  }
  const { admin, sessionToken } = await authenticate.admin(args.request);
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
  const preview =
    actionData && actionData.ok && "preview" in actionData
      ? actionData.preview
      : null;
  const report =
    actionData && actionData.ok && "report" in actionData
      ? actionData.report
      : null;
  const settingsResult =
    actionData && "changed" in actionData ? actionData : null;

  return (
    <s-page heading={PAGE_HEADINGS.settings}>
      {data.damaged && (
        <s-banner tone="critical">
          Settings are damaged. Repair or replace the damaged values on this
          page.
        </s-banner>
      )}
      {actionData?.ok === false && (
        <s-banner tone="critical">{actionData.error}</s-banner>
      )}
      {settingsResult?.ok && (
        <s-banner tone="success">
          {settingsResult.changed
            ? "Settings saved."
            : "No settings were changed."}
        </s-banner>
      )}
      <Form method="post" key={data.version} data-save-bar data-discard-confirmation>
        <input type="hidden" name="version" value={data.version} />

        <AnnotatedSection
          title="Saved items limit"
          description="One value applies to every market separately. The system maximum of 500 cannot be raised here."
        >
          <SettingWarning damaged={data.damage.savedItemsLimit} setting="Saved items limit" />
          <label>
            Limit per market
            <input
              name="savedItemsLimit"
              defaultValue={data.savedItemsLimit}
            />
          </label>
        </AnnotatedSection>

        <AnnotatedSection title="Unavailable items">
          <SettingWarning damaged={data.damage.unavailableItems} setting="Unavailable items" />
          <label>
            Global display
            <select name="unavailableItems" defaultValue={data.unavailableItems}>
              <option value="show">Show labelled</option>
              <option value="hide">Hide</option>
            </select>
          </label>
        </AnnotatedSection>

        <AnnotatedSection title="Retention and expiry">
          <SettingWarning damaged={data.damage.retentionDays} setting="Retention period" />
          <label>
            Retention period in days
            <input name="retentionDays" defaultValue={data.retentionDays} />
          </label>
          <SettingWarning damaged={data.damage.expiryEnabled} setting="Expiry" />
          <label>
            Expiry
            <select name="expiryEnabled" defaultValue={data.expiryEnabled}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
          <SettingWarning damaged={data.damage.importBatchRetentionDays} setting="Import batch retention" />
          <label>
            Import batch retention in days
            <input
              name="importBatchRetentionDays"
              defaultValue={data.importBatchRetentionDays}
            />
          </label>
        </AnnotatedSection>

        <AnnotatedSection title="Klaviyo">
          <SettingWarning damaged={data.damage.klaviyoListId} setting="Consent list ID" />
          <label>
            Consent list ID
            <input name="klaviyoListId" defaultValue={data.klaviyoListId} />
          </label>
          <SettingWarning damaged={data.damage.sendImportEvents} setting="Send import events" />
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
          <SettingWarning damaged={data.damage.klaviyoEnabled} setting="Klaviyo integration" />
          <label>
            Klaviyo integration
            <select name="klaviyoEnabled" defaultValue={data.klaviyoEnabled}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
          <SettingWarning damaged={data.damage.klaviyoOutboxRetentionDays} setting="Sent outbox retention" />
          <label>
            Sent outbox retention in days
            <input
              name="klaviyoOutboxRetentionDays"
              defaultValue={data.klaviyoOutboxRetentionDays}
            />
          </label>
          <SettingWarning damaged={data.damage.outboxPendingFaultHours} setting="Pending outbox fault threshold" />
          <label>
            Pending outbox fault threshold in hours
            <input
              name="outboxPendingFaultHours"
              defaultValue={data.outboxPendingFaultHours}
            />
          </label>
          <SettingWarning damaged={data.damage.backInStockConsentLabels} setting="Back-in-stock consent labels" />
          <label>
            Back-in-stock consent labels
            <textarea
              name="backInStockConsentLabels"
              defaultValue={data.backInStockConsentLabels}
              rows={6}
            />
          </label>
        </AnnotatedSection>

        <AnnotatedSection title="Markets">
          {data.damage.document && (
            <s-banner tone="warning">
              The markets section of the settings document is damaged.
            </s-banner>
          )}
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
              <SettingWarning damaged={market.damage.enabled} setting={`${market.name} saved items`} />
              <label>
                <input
                  type="checkbox"
                  name={`market.${market.key}.enabled`}
                  defaultChecked={market.enabled}
                />
                Saved items on
              </label>
              <SettingWarning damaged={market.damage.unavailableItems} setting={`${market.name} unavailable items`} />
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
              <SettingWarning damaged={market.damage.retentionDays} setting={`${market.name} retention override`} />
              <label>
                Retention override in days
                <input
                  name={`market.${market.key}.retentionDays`}
                  defaultValue={market.retentionDays}
                />
              </label>
              <SettingWarning damaged={market.damage.expiryEnabled} setting={`${market.name} expiry override`} />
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
              <SettingWarning damaged={market.damage.klaviyoEnabled} setting={`${market.name} Klaviyo override`} />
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
              <SettingWarning damaged={market.damage.backInStockConsentLabels} setting={`${market.name} back-in-stock consent labels`} />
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
        </AnnotatedSection>

        <AnnotatedSection
          title="Tile markers and footprint"
          description="Appearance and labels of the control are set in the theme editor."
        >
          <SettingWarning damaged={data.damage.markers} setting="Tile markers" />
          {Object.entries(data.markers).map(([name, value]) => (
            <Fragment key={name}>
              {name === "heartFootprintWidth" ? (
                <SettingWarning
                  damaged={data.damage.footprint}
                  setting="Heart footprint"
                />
              ) : null}
              <label>
                {name}
                {name === "productIdSources" || name === "surfaceRules" ? (
                  <textarea name={name} defaultValue={value} rows={8} />
                ) : (
                  <input name={name} defaultValue={value} />
                )}
              </label>
            </Fragment>
          ))}
        </AnnotatedSection>

        <s-button type="submit">Save settings</s-button>
      </Form>

      <s-section heading="Expiry">
        <s-paragraph>
          An expiry run removes signed-in items that have outlived the retention
          setting for their market. Imported items are measured from their import
          date. The report holds counts only.
        </s-paragraph>
        {report && (
          <s-banner tone="success">
            Scanned {report.customersScanned} customers, removed{" "}
            {report.itemsRemoved} items, skipped {report.listsSkipped} lists.
          </s-banner>
        )}
        {!preview && (
          <Form method="post">
            <input type="hidden" name="intent" value="dry-run" />
            <s-button type="submit">Run expiry now</s-button>
          </Form>
        )}
        {preview && (
          <>
            <s-paragraph>
              This run would affect {preview.customersAffected} customers and{" "}
              {preview.itemsAffected} items.
            </s-paragraph>
            <Form method="post">
              <input type="hidden" name="intent" value="run" />
              <input type="hidden" name="previewId" value={preview.previewId ?? ""} />
              <s-button type="submit">Confirm run</s-button>
            </Form>
            <Form method="get">
              <s-button type="submit">Abandon</s-button>
            </Form>
          </>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
