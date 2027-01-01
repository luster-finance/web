import { expect, type Locator } from "@playwright/test"

export async function expectCoinOwnership(coin: Locator, expected: string) {
  await expect(coin).toBeVisible()
  const status = coin.locator(".chip-status")
  await expect(status).toBeVisible()
  await expect(status.locator(".sk")).toHaveCount(0)
  await expect(status).toHaveText(expected)
}
