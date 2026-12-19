import { expect, test, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { injectWallet } from "./wallet"

// Phones use overlay scrollbars. Without mobile emulation, desktop Chromium on Linux keeps a 15px classic scrollbar
// gutter (html has scrollbar-gutter: stable), so the header would be measured 15px narrower than any phone renders it.
test.use({ isMobile: true, hasTouch: true })

// Header parts sit side by side without one covering another (a covered pill would hand its taps to its neighbour).
async function expectNoOverlap(page: Page) {
  const overlaps = await page
    .locator(".bar :is(.brand, .pref-trigger, .account > button)")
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

async function expectHeader(page: Page) {
  const globe = page.locator(".pref-trigger")
  const nav = page.locator("#main-navigation")
  await expectNoOverlap(page)
  await expect(globe).toBeVisible()
  await globe.click()
  await expect(page.getByRole("menuitemradio")).toHaveCount(4)
  await expect(nav.getByRole("link")).toHaveCount(3)
  for (const link of await nav.getByRole("link").all()) await expect(link).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menuitemradio")).toHaveCount(0)
  await expect(globe).toBeFocused()
  await expect(nav).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0)
}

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
      await expectHeader(page)

      await signIn.click()
      await expect(page.locator(".account-trigger")).toBeVisible()
      await expectHeader(page)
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
