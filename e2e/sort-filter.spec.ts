import { readFileSync } from "node:fs"

import { expect, test, type Page } from "@playwright/test"
import type { Manifest } from "vite"

const settingsName = "Sort & filter"

async function recordedRoute(page: Page, name: string) {
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  if (await menu.isVisible()) await menu.tap()
  const nav = page.getByRole("navigation", { name: "Main" })
  await nav.getByRole("link", { name, exact: true }).click()
}

test("Market settings close with Escape and preserve the list position", async ({ page }) => {
  await page.goto("/market?lang=en")
  const trigger = page.getByRole("button", { name: settingsName })
  await expect(trigger).toBeEnabled()
  await trigger.evaluate((button) => {
    window.scrollBy(0, Math.max(20, button.getBoundingClientRect().top - 120))
    button.focus({ preventScroll: true })
  })
  const scroll = await page.evaluate(() => window.scrollY)
  expect(scroll).toBeGreaterThan(0)
  await page.keyboard.press("Enter")
  const settings = page.getByRole("dialog", { name: settingsName })
  await expect(settings).toBeVisible()
  await expect(settings.getByRole("radio", { name: "Highest demo value" })).toBeChecked()
  const mobile = (page.viewportSize()?.width ?? 1440) <= 639
  expect(await settings.evaluate((dialog) => dialog.matches(":modal"))).toBe(mobile)
  if (mobile) {
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press("Tab")
      expect(await settings.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(
        true,
      )
    }
    expect(await page.locator("html").evaluate((html) => getComputedStyle(html).overflowY)).toBe(
      "hidden",
    )
  }
  await page.keyboard.press("Escape")
  await expect(settings).toBeHidden()
  await expect(trigger).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll)
})

test("Market settings preview counts and only commit on Apply", async ({ page }) => {
  await page.goto("/market?lang=en")
  const trigger = page.getByRole("button", { name: settingsName })
  const settings = page.getByRole("dialog", { name: settingsName })
  const results = page.locator(".prize:visible")
  await trigger.click()
  const metals = settings.getByRole("group", { name: "Metal", exact: true })
  await metals.getByRole("checkbox", { name: "Gold", exact: true }).check()
  const gold = await page.locator('.prize[data-metal="Gold"]:visible').count()
  await expect(settings.getByRole("button", { name: "Show " + gold + " results" })).toBeVisible()
  await expect(results).toHaveCount(100)
  await settings.getByRole("button", { name: "Close", exact: true }).click()
  await expect(settings).toBeHidden()
  await trigger.click()
  await expect(metals.getByRole("checkbox", { name: "Gold", exact: true })).not.toBeChecked()
  await metals.getByRole("checkbox", { name: "Gold", exact: true }).check()
  await metals.getByRole("checkbox", { name: "Silver", exact: true }).check()
  await settings.getByRole("radio", { name: "Coin number", exact: true }).check()
  await settings.getByRole("button", { name: /^Show \d+ results$/ }).click()
  await expect(settings).toBeHidden()
  const shown = await results.evaluateAll((cards) =>
    cards.map((card) => ({ metal: card.dataset.metal, serial: Number(card.dataset.serial) })),
  )
  expect(new Set(shown.map((card) => card.metal))).toEqual(new Set(["Gold", "Silver"]))
  expect(shown.map((card) => card.serial)).toEqual(
    shown.map((card) => card.serial).sort((a, b) => a - b),
  )
  await expect(trigger.locator("[data-sort-filter-count]")).toHaveText("3")
  await trigger.click()
  await settings.getByRole("button", { name: "Reset", exact: true }).click()
  await expect(
    settings.getByRole("button", { name: "Show 100 results", exact: true }),
  ).toBeVisible()
  await expect(results).toHaveCount(shown.length)
  await page.mouse.click(8, 68)
  await expect(settings).toBeHidden()
  await trigger.click()
  await expect(metals.getByRole("checkbox", { name: "Gold", exact: true })).toBeChecked()
  await settings.getByRole("button", { name: "Reset", exact: true }).click()
  await settings.getByRole("button", { name: "Show 100 results", exact: true }).click()
  await expect(results).toHaveCount(100)
  await expect(trigger.locator("[data-sort-filter-count]")).toBeHidden()
})

