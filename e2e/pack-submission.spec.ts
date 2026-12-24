import { expect, test } from "@playwright/test"

const review = process.env.DESIGN_REVIEW_URL

test("the pack opens once the coin has arrived, and not while the purchase is on its way", async ({
  page,
}) => {
  test.skip(!review, "Requires the isolated design-review Worker")
  await page.goto(new URL("/?review=funded&lang=en", review).href)
  const draw = page.locator("#m-action button")
  await draw.click()
  await page.getByRole("button", { name: "Approve once", exact: true }).click()
  await expect(draw).toHaveText("Drawing your coin…")
  await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
  const modal = page.getByRole("dialog", { name: "Open your pack" })
  await expect(modal.getByRole("button", { name: "Open the pack", exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "Draw result" })).toHaveCount(0)
})
