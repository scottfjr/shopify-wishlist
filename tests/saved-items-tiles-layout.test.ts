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

describe("tile placeholder geometry", () => {
  it("keeps the documented heart slot the same size after the control is inserted and toggled", async () => {
    const browser = await chromium.launch({ timeout: 45000 });
    const page = await browser.newPage();
    try {
      const html = `<!doctype html>
        <html>
          <head>
            <style>
              html { font-size: 62.5%; }
              body { font: 16px Arial; }
              ${readAsset("saved-items.css")}
            </style>
          </head>
          <body>
            <script type="application/json" data-saved-items-state>${JSON.stringify({
              marketKey: "640264ab53e5",
              signedIn: false,
              items: [],
              count: 0,
              limit: 250,
              savingAvailable: true,
              strings: { save: "Save item", saved: "Saved" },
            })}</script>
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
      expect(before).toBeTruthy();
      expect(neighbourBefore).toBeTruthy();
      await page.addScriptTag({ content: readAsset("saved-items.js") });
      await page.addScriptTag({ content: readAsset("saved-items-form.js") });
      await page.addScriptTag({ content: readAsset("saved-items-ui-core.js") });
      await page.addScriptTag({ content: readAsset("saved-items-ui.js") });
      await page.addScriptTag({ content: readAsset("saved-items-tiles-config.js") });
      await page.addScriptTag({ content: readAsset("saved-items-tiles-dom.js") });
      await page.addScriptTag({ content: readAsset("saved-items-tiles.js") });
      await page.waitForSelector("[data-saved-items-heart] [data-saved-items-toggle]");
      const afterInsert = await page.locator("[data-saved-items-heart]").boundingBox();
      const neighbourInsert = await page.locator("#after-heart").boundingBox();
      expect(afterInsert?.width).toBe(before?.width);
      expect(afterInsert?.height).toBe(before?.height);
      expect(neighbourInsert?.x).toBe(neighbourBefore?.x);
      expect(neighbourInsert?.y).toBe(neighbourBefore?.y);
      expect(await page.locator("[data-saved-items-label]").textContent()).toBe("Save item");
      await page.click("[data-saved-items-toggle]");
      const afterSave = await page.locator("[data-saved-items-heart]").boundingBox();
      const neighbourSave = await page.locator("#after-heart").boundingBox();
      expect(afterSave?.width).toBe(before?.width);
      expect(afterSave?.height).toBe(before?.height);
      expect(neighbourSave?.x).toBe(neighbourBefore?.x);
      expect(neighbourSave?.y).toBe(neighbourBefore?.y);
      expect(await page.locator("[data-saved-items-label]").textContent()).toBe("Saved");
    } finally {
      await browser.close();
    }
  }, 60000);
});
