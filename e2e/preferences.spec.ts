import { expect, test } from "@playwright/test"

test("localized URLs serve a translated document, canonical and alternates without JavaScript", async ({
  request,
}) => {
  for (const [locale, title] of [
    ["en", "Coin gacha"],
    ["ja", "コインガチャ"],
    ["zh-CN", "硬币扭蛋"],
    ["ko", "코인 뽑기"],
  ]) {
    const r = await request.get("/?lang=" + locale, {
      headers: { "Accept-Language": "fr", Cookie: "luster_locale=ko" },
    })
    const html = await r.text()
    expect(html).toContain('<html lang="' + locale + '"')
    expect(html).toContain('<h1 id="machine-title"><span data-copy="Coin gacha">' + title)
    expect(html).toContain('hrefLang="x-default"')
    expect(r.headers()["cache-control"]).toContain("private")
  }
})

test("the picker changes the active page and keeps independent preferences on a new visit", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    locale: "ja-JP",
    extraHTTPHeaders: { "CF-IPCountry": "JP" },
    viewport: { width: 390, height: 844 },
  })
  const page = await context.newPage()
  await page.goto("/")
  const html = page.locator("html"),
    pill = page.locator(".pref-trigger")
  await expect(html).toHaveAttribute("lang", "ja")
  await expect(html).toHaveAttribute("data-currency", "JPY")
  await pill.click()
  const options = page.locator("#pref-panel")
  await expect(options.locator("[lang=ja]")).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(page.locator("h1")).toHaveText("硬币扭蛋")
  await expect(options).toBeVisible()
  await options.getByRole("button", { name: "JPY", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(pill).toBeFocused()
  const cookies = await context.cookies()
  expect(cookies).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "luster_locale", value: "zh-CN" }),
      expect.objectContaining({ name: "luster_currency", value: "JPY" }),
    ]),
  )
  await page.close()
  const revisit = await context.newPage()
  await revisit.goto("/profile")
  await expect(revisit.locator("h1")).toHaveText("个人主页")
  await expect(revisit.locator("html")).toHaveAttribute("data-currency", "JPY")
  await context.close()
})
