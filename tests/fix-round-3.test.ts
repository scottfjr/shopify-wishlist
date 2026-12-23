import { chromium } from "@playwright/test";
import { afterEach, describe, expect, it } from "vitest";
import type { AdminGraphqlClient } from "../app/lib/admin";
import {
  resetExpiryLocksForTests,
  resetExpiryPreviewsForTests,
  runExpiry,
} from "../app/lib/expiry.server";
import type { SavedItem } from "../app/lib/saved-items.server";
import { MARKER_DEFAULTS } from "../app/lib/settings-document";
import {
  defaultMarkerForm,
  validateSettingsForm,
} from "../app/lib/settings-validate";
import { isValidSelector } from "../app/lib/selector.server";
import { existingDefinitionResponse } from "./definition-mocks";

const NOW = Date.parse("2026-12-23T00:00:00.000Z");

afterEach(() => {
  resetExpiryLocksForTests();
  resetExpiryPreviewsForTests();
});

function item(product: string, savedAt: string): SavedItem {
  return {
    p: product,
    v: null,
    t: savedAt,
    i: null,
    s: "storefront",
    w: "pdp",
    pr: null,
  };
}

function detailsOf(entry: Record<string, unknown>) {
  const fields = (entry.fields ?? []) as Array<{ key: string; value: string }>;
  const details = fields.find((field) => field.key === "details")?.value;
  return details ? (JSON.parse(details) as Record<string, unknown>) : {};
}

const SELECTOR_CORPUS = [
  "div*",
  "li:nth-child(nope)",
  ":has(>)",
  ".",
  "[data-id=]",
  "123",
  ":::bad",
  "li:nth-child",
  "li:nth-child(2 n)",
  "a:bogus",
  ":has(:has(.card))",
  "li:nth-child(2n + 1)",
  ":has(> .card)",
  MARKER_DEFAULTS.tileContainerSelector,
  MARKER_DEFAULTS.heartPlaceholderSelector,
  MARKER_DEFAULTS.priceSelector,
  MARKER_DEFAULTS.formProductIdSelector,
  MARKER_DEFAULTS.variantInputSelector,
  MARKER_DEFAULTS.quickViewSelector,
  MARKER_DEFAULTS.quickViewProductIdSelector,
  MARKER_DEFAULTS.countMarkerSelector,
  MARKER_DEFAULTS.tileNameSelector,
  ...MARKER_DEFAULTS.productIdSources.map((source) => source.selector),
  ...MARKER_DEFAULTS.surfaceRules.map((rule) => rule.selector),
];

function settingsForm(tileContainerSelector: string) {
  return {
    savedItemsLimit: "250",
    unavailableItems: "show",
    retentionDays: "365",
    expiryEnabled: "on",
    markets: {},
    ...defaultMarkerForm(),
    tileContainerSelector,
  };
}

