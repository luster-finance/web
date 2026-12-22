import { expect, test, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { openLanguageMenu } from "./site-menu"
import { injectWallet } from "./wallet"

// Phones use overlay scrollbars. Without mobile emulation, desktop Chromium on Linux keeps a 15px classic scrollbar
// gutter (html has scrollbar-gutter: stable), so the header would be measured 15px narrower than any phone renders it.
test.use({ isMobile: true, hasTouch: true })

// Header parts sit side by side without one covering another (a covered pill would hand its taps to its neighbour).
async function expectNoOverlap(page: Page) {
  const overlaps = await page
    .locator(".bar :is(.brand, .menu-trigger, .account > button)")
    .evaluateAll((els) =>
      els
        .map((el) => ({ label: el.className || el.textContent, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0)
        .sort((a, b) => a.box.left - b.box.left)
        .flatMap(({ label, box }, i, all) =>
          i && box.left < all[i - 1]!.box.right - 0.5 ? [`${all[i - 1]!.label} | ${label}`] : [],
        ),
    )
  expect(overlaps).toEqual([])
}

async function expectRightControls(page: Page, width: number, accountWidth: number) {
  const [bar, brand, nav, account, menu] = await Promise.all(
    [".bar", ".brand", "#main-navigation", ".account > button", ".menu-trigger"].map(
      async (selector) => (await page.locator(selector).boundingBox())!,
    ),
  )
  expect(brand!.x).toBeCloseTo(bar!.x, 0)
  if (width === 1440) expect(nav!.x - brand!.x - brand!.width).toBeCloseTo(20, 0)
  expect(account).toMatchObject({ width: accountWidth, height: 40 })
  expect(menu).toMatchObject({ width: 40, height: 40 })
  expect(menu!.x + menu!.width).toBeCloseTo(bar!.x + bar!.width, 0)
  expect(menu!.x - account!.x - account!.width).toBeCloseTo(width < 640 ? 8 : 12, 0)
  await page.locator(".menu-trigger").click({ trial: true })
  await page.locator(".account > button").click({ trial: true })
}

async function expectHeader(page: Page, width: number, locale: string) {
  const menu = page.locator(".menu-trigger")
  const nav = page.locator("#main-navigation")
  await expectNoOverlap(page)
  await expect(menu).toBeVisible()
  await openLanguageMenu(page)
  const panel = page.locator("#site-menu-panel")
  await expect(panel).toHaveCSS("transform", "none")
  const [anchor, popup] = await Promise.all([menu.boundingBox(), panel.boundingBox()])
  expect(popup!.width).toBe(width < 640 ? 280 : 240)
  expect(popup!.x + popup!.width).toBeCloseTo(anchor!.x + anchor!.width, 0)
  expect(popup!.x).toBeGreaterThanOrEqual(0)
  const languages = [
    ["en", "English", "Language"],
    ["ja", "日本語", "言語"],
    ["zh-CN", "简体中文", "语言"],
    ["ko", "한국어", "언어"],
  ] as const
  const groupName = languages.find(([tag]) => tag === locale)![2]
  const group = panel.getByRole("group", { name: groupName, exact: true })
  const choices = group.getByRole("menuitem")
  const offered = languages.filter(([tag]) => tag !== locale)
  await expect(choices).toHaveText(
    offered.map(([, name]) => name),
    { timeout: 3000 },
  )
  await expect(choices.first()).toBeFocused()
  const globe = group.getByRole("img", { name: groupName, exact: true })
  const icon = (await globe.boundingBox())!
  expect(icon).toMatchObject({ width: 20, height: 20 })
  expect(icon.y - (await choices.first().boundingBox())!.y).toBeCloseTo(12, 1)
  const labels = await choices.evaluateAll((rows) =>
    rows.map((row) => {
      const label = document.createRange()
      label.selectNodeContents(row)
      return label.getBoundingClientRect().left
    }),
  )
  for (const [index, [tag]] of offered.entries()) {
    const row = choices.nth(index)
    await expect(row).toHaveAttribute("lang", tag)
    expect((await row.boundingBox())!.height).toBe(44)
    expect(labels[index]).toBeCloseTo(labels[0]!, 1)
  }
  expect(labels[0]!).toBeGreaterThan(icon.x + icon.width)
  await expect(panel.getByRole("separator")).toHaveCount(0)
  await expect(panel.locator("a")).toHaveCount(0)
  await expect(page.locator("footer a")).toHaveCount(0)
  await expect(nav.getByRole("link")).toHaveCount(3)
  for (const link of await nav.getByRole("link").all()) await expect(link).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(choices).toHaveCount(0)
  await expect(menu).toBeFocused()
  await expect(nav).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0)
}

test("the logo stays left and the menu stays right at each header breakpoint", async ({ page }) => {
  await page.goto("/?lang=en")
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  const home = page.getByRole("link", { name: "Luster home", exact: true })
  await expect
    .poll(() => home.evaluate((link) => (link as HTMLAnchorElement).href))
    .toBe(new URL("/?lang=en", page.url()).href)
  for (const width of [360, 390, 639, 640, 767, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expectRightControls(page, width, 96)
  }
  await menu.click()
  await expect(page.getByRole("menuitem", { name: "日本語", exact: true })).toBeFocused({
    timeout: 3000,
  })
  await page.mouse.click(4, 24)
  await expect(menu).toHaveAttribute("aria-expanded", "false")
  await expect(menu).toBeFocused()
})

for (const width of [360, 390])
  for (const locale of ["en", "ja", "zh-CN", "ko"])
    test(`mobile header and languages fit at ${width}px in ${locale}`, async ({ page }) => {
      await injectWallet(page, Keypair.generate(), {
        beforeSign: () => {
          throw new Error("Signing is outside this test")
        },
      })
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/?lang=${locale}&signer=injected`)
      await page.evaluate(() => document.fonts.ready)
      const signIn = page.locator(".account button")
      await expect(signIn).toBeVisible()
      await expect(signIn).toHaveCSS("background-color", "rgb(255, 255, 255)")
      await expect(signIn).toHaveCSS("border-top-color", "rgb(22, 20, 15)")
      expect((await signIn.boundingBox())!.height).toBe(40)
      await expectRightControls(page, width, 96)
      await expectHeader(page, width, locale)

      await signIn.click()
      await expect(page.locator(".account-trigger")).toBeVisible()
      await expectRightControls(page, width, 40)
      await expectHeader(page, width, locale)
    })

// Narrower than the target phones, and just above the 480px step where the lockup comes back: the
// pills may lose their side room but must never slide under the next control.
for (const width of [320, 480, 497])
  for (const locale of ["en", "ja", "zh-CN", "ko"])
    test(`mobile header parts do not overlap at ${width}px in ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/?lang=${locale}`)
      await page.evaluate(() => document.fonts.ready)
      await expect(page.locator(".account button")).toBeVisible()
      await expectNoOverlap(page)
    })
