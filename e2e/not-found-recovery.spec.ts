import { expect } from "@playwright/test"

import notFoundDisplay from "../src/edition/not-found-display.json" with { type: "json" }
import { test } from "./test"

test("readers can open Market from the 404 page after reading its heading", async ({
  page,
  hasTouch,
}) => {
  const missing = await page.goto("/display-check/missing?lang=en")
  expect(missing?.status()).toBe(404)
  const content = page.locator("#content")
  await expect(content.getByRole("heading", { level: 1 })).toHaveJSProperty(
    "textContent",
    notFoundDisplay.heading,
  )
  const market = content.getByRole("link", { name: "Open the market", exact: true })
  if (hasTouch) await market.tap()
  else await market.click()
  await expect(page).toHaveURL("/market?lang=en")
  await expect(content.getByRole("heading", { level: 1, name: "Market" })).toBeVisible()
})
