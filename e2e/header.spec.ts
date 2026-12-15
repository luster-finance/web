import { expect, test, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { injectWallet } from "./wallet"

// Phones use overlay scrollbars. Without mobile emulation, desktop Chromium on Linux keeps a 15px classic scrollbar
// gutter (html has scrollbar-gutter: stable), so the header would be measured 15px narrower than any phone renders it.
test.use({ isMobile: true, hasTouch: true })

// Header parts sit side by side without one covering another (a covered pill would hand its taps to its neighbour).
async function expectNoOverlap(page: Page) {
  const overlaps = await page
    .locator(
      ".bar :is(.brand, .network, .pref-trigger, .wallet-trigger, .menu-toggle, .account > *)",
    )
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

// Mobile navigation stays off the header row until the LP-style menu opens.
async function expectHeader(page: Page) {
  const menu = page.locator("#menu-toggle"),
    nav = page.locator("#main-navigation"),
    headerMenu = page.locator("#header-menu")
  await expect(headerMenu).toBeHidden()
  await expectNoOverlap(page)
  await expect(page.locator(".pref-trigger")).toBeHidden()
  await menu.click()
  await expect(menu).toHaveAttribute("aria-expanded", "true")
  await expect(headerMenu.locator(".pref-trigger")).toBeVisible()
  await expect(headerMenu.getByRole("link")).toHaveCount(0)
  await expect(nav.getByRole("link")).toHaveCount(3)
  for (const link of await nav.getByRole("link").all()) await expect(link).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(headerMenu).toBeHidden()
  await expect(nav).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0)
}

for (const width of [360, 390])
  for (const locale of ["en", "ja", "zh-CN", "ko"])
    test(`mobile header menu fits at ${width}px in ${locale}`, async ({ page }) => {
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
      await expectHeader(page)

      await signIn.click()
      await expect(page.locator(".account-trigger")).toBeVisible()
      await expectHeader(page)
    })

// Narrower than the target phones, and just above the 480px step where the lockup and Devnet badge come back: the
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
