import { expect, type Locator, type Page } from "@playwright/test"

import { clusters } from "../src/clusters"
import pageNumber from "../src/edition/profile-pagination-label.json" with { type: "json" }
import { useTestWallet } from "./read-only-wallet"
import { openLanguageMenu } from "./site-menu"
import { test } from "./test"

async function press(page: Page, button: Locator, touch: boolean) {
  await button.scrollIntoViewIfNeeded()
  const point = await button.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x: x + width / 2, y: y + height / 2 }
  })
  if (touch) await page.touchscreen.tap(point.x, point.y)
  else await page.mouse.click(point.x, point.y)
}

test("Profile readers can press Next and Previous beside the page number", async ({
  page,
  hasTouch,
}) => {
  const preview = process.env.PR_PREVIEW_URL
  if (!preview) {
    await useTestWallet(page)
    await page.route(clusters.devnet.rpc, (route) =>
      route.fulfill({
        json: { jsonrpc: "2.0", id: route.request().postDataJSON().id, result: { value: 0 } },
      }),
    )
  }
  await page.route("**/api/v3/inventory?*owner=*", (route) => {
    const number = new URL(route.request().url()).searchParams.get("page")
    const serials = number === "2" ? [21] : Array.from({ length: 20 }, (_, index) => index + 1)
    return route.fulfill({
      json: { index: {}, items: serials.map((serial) => ({ serial })), pages: 2, total: 21 },
    })
  })
  const path = "/profile?lang=en"
  await page.goto(
    preview ? new URL(path + "&check=matched", preview).href : path + "&signer=injected",
  )
  if (!preview) await page.locator(".account .sign-in").click()

  const pager = page.locator("#p-coins").getByRole("navigation")
  const number = pager.locator("span")
  const previous = pager.getByRole("button", { name: "Previous" })
  const next = pager.getByRole("button", { name: "Next" })
  const cards = page.locator("#p-coins button.prize")
  await expect(pager).toHaveAccessibleName("Coin pages")
  await expect(number).toHaveJSProperty("textContent", `1${pageNumber.separator}2`)
  await expect(cards).toHaveCount(20)
  await expect(previous).toBeDisabled()
  await press(page, next, hasTouch)
  await expect(number).toHaveJSProperty("textContent", `2${pageNumber.separator}2`)
  await expect(cards).toHaveCount(1)
  await expect(next).toBeDisabled()
  await press(page, previous, hasTouch)
  await expect(number).toHaveJSProperty("textContent", `1${pageNumber.separator}2`)
  await expect(cards).toHaveCount(20)

  for (const [locale, language, name] of [
    ["ja", "日本語", "コイン一覧のページ送り"],
    ["zh-CN", "简体中文", "硬币列表分页"],
    ["ko", "한국어", "코인 목록 페이지 이동"],
  ] as const) {
    await openLanguageMenu(page)
    await page.getByRole("menuitem", { name: language, exact: true }).click()
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
    await expect(pager).toHaveAccessibleName(name)
  }
})
