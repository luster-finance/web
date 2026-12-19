import { expect, test } from "@playwright/test"

const review = process.env.DESIGN_REVIEW_URL

test("a submitted draw opens a modal before the receipt arrives", async ({ page }) => {
  test.skip(!review, "Requires the isolated design-review Worker")
  await page.goto(new URL("/?review=funded&lang=en", review).href)
  await page.locator("#m-action button").click()
  const approve = page.getByRole("button", { name: "Approve", exact: true })
  await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
  await approve.click()
  const modal = page.getByRole("dialog", { name: "Open your pack" })
  await expect(modal).toBeVisible({ timeout: 1000 })
  await expect(modal.getByRole("button", { name: "Open", exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "Draw result" })).toHaveCount(0)
})