test("Market supports a short drag that returns and a long swipe that discards", async ({
  page,
}) => {
  test.skip((page.viewportSize()?.width ?? 1440) > 639, "Only the mobile sheet has a drag handle")
  await page.goto("/market?lang=en")
  const trigger = page.getByRole("button", { name: settingsName })
  await trigger.tap()
  const settings = page.getByRole("dialog", { name: settingsName })
  const heading = settings.getByRole("heading", { name: settingsName })
  await settings.getByRole("radio", { name: "Coin number", exact: true }).check()
  const drag = async (distance: number) => {
    const box = (await heading.boundingBox())!
    const x = box.x + 40
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + distance, { steps: 5 })
    await page.mouse.up()
  }
  await drag(15)
  await expect(settings).toBeVisible()
  await expect(settings).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)")
  await drag(220)
  await expect(settings).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.tap()
  await expect(settings.getByRole("radio", { name: "Highest demo value" })).toBeChecked()
})

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`Market reverses a closing panel from the trigger coordinates (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion })
    await page.goto("/market?lang=en")
    const trigger = page.getByRole("button", { name: settingsName })
    const settings = page.getByRole("dialog", { name: settingsName })
    const serial = settings.getByRole("radio", { name: "Coin number" })
    const close = settings.getByRole("button", { name: "Close", exact: true })
    const mobile = (page.viewportSize()?.width ?? 1440) <= 639
    const box = (await trigger.boundingBox())!
    const menu = page.locator("#menu-toggle")
    const menuBox = mobile ? (await menu.boundingBox())! : undefined
    if (mobile) await trigger.tap()
    else await trigger.click()
    await serial.check()
    await expect(settings).toHaveCSS("opacity", "1")
    await expect(settings).toHaveCSS(
      "transform",
      mobile && reducedMotion === "no-preference" ? "matrix(1, 0, 0, 1, 0, 0)" : "none",
    )
    const scroll = await page.evaluate(() => scrollY)
    await settings.evaluate((dialog) => {
      // Hold a particular frame so the real tap can land during the short exit even on busy CI.
      const observer = new MutationObserver(() => {
        if (!dialog.hasAttribute("data-closing")) return
        for (const animation of dialog.getAnimations({ subtree: true })) {
          animation.pause()
          animation.currentTime = 80
        }
        observer.disconnect()
      })
      observer.observe(dialog, { attributeFilter: ["data-closing"] })
      function sample(event: MouseEvent, stage: string) {
        if (event.detail === 0) return
        dialog.setAttribute(
          `data-test-${stage}-tap`,
          JSON.stringify({
            opacity: Number(getComputedStyle(dialog).opacity),
            top: dialog.getBoundingClientRect().top,
            backdrop: Number(getComputedStyle(dialog, "::backdrop").opacity),
          }),
        )
      }
      window.addEventListener("click", (event) => sample(event, "before"), { capture: true })
      window.addEventListener("click", (event) => sample(event, "after"))
    })
    if (mobile) await close.tap()
    else await close.click()
    await expect(settings).toHaveAttribute("data-closing", "")
    if (menuBox) {
      await page.touchscreen.tap(menuBox.x + menuBox.width / 2, menuBox.y + menuBox.height / 2)
      await expect(menu).toHaveAttribute("aria-expanded", "false")
      await expect(settings).toHaveAttribute("data-closing", "")
      await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden")
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    } else {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    }
    await expect(settings).not.toHaveAttribute("data-closing", "", { timeout: 1_000 })
    const { before, after } = await settings.evaluate((dialog) => ({
      before: JSON.parse(dialog.getAttribute("data-test-before-tap")!),
      after: JSON.parse(dialog.getAttribute("data-test-after-tap")!),
    }))
    expect(before.opacity).toBeGreaterThan(0)
    expect(before.opacity).toBeLessThan(1)
    expect(after.opacity).toBeGreaterThanOrEqual(before.opacity - 0.01)
    expect(after.opacity).toBeLessThan(1)
    expect(Math.abs(after.top - before.top)).toBeLessThan(1)
    if (mobile) expect(Math.abs(after.backdrop - before.backdrop)).toBeLessThan(0.01)
    await expect(settings).toHaveCSS("opacity", "1")
    await expect(settings.getByRole("radio", { name: "Highest demo value" })).toBeChecked()
    await expect(serial).not.toBeChecked()
    if (mobile) {
      expect(await settings.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(
        true,
      )
      await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden")
    }
    if (mobile) await close.tap()
    else await close.click()
    await expect(settings).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(page.locator("html")).toHaveCSS("overflow-y", "visible")
    expect(await page.evaluate(() => scrollY)).toBe(scroll)
  })
}

test("Market status chips accept their first tap before inventory and keep the list position", async ({
  page,
}) => {
  const manifest: Manifest = JSON.parse(readFileSync("dist/client/.vite/manifest.json", "utf8"))
  const chunk = "/" + manifest["src/edition/coin-grid.ts"].file
  let releaseControls!: () => void
  const controls = new Promise<void>((resolve) => {
    releaseControls = resolve
  })
  let releaseInventory!: () => void
  const inventory = new Promise<void>((resolve) => {
    releaseInventory = resolve
  })
  await page.route("**" + chunk, async (route) => {
    await controls
    await route.continue()
  })
  await page.route("**/api/v3/inventory?*", async (route) => {
    await inventory
    await route.fulfill({
      json: { index: { indexedAt: 1, pool: { availableSerials: [7, 29, 41] } } },
    })
  })
  await Promise.all([
    page.waitForRequest((request) => new URL(request.url()).pathname === chunk),
    page.goto("/market?lang=en", { waitUntil: "domcontentloaded" }),
  ])
  const pool = page.getByRole("button", { name: "In gacha", exact: true })
  const all = page.getByRole("button", { name: "All coins", exact: true })
  const drawn = page.getByRole("button", { name: "Drawn", exact: true })
  await expect(pool).toBeDisabled({ timeout: 1_000 })
  await expect(all).toBeDisabled()
  await expect(drawn).toBeDisabled()
  await expect(pool).toHaveAttribute("aria-pressed", "false")
  const inventoryRequested = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith("/api/v3/inventory"),
  )
  releaseControls()
  if ((page.viewportSize()?.width ?? 1440) <= 639) await pool.tap()
  else await pool.click()
  await expect(pool).toHaveAttribute("aria-pressed", "true")
  await expect(all).toHaveAttribute("aria-pressed", "false")
  await inventoryRequested
  const trigger = page.getByRole("button", { name: settingsName })
  await trigger.click()
  const settings = page.getByRole("dialog", { name: settingsName })
  await expect(settings.getByRole("button", { name: "Show 0 results" })).toBeVisible()
  const grid = page.locator(".market-catalog .prizes")
  const position = () =>
    grid.evaluate((list) => ({ scroll: scrollY, top: list.getBoundingClientRect().top }))
  const before = await position()
  releaseInventory()
  await expect(settings.getByRole("button", { name: "Show 3 results" })).toBeVisible()
  await expect(page.locator('.coin-filters [data-filter="pool"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(grid.locator(".prize:visible")).toHaveCount(3)
  expect(await position()).toEqual(before)
})

test("reduced motion opens and closes settings without displacement", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto("/market?lang=en")
  const trigger = page.getByRole("button", { name: settingsName })
  await trigger.click()
  const settings = page.getByRole("dialog", { name: settingsName })
  await expect(settings).toHaveCSS("transform", "none")
  await settings.getByRole("button", { name: "Close", exact: true }).click()
  await expect(settings).toBeHidden()
  await expect(trigger).toBeFocused()
})

test("real links navigate Gacha, Market, coin and Profile with Back and Forward", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.addEventListener("pagereveal", (event) => {
      if (event.viewTransition)
        void event.viewTransition.ready.then(
          () => document.documentElement.setAttribute("data-route-transition", "ready"),
          () => {},
        )
    })
  })
  await page.goto("/?lang=en")
  await recordedRoute(page, "Market")
  await expect(page).toHaveURL(/\/market\?lang=en$/)
  const supported = await page.evaluate(() => "onpagereveal" in window && "onpageswap" in window)
  if (supported)
    await expect(page.locator("html")).toHaveAttribute("data-route-transition", "ready")
  const coin = page.locator(".market-catalog .prize").first()
  const coinPath = (await coin.getAttribute("href"))!
  await coin.click()
  await expect(page).toHaveURL(new URL(coinPath, page.url()).href)
  await recordedRoute(page, "Profile")
  await expect(page).toHaveURL(/\/profile\?lang=en$/)
  await page.goBack({ waitUntil: "commit" })
  await expect(page).toHaveURL(new URL(coinPath, page.url()).href)
  await page.goForward({ waitUntil: "commit" })
  await expect(page).toHaveURL(/\/profile\?lang=en$/)
})
