import { expect } from "@playwright/test"

import notFoundDisplay from "../src/edition/not-found-display.json" with { type: "json" }
import { markDocument } from "./same-document"
import { openLanguageMenu } from "./site-menu"
import { test } from "./test"

test("readers can switch the 404 language in place and open Market", async ({ page, hasTouch }) => {
  const path = "/display-check/missing"
  const missing = await page.goto(path + "?lang=en")
  expect(missing?.status()).toBe(404)
  const sameDocument = await markDocument(page)
  const content = page.locator("#content")
  const heading = content.getByRole("heading", { level: 1 })
  await expect(heading).toHaveJSProperty("textContent", notFoundDisplay.heading)

  const translations = [
    ["ja", "日本語", "ページが見つかりません", "マーケットを開く"],
    ["zh-CN", "简体中文", "找不到页面", "打开市场"],
    ["ko", "한국어", "페이지를 찾을 수 없습니다", "마켓 열기"],
  ]
  for (const [locale, language, title, action] of translations) {
    await openLanguageMenu(page)
    const choice = page.getByRole("menuitem", { name: language, exact: true })
    if (hasTouch) await choice.tap()
    else await choice.click()
    await expect(page).toHaveURL(path + "?lang=" + locale)
    await expect(heading).toHaveJSProperty("textContent", title, { timeout: 5000 })
    await expect(page).toHaveTitle(title + " · Luster Devnet")
    await expect(content.getByRole("link", { name: action, exact: true })).toHaveAttribute(
      "href",
      "/market?lang=" + locale,
    )
    expect(await sameDocument(), "switching to " + locale + " keeps the document").toBe(true)

    await openLanguageMenu(page)
    const english = page.getByRole("menuitem", { name: "English", exact: true })
    if (hasTouch) await english.tap()
    else await english.click()
    await expect(page).toHaveURL(path + "?lang=en")
    await expect(heading).toHaveJSProperty("textContent", notFoundDisplay.heading)
    await expect(page).toHaveTitle("Page not found · Luster Devnet")
    await expect(
      content.getByRole("link", { name: "Open the market", exact: true }),
    ).toHaveAttribute("href", "/market?lang=en")
    expect(await sameDocument(), "switching back to English keeps the document").toBe(true)
  }
  const market = content.getByRole("link", { name: "Open the market", exact: true })
  if (hasTouch) await market.tap()
  else await market.click()
  await expect(page).toHaveURL("/market?lang=en")
  await expect(content.getByRole("heading", { level: 1, name: "Market" })).toBeVisible()
})