describe("round 3 selector parity", () => {
  it("matches Chromium querySelector in both directions", async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.setContent("<div class='card'></div>");
    try {
      for (const selector of SELECTOR_CORPUS) {
        const browserOk = await page.evaluate((value) => {
          try {
            document.querySelector(value);
            return true;
          } catch {
            return false;
          }
        }, selector);
        expect(isValidSelector(selector), selector).toBe(browserOk);
        if (browserOk) {
          expect(
            validateSettingsForm(settingsForm(selector)).markers
              .tileContainerSelector,
            selector,
          ).toBe(selector);
        } else {
          expect(
            () => validateSettingsForm(settingsForm(selector)),
            selector,
          ).toThrow(/selector/);
        }
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
});

describe("round 3 expiry conflicts and reads", () => {
  it.each([
    { name: "indexed", elementIndex: 0 },
    { name: "null-index", elementIndex: null },
  ])(
    "ends the $name mixed sequence with both lists removed and none skipped",
    async ({ elementIndex }) => {
      const attempts = new Map<string, number>();
      let batchFailed = false;
      const admin = expiryAdmin({
        lists: [
          {
            customer: "gid://shopify/Customer/1",
            key: "list_uk",
            items: [item("1", "2020-01-01T00:00:00.000Z")],
          },
          {
            customer: "gid://shopify/Customer/2",
            key: "list_uk",
            items: [item("2", "2020-01-01T00:00:00.000Z")],
          },
        ],
        attempts,
        onWrite: (fields) => {
          if (fields.length > 1 && !batchFailed) {
            batchFailed = true;
            return [
              {
                code: "STALE_OBJECT",
                message: "stale",
                elementIndex,
                field: ["metafields", "0", "compareDigest"],
              },
            ];
          }
          const key = `${fields[0]?.ownerId}:${fields[0]?.key}`;
          const count = attempts.get(key) ?? 0;
          if (key.startsWith("gid://shopify/Customer/1") && count < 2) {
            return [
              {
                code: "STALE_OBJECT",
                message: "stale",
                elementIndex: 0,
                field: ["metafields", "0", "compareDigest"],
              },
            ];
          }
          return [];
        },
      });
      const report = await runExpiry({
        shop: "shop.myshopify.com",
        admin,
        actor: "42",
        nowMs: NOW,
        download: async () =>
          jsonl([
            {
              customer: "gid://shopify/Customer/1",
              key: "list_uk",
              items: [item("1", "2020-01-01T00:00:00.000Z")],
            },
            {
              customer: "gid://shopify/Customer/2",
              key: "list_uk",
              items: [item("2", "2020-01-01T00:00:00.000Z")],
            },
          ]),
      });
      expect(report).toMatchObject({ itemsRemoved: 2, listsSkipped: 0 });
    },
  );

  it.each([
    {
      name: "indexed-only",
      errors: [
        {
          code: "STALE_OBJECT",
          message: "stale",
          elementIndex: 0,
          field: ["metafields", "0", "compareDigest"],
        },
      ],
    },
    {
      name: "mixed-index",
      errors: [
        {
          code: "STALE_OBJECT",
          message: "stale",
          elementIndex: 0,
          field: ["metafields", "0", "compareDigest"],
        },
        {
          code: "STALE_OBJECT",
          message: "stale",
          elementIndex: null,
          field: ["metafields", "1", "compareDigest"],
        },
      ],
    },
  ])(
    "caps the named list at three attempts when the batch response is $name",
    async ({ errors }) => {
      const attempts = new Map<string, number>();
      const admin = expiryAdmin({
        lists: [
          {
            customer: "gid://shopify/Customer/1",
            key: "list_uk",
            items: [item("1", "2020-01-01T00:00:00.000Z")],
          },
          {
            customer: "gid://shopify/Customer/2",
            key: "list_uk",
            items: [item("2", "2020-01-01T00:00:00.000Z")],
          },
        ],
        attempts,
        onWrite: (fields) => {
          if (fields.length > 1) return errors;
          const key = `${fields[0]?.ownerId}:${fields[0]?.key}`;
          if (key.startsWith("gid://shopify/Customer/1")) {
            return [
              {
                code: "STALE_OBJECT",
                message: "stale",
                elementIndex: 0,
                field: ["metafields", "0", "compareDigest"],
              },
            ];
          }
          return [];
        },
      });
      const report = await runExpiry({
        shop: "shop.myshopify.com",
        admin,
        actor: "42",
        nowMs: NOW,
        download: async () =>
          jsonl([
            {
              customer: "gid://shopify/Customer/1",
              key: "list_uk",
              items: [item("1", "2020-01-01T00:00:00.000Z")],
            },
            {
              customer: "gid://shopify/Customer/2",
              key: "list_uk",
              items: [item("2", "2020-01-01T00:00:00.000Z")],
            },
          ]),
      });
      expect(report).toMatchObject({ itemsRemoved: 1, listsSkipped: 1 });
      expect(attempts.get("gid://shopify/Customer/1:list_uk")).toBe(3);
    },
  );

  it("records a failed download or truncated JSONL as one incomplete entry", async () => {
    for (const download of [
      async () => {
        throw new Error("Bulk result download failed: 503");
      },
      async () => '{"id":"gid://shopify/Customer/1"',
    ]) {
      const logs: unknown[] = [];
      const admin = expiryAdmin({ lists: [], logs });
      const result = await runExpiry({
        shop: "shop.myshopify.com",
        admin,
        actor: "42",
        nowMs: NOW,
        download,
      });
      expect(result).toEqual({ incomplete: true });
      const details = logs.map((entry) =>
        detailsOf(entry as Record<string, unknown>),
      );
      expect(details).toEqual([
        expect.objectContaining({ status: "expiry_incomplete" }),
      ]);
      expect(JSON.stringify(details)).not.toMatch(
        /customersScanned|itemsRemoved|Customer\//,
      );
    }
  });
});

function jsonl(
  lists: Array<{ customer: string; key: string; items: SavedItem[] }>,
) {
  const lines: string[] = [];
  const customers = new Set<string>();
  for (const list of lists) {
    if (!customers.has(list.customer)) {
      lines.push(JSON.stringify({ id: list.customer }));
      customers.add(list.customer);
    }
    lines.push(
      JSON.stringify({
        key: list.key,
        value: JSON.stringify(list.items),
        compareDigest: `digest-${list.key}`,
        __parentId: list.customer,
      }),
    );
  }
  return lines.join("\n");
}

function expiryAdmin(options: {
  lists: Array<{ customer: string; key: string; items: SavedItem[] }>;
  logs?: unknown[];
  attempts?: Map<string, number>;
  onWrite?: (
    fields: Array<Record<string, unknown>>,
  ) => Array<{
    code: string;
    message: string;
    elementIndex: number | null;
    field: string[];
  }>;
}): AdminGraphqlClient {
  const live = new Map(
    options.lists.map((list) => [
      `${list.customer}:${list.key}`,
      { items: list.items, digest: `digest-${list.key}` },
    ]),
  );
  return {
    async graphql(query, graphqlOptions) {
      const existing = existingDefinitionResponse(query);
      if (existing) return existing;
      const healthy = {
        throttleStatus: {
          maximumAvailable: 4000,
          currentlyAvailable: 3900,
          restoreRate: 200,
        },
      };
      if (query.includes("ShopSavedItemsSettings")) {
        return Response.json({
          data: {
            shop: {
              id: "gid://shopify/Shop/1",
              metafield: {
                value: JSON.stringify({
                  retentionDays: 30,
                  expiryEnabled: true,
                }),
                compareDigest: "settings",
              },
            },
          },
          extensions: { cost: healthy },
        });
      }
      if (query.includes("StartSavedItemsExpiryRead")) {
        return Response.json({
          data: {
            bulkOperationRunQuery: {
              bulkOperation: {
                id: "gid://shopify/BulkOperation/1",
                status: "CREATED",
              },
              userErrors: [],
            },
          },
          extensions: { cost: healthy },
        });
      }
      if (query.includes("SavedItemsExpiryBulk")) {
        return Response.json({
          data: {
            bulkOperation: {
              id: "gid://shopify/BulkOperation/1",
              status: "COMPLETED",
              errorCode: null,
              url: "https://example.test/bulk.jsonl",
            },
          },
          extensions: { cost: healthy },
        });
      }
      if (query.includes("SetCustomerSavedItemsList")) {
        const metafields = (graphqlOptions?.variables?.metafields ?? []) as Array<
          Record<string, unknown>
        >;
        const errors = options.onWrite?.(metafields) ?? [];
        const staleIndexes = new Set(
          errors
            .filter((error) => error.code === "STALE_OBJECT")
            .map((error) => error.elementIndex),
        );
        metafields.forEach((field, index) => {
          if (
            errors.length &&
            metafields.length > 1 &&
            errors.every((error) => typeof error.elementIndex === "number") &&
            !staleIndexes.has(index)
          ) {
            return;
          }
          const mapKey = `${field.ownerId}:${field.key}`;
          options.attempts?.set(
            mapKey,
            (options.attempts.get(mapKey) ?? 0) + 1,
          );
        });
        if (errors.length) {
          return Response.json({
            data: { metafieldsSet: { userErrors: errors } },
            extensions: { cost: healthy },
          });
        }
        for (const field of metafields) {
          live.set(`${field.ownerId}:${field.key}`, {
            items: JSON.parse(String(field.value)) as SavedItem[],
            digest: "digest-next",
          });
        }
        return Response.json({
          data: { metafieldsSet: { metafields: [], userErrors: [] } },
          extensions: { cost: healthy },
        });
      }
      if (query.includes("CustomerSavedItemsList")) {
        const id = String(graphqlOptions?.variables?.id);
        const key = String(graphqlOptions?.variables?.key);
        const current = live.get(`${id}:${key}`);
        return Response.json({
          data: {
            customer: {
              id,
              metafield: current
                ? {
                    value: JSON.stringify(current.items),
                    compareDigest: current.digest,
                  }
                : null,
            },
          },
          extensions: { cost: healthy },
        });
      }
      if (query.includes("CreateSettingsChange")) {
        options.logs?.push(graphqlOptions?.variables?.metaobject);
        return Response.json({
          data: {
            metaobjectCreate: { metaobject: { id: "log" }, userErrors: [] },
          },
          extensions: { cost: healthy },
        });
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
}
