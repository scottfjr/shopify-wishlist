import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  parseSettingsDocument,
  resolveMarketSettings,
  settingsAreDamaged,
} from "../app/lib/settings-document";
import {
  defaultMarkerForm,
  validateSettingsForm,
} from "../app/lib/settings-validate";

describe("settings document defaults and damage", () => {
  it("AC-31 uses documented defaults when keys are absent", () => {
    const parsed = parseSettingsDocument(null);
    expect(parsed.savedItemsLimit).toBe(250);
    expect(parsed.unavailableItems).toBe("show");
    expect(parsed.retentionDays).toBe(365);
    expect(parsed.expiryEnabled).toBe(true);
    expect(parsed.importBatchRetentionDays).toBe(90);
    expect(parsed.sendImportEvents).toBe(false);
    expect(parsed.klaviyoEnabled).toBe(true);
    expect(parsed.klaviyoOutboxRetentionDays).toBe(7);
    expect(parsed.outboxPendingFaultHours).toBe(24);
    expect(parsed.accountBlockLive).toBe(false);
    expect(resolveMarketSettings(parsed, "uk").enabled).toBe(true);
    expect(resolveMarketSettings(parsed, "uk").klaviyoEnabled).toBe(true);
    expect(settingsAreDamaged(parsed.damage)).toBe(false);
  });

  it("AC-10 resolves a market override over the global value", () => {
    const parsed = parseSettingsDocument(
      JSON.stringify({
        unavailableItems: "show",
        markets: { eu: { unavailableItems: "hide" } },
      }),
    );
    expect(resolveMarketSettings(parsed, "eu").unavailableItems).toBe("hide");
    expect(resolveMarketSettings(parsed, "us").unavailableItems).toBe("show");
  });

  it("AC-30 treats a present invalid value as damage, not a default", () => {
    const parsed = parseSettingsDocument(
      JSON.stringify({
        savedItemsLimit: "nope",
        unavailableItems: "maybe",
        retentionDays: 0,
        expiryEnabled: "yes",
        markets: { uk: { enabled: "off" } },
        tileContainerSelector: "",
        heartFootprintWidth: -1,
      }),
    );
    expect(parsed.damage.savedItemsLimit).toBe(true);
    expect(parsed.savedItemsLimit).toBeNull();
    expect(parsed.damage.unavailableItems).toBe(true);
    expect(resolveMarketSettings(parsed, "us").unavailableItems).toBe("show");
    expect(parsed.damage.retentionDays).toBe(true);
    expect(resolveMarketSettings(parsed, "us").expirySkip).toBe(true);
    expect(resolveMarketSettings(parsed, "uk").enabled).toBe(false);
    expect(parsed.damage.markers).toBe(true);
    expect(parsed.damage.footprint).toBe(true);
    expect(settingsAreDamaged(parsed.damage)).toBe(true);
  });

  it("ignores a retired list id instead of treating it as damage", () => {
    const parsed = parseSettingsDocument(JSON.stringify({ klaviyoListId: 12 }));
    expect(settingsAreDamaged(parsed.damage)).toBe(false);
  });
});

describe("settings form validation", () => {
  const markers = defaultMarkerForm();

  function form(overrides: Record<string, unknown> = {}) {
    return {
      savedItemsLimit: "250",
      unavailableItems: "show",
      retentionDays: "365",
      expiryEnabled: "on",
      markets: {},
      ...markers,
      ...overrides,
    };
  }

  it("AC-2 refuses 600, 0, negative and non-numeric limits", () => {
    for (const savedItemsLimit of ["600", "0", "-1", "abc"]) {
      expect(() => validateSettingsForm(form({ savedItemsLimit }))).toThrow();
    }
  });

  it("AC-11 refuses 0, negative and non-numeric retention", () => {
    for (const retentionDays of ["0", "-3", "year"]) {
      expect(() => validateSettingsForm(form({ retentionDays }))).toThrow();
    }
  });

  it("AC-24 refuses a marker that is not a valid selector", () => {
    expect(() =>
      validateSettingsForm(form({ tileContainerSelector: ":::bad" })),
    ).toThrow(/selector/);
    for (const tileContainerSelector of [".", "[data-id=]", "123"]) {
      expect(() => validateSettingsForm(form({ tileContainerSelector }))).toThrow(
        /selector/,
      );
    }
  });

  it("resolves a valid market retention override when the global retention is damaged", () => {
    const parsed = parseSettingsDocument(
      JSON.stringify({
        retentionDays: "nope",
        expiryEnabled: true,
        markets: { eu: { retentionDays: 30 } },
      }),
    );
    expect(resolveMarketSettings(parsed, "eu").expirySkip).toBe(false);
    expect(resolveMarketSettings(parsed, "eu").retentionDays).toBe(30);
    expect(resolveMarketSettings(parsed, "us").expirySkip).toBe(true);
  });

  it("accepts the launch defaults", () => {
    expect(validateSettingsForm(form()).savedItemsLimit).toBe(
      DEFAULT_SETTINGS.savedItemsLimit,
    );
  });

  it("refuses account-block wording whose language tag the reader would reject", () => {
    expect(() =>
      validateSettingsForm(
        form({
          sendImportEvents: "off",
          klaviyoEnabled: "on",
          accountBlockWording: JSON.stringify({
            en_US: {
              heading: "Alerts",
              explanation: "Get an email when a saved size returns.",
              on: "On",
              off: "Off",
              pending: "Pending",
              noConsent: "Off because marketing emails are off",
              noConsentHint: "Turn on marketing emails in your account.",
              turnOn: "Turn on",
              turnOff: "Turn off",
              damaged: "This setting could not be read.",
            },
          }),
        }),
      ),
    ).toThrow(/language tags/);
  });
});
