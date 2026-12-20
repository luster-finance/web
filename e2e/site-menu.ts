import type { Page } from "@playwright/test"

export async function openLanguageMenu(page: Page) {
  await page.locator(".menu-trigger").click()
  await page.locator(".menu-language").click()
}
