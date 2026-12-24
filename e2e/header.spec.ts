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

const box = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => {
    const { left, right, top, bottom, width } = element.getBoundingClientRect()
    return { left, right, top, bottom, width }
  })

/** The open panel continues the header: no gap, no header line above it, full width on a phone. */
async function expectJoinedPanel(page: Page, width: number) {
  const [header, bar, button, panel, globe] = await Promise.all(
    [".site-header", ".bar", ".menu-trigger", "#site-menu-panel", ".menu-globe"].map((selector) =>
      box(page, selector),
    ),
  )
  expect(panel!.top).toBeCloseTo(header!.bottom - 1, 1)
  const locator = page.locator("#site-menu-panel")
  await expect(locator).toHaveCSS("border-top-width", "0px")
  await expect(locator).toHaveCSS("border-bottom-width", "1px")
  await expect(locator).toHaveCSS("border-radius", "0px")
  await expect(locator).toHaveCSS("box-shadow", "none")
  await expect(locator).toHaveCSS(
    "background-color",
    await page
      .locator(".site-header")
      .evaluate((element) => getComputedStyle(element).backgroundColor),
  )
  if (width < 768) {
    expect(panel).toMatchObject({ left: header!.left, right: header!.right })
    await expect(locator).toHaveCSS("border-left-width", "0px")
    await expect(locator).toHaveCSS("border-right-width", "0px")
    expect(globe!.left).toBeCloseTo(bar!.left, 1)
  } else {
    expect(panel!.width).toBe(240)
    expect(panel!.right).toBeCloseTo(button!.right, 1)
    await expect(locator).toHaveCSS("border-left-width", "1px")
    await expect(locator).toHaveCSS("border-right-width", "1px")
    expect(globe!.left - panel!.left).toBeCloseTo(17, 1)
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

/** The three lines of the menu button as drawn: where each centre sits and how far it is turned. */
const menuLines = (page: Page) =>
  page.locator(".menu-trigger span").evaluateAll((lines) =>
    lines.map((line) => {
      const { transform, opacity, width, height } = getComputedStyle(line)
      const matrix = new DOMMatrixReadOnly(transform === "none" ? undefined : transform)
      return {
        turn: Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI),
        y: matrix.f,
        opacity: Number(opacity),
        size: [parseFloat(width), parseFloat(height)],
      }
    }),
  )
const size = [20, 1.75]
const threeLines = [
  { turn: 0, y: -6, opacity: 1, size },
  { turn: 0, y: 0, opacity: 1, size },
  { turn: 0, y: 6, opacity: 1, size },
]
const cross = [
  { turn: 45, y: 0, opacity: 1, size },
  { turn: 0, y: 0, opacity: 0, size },
  { turn: -45, y: 0, opacity: 1, size },
]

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
  const globe = group.getByRole("img", { name: groupName, exact: true })
  const icon = (await globe.boundingBox())!
  expect(icon).toMatchObject({ width: 20, height: 20 })
  expect(icon.y - (await choices.first().boundingBox())!.y).toBeCloseTo(18, 1)
  const labels = await choices.evaluateAll((rows) =>
    rows.map((row) => {
      const label = document.createRange()
      label.selectNodeContents(row.lastChild!)
      return label.getBoundingClientRect().left
    }),
  )
  for (const [index, [tag]] of offered.entries()) {
    const row = choices.nth(index)
    await expect(row).toHaveAttribute("lang", tag)
    expect((await row.boundingBox())!.height).toBe(56)
    expect(labels[index]).toBeCloseTo(labels[0]!, 1)
    if (index === 0) continue
    // Later rows repeat the globe for the eye. Only the first one is announced.
    const repeated = row.locator("svg")
    await expect(repeated).toHaveAttribute("aria-hidden", "true")
    expect(await repeated.boundingBox()).toMatchObject({ x: icon.x, width: 20, height: 20 })
  }
  expect(labels[0]! - icon.x - icon.width).toBeCloseTo(12, 1)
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

for (const width of [390, 767, 768, 1440])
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
    expect(await menuLines(page)).toEqual(threeLines)
    // Half a pixel above the button's centre, so the lines are drawn as thick as lp's.
    const middle = await box(page, ".menu-trigger span:nth-child(2)")
    const button = await box(page, ".menu-trigger")
    expect((middle.top + middle.bottom - button.top - button.bottom) / 2).toBeCloseTo(-0.5, 2)
    await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")

    await trigger.click()
    await expect(panel).toHaveCSS("opacity", "1")
    await expect(panel).toHaveCSS("transform", "none")
    await expect.poll(() => menuLines(page)).toEqual(cross)
    await expect(trigger).toHaveAccessibleName("Menu")
    await expectJoinedPanel(page, width)
    for (const row of await panel.getByRole("menuitem").all())
      expect((await row.boundingBox())!.height).toBe(56)
    expect(await places()).toEqual(closed)

    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await expect.poll(() => menuLines(page)).toEqual(threeLines)
    expect(await places()).toEqual(closed)
  })

