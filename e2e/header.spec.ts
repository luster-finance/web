import { expect, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { serve } from "./draw-chain"
import { openLanguageMenu } from "./site-menu"
import { test } from "./test"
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

async function expectRightControls(page: Page) {
  const [bar, brand, menu] = await Promise.all(
    [".bar", ".brand", ".menu-trigger"].map((selector) => box(page, selector)),
  )
  expect(brand!.left).toBeCloseTo(bar!.left, 0)
  expect(menu!.right).toBeCloseTo(bar!.right, 0)
  await expect(page.locator(".account > button")).toBeVisible()
  await expectNoOverlap(page)
  await page.locator(".menu-trigger").click({ trial: true })
  await page.locator(".account > button").click({ trial: true })
}

const box = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect()
    return { left, right, top, bottom }
  })

async function expectJoinedPanel(page: Page, width: number) {
  const [header, button, panel] = await Promise.all(
    [".site-header", ".menu-trigger", "#site-menu-panel"].map((selector) => box(page, selector)),
  )
  expect(panel!.top).toBeGreaterThanOrEqual(button!.bottom)
  expect(panel!.top).toBeLessThanOrEqual(header!.bottom)
  if (width < 768) {
    expect(panel).toMatchObject({ left: header!.left, right: header!.right })
  } else {
    expect(panel!.left).toBeGreaterThan(header!.left)
    expect(panel!.right).toBeCloseTo(button!.right, 1)
  }
  // Every point just inside the panel's top edge, across the header line, belongs to the panel.
  for (const x of [panel!.left + 2, (panel!.left + panel!.right) / 2, panel!.right - 2])
    expect(
      await page.evaluate(
        ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest("#site-menu-panel"),
        [x, header!.bottom - 0.5],
      ),
    ).toBe(true)
}

const menuStrokes = (page: Page) =>
  page.locator(".menu-trigger span").evaluateAll((lines) =>
    lines
      .filter((line) => Number(getComputedStyle(line).opacity) > 0)
      .map((line) => {
        const { transform } = getComputedStyle(line)
        const matrix = new DOMMatrixReadOnly(transform === "none" ? undefined : transform)
        return Math.sign(matrix.b)
      }),
  )

async function expectHeader(page: Page, width: number, locale: string) {
  const menu = page.locator(".menu-trigger")
  const nav = page.locator("#main-navigation")
  await expectNoOverlap(page)
  await expect(menu).toBeVisible()
  await openLanguageMenu(page)
  const panel = page.locator("#site-menu-panel")
  await expect(panel).toHaveCSS("transform", "none")
  await expectJoinedPanel(page, width)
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
  await expect(group.getByRole("img", { name: groupName, exact: true })).toHaveCount(1)
  for (const [index, [tag]] of offered.entries())
    await expect(choices.nth(index)).toHaveAttribute("lang", tag)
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
  for (const width of [639, 640, 767, 768, 820, 821, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expectRightControls(page)
  }
  await menu.click()
  await expect(page.getByRole("menuitem", { name: "日本語", exact: true })).toBeFocused({
    timeout: 3000,
  })
  await page.mouse.click(4, 24)
  await expect(menu).toHaveAttribute("aria-expanded", "false")
  await expect(menu).toBeFocused()
})

