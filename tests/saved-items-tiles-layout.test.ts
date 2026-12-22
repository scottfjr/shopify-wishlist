import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const assets = join(root, "extensions/saved-items/assets");

function readAsset(name: string) {
  return readFileSync(join(assets, name), "utf8");
}

const state = {
  marketKey: "640264ab53e5",
  signedIn: false,
  items: [],
  count: 0,
  limit: 250,
  savingAvailable: true,
  strings: { save: "Save item", saved: "Saved" },
};

async function loadEmbed(page: import("@playwright/test").Page) {
  await page.addScriptTag({ content: readAsset("saved-items.js") });
  await page.addScriptTag({ content: readAsset("saved-items-form.js") });
  await page.addScriptTag({ content: readAsset("saved-items-ui-core.js") });
  await page.addScriptTag({ content: readAsset("saved-items-ui.js") });
  await page.addScriptTag({ content: readAsset("saved-items-tiles-config.js") });
  await page.addScriptTag({ content: readAsset("saved-items-tiles-dom.js") });
  await page.addScriptTag({ content: readAsset("saved-items-tiles.js") });
}

describe("tile placeholder geometry", () => {
  it.each([
    { name: "default", width: 96, height: 40, config: "" },
    {
      name: "icon",
      width: 40,
      height: 40,
      config: `<script type="application/json" data-saved-items-config>${JSON.stringify({
        heartFootprintWidth: 40,
        heartFootprintHeight: 40,
      })}</script>`,
    },
  ])("keeps the $name heart slot the same size after insert and toggle", async ({ width, height, config }) => {
    const browser = await chromium.launch({ timeout: 45000 });
    const page = await browser.newPage();
    try {
      const html = `<!doctype html>
        <html>
          <head>
            <style>
              html { font-size: 62.5%; }
              body { font: 16px Arial; }
              :root {
                --saved-items-heart-width: ${width}px;
                --saved-items-heart-height: ${height}px;
              }
              ${readAsset("saved-items.css")}
            </style>
          </head>
          <body>
            <script type="application/json" data-saved-items-state>${JSON.stringify(state)}</script>
            ${config}
            <article data-saved-items-product="11">
              <a href="/products/11">Example product</a>
              <span data-saved-items-name>Example product</span>
              <span data-saved-items-heart></span>
              <p id="after-heart">After</p>
            </article>
          </body>
        </html>`;
      await page.route("https://shop.example/**", (route) =>
        route.fulfill({ contentType: "text/html", body: html }),
      );
      await page.goto("https://shop.example/collections/all");
      const before = await page.locator("[data-saved-items-heart]").boundingBox();
      const neighbourBefore = await page.locator("#after-heart").boundingBox();
      expect(before?.width).toBe(width);
      expect(before?.height).toBe(height);
      expect(neighbourBefore).toBeTruthy();
      await loadEmbed(page);
      await page.waitForSelector("[data-saved-items-heart] [data-saved-items-toggle]");
      const afterInsert = await page.locator("[data-saved-items-heart]").boundingBox();
      const neighbourInsert = await page.locator("#after-heart").boundingBox();
      expect(afterInsert?.width).toBe(width);
      expect(afterInsert?.height).toBe(height);
      expect(neighbourInsert?.x).toBe(neighbourBefore?.x);
      expect(neighbourInsert?.y).toBe(neighbourBefore?.y);
      expect(await page.locator("[data-saved-items-label]").textContent()).toBe("Save item");
      await page.click("[data-saved-items-toggle]");
      const afterSave = await page.locator("[data-saved-items-heart]").boundingBox();
      const neighbourSave = await page.locator("#after-heart").boundingBox();
      expect(afterSave?.width).toBe(width);
      expect(afterSave?.height).toBe(height);
      expect(neighbourSave?.x).toBe(neighbourBefore?.x);
      expect(neighbourSave?.y).toBe(neighbourBefore?.y);
      expect(await page.locator("[data-saved-items-label]").textContent()).toBe("Saved");
    } finally {
      await browser.close();
    }
  }, 60000);
});

describe("stretched-link card", () => {
  it("saves in place from the content-layer placeholder before and after a rescan", async () => {
    const browser = await chromium.launch({ timeout: 45000 });
    const page = await browser.newPage();
    try {
      const html = `<!doctype html>
        <html>
          <head>
            <style>
              ${readAsset("saved-items.css")}
              .product-card { position: relative; width: 240px; min-height: 180px; }
              .product-card__link { position: absolute; inset: 0; z-index: 1; }
              .product-card__content { position: relative; z-index: 2; }
            </style>
          </head>
          <body>
            <script type="application/json" data-saved-items-state>${JSON.stringify(state)}</script>
            <article class="product-card" data-saved-items-product="11">
              <a class="product-card__link" href="/products/11" aria-label="Example product"></a>
              <div class="product-card__content">
                <h3>Example product</h3>
                <button type="button">Quick add</button>
                <span data-saved-items-name>Example product</span>
                <span data-saved-items-heart></span>
              </div>
            </article>
          </body>
        </html>`;
      await page.route("https://shop.example/**", (route) =>
        route.fulfill({ contentType: "text/html", body: html }),
      );
      await page.goto("https://shop.example/collections/all");
      await loadEmbed(page);
      await page.waitForSelector("[data-saved-items-heart] [data-saved-items-toggle]");
      await page.click("[data-saved-items-toggle]");
      expect(page.url()).toBe("https://shop.example/collections/all");
      expect(await page.evaluate(() => localStorage.getItem("saved_items_640264ab53e5"))).toContain(
        '"p":"11"',
      );
      await page.evaluate(() => {
        document.body.insertAdjacentHTML("beforeend", "<p>rescan</p>");
      });
      await page.waitForTimeout(80);
      await page.click("[data-saved-items-toggle]");
      expect(page.url()).toBe("https://shop.example/collections/all");
      expect(await page.locator("[data-saved-items-toggle]").getAttribute("aria-pressed")).toBe(
        "false",
      );
    } finally {
      await browser.close();
    }
  }, 60000);
});