for (const reducedMotion of ["no-preference", "reduce"] as const)
  test(`the menu opens and closes in 200ms with motion set to ${reducedMotion}`, async ({
    page,
  }) => {
    const reduced = reducedMotion === "reduce"
    await page.emulateMedia({ reducedMotion })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/?lang=en")
    const trigger = page.locator(".menu-trigger")
    await expect(trigger).toBeEnabled()
    // Read the motion the browser started, and where each part begins, in the frame that follows the press.
    const press = () =>
      page.evaluate(async () => {
        const trigger = document.querySelector<HTMLElement>(".menu-trigger")!
        const panel = document.querySelector<HTMLElement>("#site-menu-panel")!
        trigger.click()
        await new Promise((resolve) => requestAnimationFrame(resolve))
        const read = (element: Element) =>
          element
            .getAnimations()
            .filter((motion) => motion instanceof CSSTransition)
            .filter((motion) => motion.transitionProperty !== "display")
            .map((motion) => {
              const { duration, easing } = motion.effect!.getTiming()
              const [from, to] = (motion.effect as KeyframeEffect).getKeyframes()
              const property = motion.transitionProperty as "opacity" | "transform"
              return [property, duration, easing, from![property], to![property]].join(" ")
            })
            .sort()
        return {
          panel: read(panel),
          lines: [...trigger.querySelectorAll("span")].map(read),
        }
      })
    const timing = "200 cubic-bezier(0.2, 0, 0, 1)"
    const opened = await press()
    expect(opened.panel).toEqual([
      `opacity ${timing} 0 1`,
      ...(reduced ? [] : [`transform ${timing} translateY(-4px) none`]),
    ])
    expect(opened.lines).toEqual([
      reduced ? [] : [`transform ${timing} translateY(-6px) rotate(45deg)`],
      [`opacity ${timing} 1 0`],
      reduced ? [] : [`transform ${timing} translateY(6px) rotate(-45deg)`],
    ])
    await expect(page.locator("#site-menu-panel")).toHaveCSS("opacity", "1")
    await expect.poll(() => menuLines(page)).toEqual(cross)

    const closed = await press()
    expect(closed.panel).toEqual([
      `opacity ${timing} 1 0`,
      ...(reduced ? [] : [`transform ${timing} none translateY(-4px)`]),
    ])
    expect(closed.lines[1]).toEqual([`opacity ${timing} 0 1`])
    await expect(page.locator("#site-menu-panel")).toBeHidden()
  })

test("on a low screen the panel stops above the tab bar and scrolls to the focused row", async ({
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
  await expect(panel).toHaveCSS("overscroll-behavior-y", "contain")
  const last = panel.getByRole("menuitem").last()
  await page.keyboard.press("End")
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport({ ratio: 1 })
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
