import { expect, test } from "@playwright/test";

const productUrl = process.env.PLAYWRIGHT_PRODUCT_URL;

test.describe("Dawn product page smoke", () => {
  test.skip(
    !productUrl,
    "Set PLAYWRIGHT_PRODUCT_URL to a Dawn product page on the development store.",
  );

  test("product page loads and the Save item block is present", async ({
    page,
  }) => {
    const response = await page.goto(productUrl!);
    expect(response?.ok()).toBeTruthy();
    await expect(page.locator("[data-saved-items-block]")).toBeVisible();
    await expect(page.locator("[data-saved-items-state]")).toHaveCount(1);
  });
});
