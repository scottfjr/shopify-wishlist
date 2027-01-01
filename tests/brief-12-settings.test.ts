import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultMarkerForm } from "../app/lib/settings-validate";
import {
  parseSettingsDocument,
  settingsAreDamaged,
} from "../app/lib/settings-document";

const settingsPageState: { data: unknown } = { data: null };

vi.mock("../app/shopify.server", () => ({
  authenticate: { admin: async () => ({ admin: {} }) },
}));

vi.mock("../app/lib/klaviyo-drain.server", () => ({
  scheduleKlaviyoDrain: () => undefined,
}));

vi.mock("../app/lib/admin-expiry.server", () => ({
  handleAdminExpiryForm: async () => ({ ok: true }),
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useLoaderData: () => settingsPageState.data,
    useActionData: () => undefined,
    Form: ({
      children,
      ...props
    }: {
      children?: ReactNode;
      method?: string;
    }) => createElement("form", props, children),
  };
});

function settingsLoaderData(raw: Record<string, unknown>) {
  const parsed = parseSettingsDocument(JSON.stringify(raw));
  const defaults = defaultMarkerForm();
  return {
    version: "v1",
    damaged: settingsAreDamaged(parsed.damage),
    damage: parsed.damage,
    savedItemsLimit: "250",
    unavailableItems: "show",
    retentionDays: "365",
    expiryEnabled: "on",
    importBatchRetentionDays: "90",
    sendImportEvents: "off",
    klaviyoEnabled: "on",
    klaviyoOutboxRetentionDays: "7",
    outboxPendingFaultHours: "24",
    accountBlockLive: "off",
    accountBlockWording: "{}",
    markets: [],
    markers: {
      ...defaults,
      heartFootprintWidth: String(raw.heartFootprintWidth ?? defaults.heartFootprintWidth),
      heartFootprintHeight: String(
        raw.heartFootprintHeight ?? defaults.heartFootprintHeight,
      ),
    },
    footprint: { width: 0, height: 0 },
  };
}

async function renderSettings(raw: Record<string, unknown>) {
  settingsPageState.data = settingsLoaderData(raw);
  const { default: SettingsPage } = await import("../app/routes/app.settings");
  return renderToStaticMarkup(createElement(SettingsPage));
}

describe("brief 12 settings footprint warning", () => {
  beforeEach(() => {
    settingsPageState.data = null;
  });

  it.each([
    { heartFootprintWidth: 0, heartFootprintHeight: 24 },
    { heartFootprintWidth: 24, heartFootprintHeight: 0 },
  ])(
    "shows one footprint warning at the footprint controls when $heartFootprintWidth / $heartFootprintHeight",
    async (raw) => {
      const parsed = parseSettingsDocument(JSON.stringify(raw));
      expect(parsed.damage.footprint).toBe(true);

      const html = await renderSettings(raw);
      const footprintWarnings = html.match(/Heart footprint is damaged/g) ?? [];
      expect(footprintWarnings).toHaveLength(1);
      expect(html).not.toMatch(/heartFootprintWidth is damaged/);
      expect(html).not.toMatch(/heartFootprintHeight is damaged/);
      expect(html).not.toMatch(/Tile markers is damaged/);

      const warningAt = html.indexOf("Heart footprint is damaged");
      const widthAt = html.indexOf("heartFootprintWidth");
      const heightAt = html.indexOf("heartFootprintHeight");
      expect(warningAt).toBeGreaterThan(-1);
      expect(widthAt).toBeGreaterThan(warningAt);
      expect(heightAt).toBeGreaterThan(widthAt);
    },
  );
});