for (const width of [767, 768])
  test(`the open menu continues the header without moving the page at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/?lang=en")
    await page.evaluate(() => document.fonts.ready)
    const trigger = page.getByRole("button", { name: "Menu", exact: true })
    const panel = page.locator("#site-menu-panel")
    await expect(trigger).toBeEnabled()
    await expect(page.locator(".account .sign-in")).toBeEnabled()
    await expect(page.locator("#content .coin-filters")).toBeVisible()
    const places = () =>
      page.evaluate(() =>
        [
          ".site-header",
          ".bar",
          ".brand",
          "#main-navigation",
          ".account",
          ".menu-trigger",
          "#content",
          "#content h1",
        ].map((selector) => {
          const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect()
          return [selector, x, y, width, height]
        }),
      )
    const closed = await places()
    expect(await menuStrokes(page)).toEqual([0, 0, 0])

    await trigger.click()
    await expect(panel).toHaveCSS("opacity", "1")
    await expect(panel).toHaveCSS("transform", "none")
    await expect.poll(() => menuStrokes(page)).toEqual([1, -1])
    await expect(trigger).toHaveAccessibleName("Menu")
    await expectJoinedPanel(page, width)
    expect(await places()).toEqual(closed)

    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await expect.poll(() => menuStrokes(page)).toEqual([0, 0, 0])
    expect(await places()).toEqual(closed)
  })

for (const reducedMotion of ["no-preference", "reduce"] as const)
  test(`the menu respects ${reducedMotion} motion during opening and closing`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/?lang=en")
    const trigger = page.getByRole("button", { name: "Menu", exact: true })
    const panel = page.getByRole("menu", { name: "Menu", exact: true })
    await expect(trigger).toBeEnabled()
    const press = async () => {
      const properties = await trigger.evaluate(async (button) => {
        const menu = document.getElementById("site-menu-panel")!
        const trigger = button as HTMLButtonElement
        trigger.click()
        await new Promise((resolve) => requestAnimationFrame(resolve))
        return menu
          .getAnimations()
          .filter((motion) => motion instanceof CSSTransition)
          .map((motion) => motion.transitionProperty)
      })
      expect(properties).toContain("opacity")
      expect(properties.includes("transform")).toBe(reducedMotion === "no-preference")
    }
    await press()
    await expect(panel).toBeVisible()
    await expect(panel).toHaveCSS("opacity", "1")
    await expect(trigger).toHaveAttribute("aria-expanded", "true")
    await press()
    await expect(panel).toBeHidden()
    await expect(trigger).toHaveAttribute("aria-expanded", "false")
  })

test("on a low screen the panel stops above the tab bar and scrolls to the focused row", async ({
  browserName,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 240 })
  await page.goto("/?lang=en")
  const panel = page.locator("#site-menu-panel")
  await openLanguageMenu(page)
  await expect(panel).toHaveCSS("transform", "none")
  expect((await box(page, "#site-menu-panel")).bottom).toBeCloseTo(
    (await box(page, "#main-navigation")).top,
    0,
  )
  const last = panel.getByRole("menuitem").last()
  await page.keyboard.press("End")
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport({ ratio: 1 })
  // Playwright cannot send a wheel event in mobile WebKit.
  if (browserName === "chromium") {
    expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(
      true,
    )
    await panel.hover()
    await panel.evaluate((menu) => (menu.scrollTop = menu.scrollHeight))
    await page.mouse.wheel(0, 240)
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    expect(await page.evaluate(() => scrollY)).toBe(0)
  }
  const first = panel.getByRole("menuitem").first()
  await page.keyboard.press("Home")
  await expect(first).toBeInViewport({ ratio: 1 })

  // The panel keeps its scroll position while closed. Opening it again still shows the focused row.
  await page.keyboard.press("End")
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await page.keyboard.press("Enter")
  await expect(first).toBeFocused()
  await expect(first).toBeInViewport({ ratio: 1 })

  // So does ArrowDown on the button while the panel is open.
  await page.keyboard.press("End")
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.locator(".menu-trigger").press("ArrowDown")
  await expect(first).toBeFocused()
  await expect(first).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => scrollY)).toBe(0)
})

for (const width of [360, 390])
  for (const locale of ["en", "ja", "zh-CN", "ko"])
    test(`mobile header and languages fit at ${width}px in ${locale}`, async ({ page }) => {
      await injectWallet(page, Keypair.generate(), {
        beforeSign: () => {
          throw new Error("Signing is outside this test")
        },
      })
      // A connected wallet makes Gacha read its balance and the draw settings from the chain.
      await serve(page, undefined, { injectSigner: false })
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/?lang=${locale}&signer=injected`)
      await page.evaluate(() => document.fonts.ready)
      const signIn = page.locator(".account button")
      await expect(signIn).toBeVisible()
      await expectRightControls(page)
      await expectHeader(page, width, locale)

      await signIn.click()
      await expect(page.locator(".account-trigger")).toBeVisible()
      await expectRightControls(page)
      await expectHeader(page, width, locale)
    })

// The narrowest phone, and the first width past the max-width: 479px rules.
for (const width of [320, 480])
  test(`mobile header parts do not overlap at ${width}px in ja`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto("/?lang=ja")
    await page.evaluate(() => document.fonts.ready)
    await expect(page.locator(".account button")).toBeVisible()
    await expectNoOverlap(page)
  })
