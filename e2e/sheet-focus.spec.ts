import {
  expect,
  type Locator,
  type Page,
  type PlaywrightWorkerOptions,
  type TestInfo,
} from "@playwright/test"

import { markDocument } from "./same-document"
import { headerMenu, openLanguageMenu } from "./site-menu"
import { test } from "./test"

test.use({ hasTouch: true })

const trade = "/trade-demo?lang=en"
const tradeOpener = (page: Page) => page.getByRole("button", { name: "List for sale" })
const tradeSheet = (page: Page) => page.getByRole("dialog", { name: "List for sale" })
const closeButton = (sheet: Locator) => sheet.getByRole("button", { name: "Close", exact: true })
const reviewURL = process.env.DESIGN_REVIEW_URL

function focusState(opener: Locator) {
  return opener.evaluate((element) => {
    const active = document.activeElement
    const style = getComputedStyle(element)
    return {
      active: active?.tagName,
      activeClass: active?.getAttribute("class"),
      focused: active === element,
      visible: element.matches(":focus-visible"),
      outlineColor: style.outlineColor,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      boxShadow: style.boxShadow,
    }
  })
}

async function tabTo(page: Page, target: Locator, key: "Tab" | "Alt+Tab" = "Tab") {
  for (let index = 0; index < 32; index++) {
    if (await target.evaluate((element) => document.activeElement === element)) return
    await page.keyboard.press(key)
  }
  await expect(target).toBeFocused()
}

async function expectTradeTabOrder(page: Page, trigger: Locator) {
  await page.keyboard.press("Tab")
  const next = page
    .locator(":focus")
    .and(
      page
        .getByRole("link", { name: "Devnet profile", exact: true })
        .or(page.getByRole("button", { name: "Reset demo", exact: true })),
    )
  await expect(next).toBeFocused()
  const nextName = await next.innerText()
  await page.keyboard.press("Shift+Tab")
  await expect(trigger).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(page.getByRole("combobox", { name: "Demo participant" })).toBeFocused()
  return nextName
}

async function open(page: Page, trigger: Locator, input: "keyboard" | "mouse" | "touch") {
  if (input === "keyboard") {
    await tabTo(page, trigger)
    await page.keyboard.press("Enter")
  } else if (input === "mouse") await trigger.click()
  else await trigger.tap()
}

type SheetFrame = {
  ms: number
  /** The time by which this frame's transitions are drawn. */
  clock: number
  opacity: number | null
  offset: number
  backdrop: number
  layers: { name: string | null; opacity: number; color: string; closing: boolean }[]
}

/** Where between 0 and 1 the rising `curve` reaches `value`. */
function solve(curve: (at: number) => number, value: number) {
  let low = 0
  let high = 1
  for (let i = 0; i < 30; i++) {
    const at = (low + high) / 2
    if (curve(at) < value) low = at
    else high = at
  }
  return low
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const bezier = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3
  return (x: number) =>
    x >= 1
      ? 1
      : bezier(
          solve((t) => bezier(t, x1, x2), x),
          y1,
          y2,
        )
}

// --ease-out and --ease-drawer in src/style.css.
const easeOut = cubicBezier(0.23, 1, 0.32, 1)
const easeDrawer = cubicBezier(0.32, 0.72, 0, 1)

// The phone sheet leaves in 300 ms.
const exitProgress = (ms: number) => easeDrawer(ms / 300)

// WebKit can go 100 ms without painting, so no frame is required at a fixed time. Until the motion ends, every painted
// frame must show the sheet, opaque and where the curve puts it, within one 17 ms frame. The motion may start as late as
// the first frame after the press.
function expectDrawerExit(frames: SheetFrame[], height: number) {
  const gone = frames.find(({ ms, opacity }) => opacity === null && ms < 300 - 17)
  expect(gone?.ms, "ms after the press when the sheet was gone, before its motion ended").toBe(
    undefined,
  )
  const painted = frames.filter(({ ms, opacity }) => opacity !== null && ms < 300)
  const telling = painted.filter(({ ms }) => exitProgress(ms) > 0.05 && exitProgress(ms) < 0.98)
  expect(telling.length, "painted frames while the sheet moves; too few to judge").toBeGreaterThan(
    2,
  )
  for (const { ms, opacity, offset } of painted) {
    const at = `${Math.round(ms)}ms after the press`
    expect(opacity, `sheet opacity ${at}`).toBe(1)
    const moved = offset / height
    expect(moved, `sheet displacement ${at}`).toBeGreaterThanOrEqual(
      exitProgress(ms - frames[0].ms - 17) - 0.001,
    )
    expect(moved, `sheet displacement ${at}`).toBeLessThanOrEqual(exitProgress(ms + 17) + 0.001)
  }
}

// Records every painted frame from the press on, for 350 ms or until no sheet is left open.
async function recordSheetExit(action: Locator, until: number | "closed" = 350) {
  const capture = await action.evaluateHandle((control, until) => {
    const panel = control.closest("dialog")!
    return {
      frames: new Promise<SheetFrame[]>((resolve) => {
        control.addEventListener(
          "click",
          () => {
            const started = performance.now()
            const frames: SheetFrame[] = []
            const sample = () => {
              const ms = performance.now() - started
              const style = panel.open ? getComputedStyle(panel) : null
              const transform = style?.transform
              const offset =
                !transform || transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42
              const layers = Array.from(
                document.querySelectorAll("dialog.sheet:modal"),
                (sheet) => {
                  const backdrop = getComputedStyle(sheet, "::backdrop")
                  return {
                    name: sheet.getAttribute("aria-label"),
                    opacity: Number(backdrop.opacity),
                    color: backdrop.backgroundColor,
                    closing: sheet.hasAttribute("data-closing"),
                  }
                },
              )
              const transmittedLight = layers.reduce((light, layer) => {
                const alpha = layer.color.match(/^rgba\([\d., ]+,\s*([\d.]+)\)$/)?.[1]
                return light * (1 - Number(alpha ?? 1) * layer.opacity)
              }, 1)
              frames.push({
                ms,
                clock: Number(document.timeline.currentTime),
                opacity: style ? Number(style.opacity) : null,
                offset,
                backdrop: 1 - transmittedLight,
                layers,
              })
              if (until === "closed" ? !layers.length : ms >= until) resolve(frames)
              else requestAnimationFrame(sample)
            }
            requestAnimationFrame(sample)
          },
          { once: true },
        )
      }),
    }
  }, until)
  return async () => {
    try {
      return await capture.evaluate(({ frames }) => frames)
    } finally {
      await capture.dispose()
    }
  }
}

// Every transition from here on runs at a quarter of its speed, so a runner that paints rarely still shows enough frames.
// Reduced motion takes a tenth: its 100 ms exit at a quarter lasts 400 ms, and WebKit has gone 300 ms without painting.
async function slowTransitions(page: Page, fixedRate?: number) {
  await page.evaluate((fixedRate) => {
    const rate = fixedRate ?? (matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.1 : 0.25)
    const slow = () => {
      for (const motion of document.getAnimations())
        if (motion instanceof CSSTransition) motion.playbackRate = rate
    }
    document.addEventListener("transitionrun", slow)
    // WebKit can stand still for half a second after a press, and the motions run on at full speed until their event
    // comes. These listeners follow the page's own, so what a press starts is slow from its first moment.
    for (const type of ["click", "keydown"]) window.addEventListener(type, slow)
    // A sheet that opens later, once an answer has come, is slow from its first moment too.
    new MutationObserver(slow).observe(document, { subtree: true, attributeFilter: ["open"] })
  }, fixedRate)
}

// A placeholder's pulse never finishes. It is cancelled when what it stood for arrives.
const settled = (sheet: Locator) =>
  sheet.evaluate((element) =>
    Promise.allSettled(element.getAnimations({ subtree: true }).map((motion) => motion.finished)),
  )

/** A finished draw whose wallet cannot pay for another. The balance that Draw again asks for waits for `answerBalance`. */
async function openResultWithoutSol(page: Page) {
  const balance = Promise.withResolvers<void>()
  let pressed = false
  // The fixture's wallet can pay, so its answer is changed.
  await page.route("**/api/design-rpc?*", async (route) => {
    const request = route.request()
    const { id, method } = request.postDataJSON()
    if (!pressed || method !== "getBalance")
      return route.continue({ url: request.url().replace(/lamports=\d+/, "lamports=0") })
    await balance.promise
    // Answered here: on its way to the Worker and back, an answer can arrive after the result has closed.
    await route.fulfill({
      json: { jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: 0 } },
    })
  })
  await page.goto(new URL("/?review=result&lang=en", reviewURL).href)
  const result = page.locator("dialog.sheet:modal")
  const again = result.getByRole("button", { name: "Draw again", exact: true })
  await expect(again).toBeVisible()
  await settled(result)
  pressed = true
  return {
    again,
    name: (await result.getAttribute("aria-label"))!,
    answerBalance: () => balance.resolve(),
  }
}

/**
 * Judges a move to Add SOL that starts while the page is already clearing: from there the page darkens to 0.45, never
 * past it, and never faster than under a sheet that opens as usual. The backdrop's `exit` and `opening` last that many
 * milliseconds and run at `rate` of their speed.
 */
async function expectShadeReturns(
  info: TestInfo,
  frames: SheetFrame[],
  from: string,
  { rate, exit, opening }: { rate: number; exit: number; opening: number },
) {
  await info.attach("result-add-sol-shade", {
    body: JSON.stringify(frames),
    contentType: "application/json",
  })
  const opened = frames.findIndex(({ layers }) => layers.length === 2)
  expect(opened, `the frame where Add SOL opens over ${from}`).toBeGreaterThan(0)
  const before = frames[opened - 1]!
  expect(before.layers.map(({ name }) => name)).toEqual([from])
  expect(before.backdrop, "darkness when Add SOL opens").toBeLessThan(0.4)
  expect(before.backdrop, "darkness when Add SOL opens").toBeGreaterThan(0)
  // An opening that starts part of the way in takes that much less time. The fades' own clock leaves out late frames.
  const start = before.backdrop
  const usual = (part: number) => start + (0.45 - start) * easeOut(part)
  const lasts = opening * (1 - start / 0.45)
  const first = frames[opened]!
  const firstPart = solve(usual, first.backdrop)
  for (const [i, { ms, clock, backdrop, layers }] of frames.entries()) {
    const at = `${Math.round(ms)}ms after the press: ${JSON.stringify(layers)}`
    expect(backdrop, `darkness ${at}`).toBeLessThanOrEqual(0.47)
    if (i < opened) continue
    const last = frames[i - 1]!
    // The first frame may still belong to the exit, whose steepest moment passes 4.4 times faster than the average.
    const exited = 0.45 * 4.4 * (rate / exit) * (ms - last.ms + 17)
    expect(backdrop, `darkness ${at}`).toBeGreaterThanOrEqual(
      last.backdrop - (i === opened ? exited : 0.001),
    )
    const part =
      i === opened
        ? ((clock - before.clock) * rate) / lasts
        : firstPart + ((clock - first.clock) * rate) / lasts
    expect(backdrop, `darkness of a usual opening ${at}`).toBeLessThanOrEqual(usual(part) + 0.01)
    const next = layers.length === 2 ? layers.find(({ closing }) => !closing) : undefined
    if (next) expect(next.opacity, `shade over the leaving sheet ${at}`).toBe(0)
  }
  const returning = frames.slice(opened).filter(({ backdrop }) => backdrop < 0.43)
  expect(
    returning.length,
    "painted frames while the page darkens; too few to judge",
  ).toBeGreaterThan(2)
  const end = frames.at(-1)!
  expect(end.layers).toHaveLength(1)
  expect(end.backdrop, "darkness once the result is gone").toBeGreaterThanOrEqual(0.43)
}

async function pauseSheetExit(panel: Locator) {
  const exit = await panel.evaluateHandle((element) => ({
    element,
    paused: new Promise<Animation[]>((resolve) => {
      const observer = new MutationObserver(() => {
        observer.disconnect()
        const transitions = element.getAnimations()
        for (const transition of transitions) transition.pause()
        resolve(transitions)
      })
      observer.observe(element, { attributes: true, attributeFilter: ["data-closing"] })
    }),
  }))
  return {
    async wait() {
      expect(await exit.evaluate(async ({ paused }) => (await paused).length)).toBeGreaterThan(0)
    },
    async resume() {
      await exit.evaluate(async ({ paused }) => {
        for (const transition of await paused)
          if (transition.playState === "paused") transition.play()
      })
      await exit.dispose()
    },
    /** Ends the exit now, the backdrop's too, and gives the page time to take the sheet away. */
    async finish() {
      await exit.evaluate(async ({ element, paused }) => {
        await paused
        for (const motion of element.getAnimations({ subtree: true })) motion.finish()
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50)))
      })
      await exit.dispose()
    },
  }
}

async function tabInside(page: Page, dialog: Locator, key: "Tab" | "Shift+Tab") {
  for (let press = 0; press < 4; press++) {
    await page.keyboard.press(key)
    const focus = await dialog.evaluate((element) => {
      const active = document.activeElement
      if (active === element || active === document.body) return "boundary"
      if (!element.contains(active)) return "background"
      return active?.matches("button, a[href], input, select, textarea, summary, [tabindex]")
        ? "control"
        : "boundary"
    })
    expect(focus, `${key} must keep background controls inert`).not.toBe("background")
    if (focus === "control") return
  }
  throw new Error(`${key} did not reach a control inside the dialog`)
}

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 })
})

for (const [from, to] of [
  ["keyboard", "mouse"],
  ["keyboard", "touch"],
  ["mouse", "mouse"],
  ["touch", "touch"],
  ["keyboard", "mouse backdrop"],
  ["keyboard", "touch backdrop"],
  ["mouse", "Escape"],
  ["touch", "Escape"],
  ["keyboard", "Enter"],
  ["keyboard", "Space"],
] as const) {
  test(`trade sheet returns focus for ${from} → ${to}`, async ({ page, browserName }, info) => {
    await page.goto(trade)
    const trigger = tradeOpener(page)
    const dialog = tradeSheet(page)
    await expect(trigger).toBeEnabled()
    await open(page, trigger, from)
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAccessibleName("List for sale")
    expect(await dialog.evaluate((element) => element.matches(":modal"))).toBe(true)
    const close = closeButton(dialog)
    await expect(close).toBeVisible()

    if (to === "mouse") await close.click()
    else if (to === "touch") await close.tap()
    else if (to === "mouse backdrop") await page.mouse.click(8, 8)
    else if (to === "touch backdrop") await page.touchscreen.tap(8, 8)
    else if (to === "Escape") await page.keyboard.press(to)
    else {
      await tabTo(page, close)
      await page.keyboard.press(to)
    }
    await expect(dialog).toBeHidden()
    const state = await focusState(trigger)
    await info.attach("focus-after-close", {
      body: JSON.stringify(state),
      contentType: "application/json",
    })
    if (from === "keyboard" && to === "mouse") {
      await page.mouse.move(8, 8)
      await info.attach("keyboard-open-mouse-close", {
        body: await page.screenshot({ scale: "css" }),
        contentType: "image/png",
      })
    }
    if (to === "Escape" || to === "Enter" || to === "Space") {
      expect(state).toMatchObject({
        focused: true,
        visible: true,
        outlineColor: "rgb(168, 130, 58)",
        outlineStyle: "solid",
        outlineWidth: "2px",
        outlineOffset: "5px",
        boxShadow: "none",
      })
      const nextName = await expectTradeTabOrder(page, trigger)
      if (process.env.CI && browserName === "webkit") {
        console.log(
          `[${info.project.name}] ${from} → ${to}: List for sale → ${nextName} → List for sale → Demo participant`,
        )
      }
    } else {
      expect(state).toMatchObject({ visible: false, outlineStyle: "none", boxShadow: "none" })
    }
  })
}

for (const input of ["mouse", "touch", "Enter", "Space"] as const) {
  test(`trade purchase returns focus for keyboard → ${input}`, async ({ page }, info) => {
    await page.goto(trade)
    await expect(tradeOpener(page)).toBeEnabled()
    await tradeOpener(page).click()
    const listing = tradeSheet(page)
    await listing.getByRole("button", { name: "Confirm listing" }).click()
    await expect(listing).toBeHidden()
    await page.getByRole("button", { name: "Switch to buyer" }).click()

    const buy = page.getByRole("button", { name: "Buy now", exact: true })
    await tabTo(page, buy)
    const trigger = await buy.elementHandle()
    await page.keyboard.press("Enter")
    const dialog = page.getByRole("dialog", { name: "Buy now" })
    const confirm = dialog.getByRole("button", { name: "Confirm purchase" })
    await expect(confirm).toBeEnabled()
    if (input === "mouse") await confirm.click()
    else if (input === "touch") await confirm.tap()
    else {
      await tabTo(page, confirm)
      if (input === "Enter") {
        await expect(dialog).toHaveCSS("transform", "none")
        const exit = await pauseSheetExit(dialog)
        await page.keyboard.down(input)
        await exit.wait()
        await page.keyboard.down(input)
        await page.keyboard.up(input)
        await exit.resume()
      } else await page.keyboard.press(input)
    }
    await expect(page.locator("dialog[open]")).toHaveCount(0)

    const relist = tradeOpener(page)
    await expect(relist).toBeEnabled()
    expect(await relist.evaluate((element, original) => element === original, trigger)).toBe(true)
    const facts = page.locator(".demo-facts")
    await expect(facts.locator("strong").first()).toHaveText("Noor")
    await expect(facts).not.toContainText("Asking price")
    const history = page.locator(".demo-history li")
    await expect(history).toHaveCount(3)
    await expect(history.first()).toContainText("Mira → Noor")
    await expect(history.first()).toContainText("0.375 demo SOL")

    const state = await focusState(relist)
    await info.attach("focus-after-purchase", {
      body: JSON.stringify(state),
      contentType: "application/json",
    })
    if (input === "mouse" || input === "touch") {
      await page.mouse.move(8, 8)
      await info.attach("keyboard-open-pointer-purchase", {
        body: await page.screenshot({ scale: "css" }),
        contentType: "image/png",
      })
      expect(state).toMatchObject({ visible: false, outlineStyle: "none", boxShadow: "none" })
    } else {
      expect(state).toMatchObject({
        focused: true,
        visible: true,
        outlineColor: "rgb(168, 130, 58)",
        outlineStyle: "solid",
        outlineWidth: "2px",
        outlineOffset: "5px",
        boxShadow: "none",
      })
      await expectTradeTabOrder(page, relist)
    }
  })
}

test("trade listing preserves native validation and implicit Enter submission", async ({
  page,
}) => {
  await page.goto(trade)
  await open(page, tradeOpener(page), "keyboard")
  const listing = tradeSheet(page)
  const price = listing.getByRole("textbox")
  await price.fill("0")
  const confirm = listing.getByRole("button", { name: "Confirm listing" })
  await expect(confirm).toBeDisabled()
  await price.press("Enter")
  await expect(listing).toBeVisible()

  await price.fill("0.375")
  await price.evaluate((element: HTMLInputElement) => element.setCustomValidity("Invalid price"))
  await confirm.click()
  await expect(listing).toBeVisible()
  await expect(price).toBeFocused()
  await price.evaluate((element: HTMLInputElement) => element.setCustomValidity(""))
  await price.press("Enter")
  await expect(listing).toBeHidden()
  await expect(page.getByRole("button", { name: "Switch to buyer" })).toBeVisible()
  await expect(page.locator(".demo-facts")).toContainText("Asking price")
})

for (const input of ["mouse", "touch"] as const) {
  test(`recent-pull coin returns to the pressed coin after ${input} → Escape`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    const now = Math.floor(Date.now() / 1000)
    await page.route("**/api/v3/events?**", (route) =>
      route.fulfill({
        json: {
          items: [
            { kind: "settle", ok: true, serials: [62], signature: "e2e-pull-62", blockTime: now },
          ],
          pages: 1,
        },
      }),
    )
    await page.goto("/?lang=en")
    const trigger = page.getByRole("button", { name: /Wrenford Dragon Rider/ })
    const dialog = page.getByRole("dialog", { name: "Wrenford Dragon Rider" })
    await expect(trigger).toBeVisible()
    await trigger.scrollIntoViewIfNeeded()
    const scroll = await page.evaluate(() => window.scrollY)
    await open(page, trigger, input)
    await expect(dialog).toBeVisible()
    await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden")
    // Inventory can add a Draw now control to the dialog after first paint.
    await expect(dialog.locator(".chip-status .sk")).toHaveCount(0)
    const close = closeButton(dialog)
    await expect(close).toBeFocused()
    await tabInside(page, dialog, "Shift+Tab")
    await expect(close).not.toBeFocused()
    await tabInside(page, dialog, "Tab")
    await expect(close).toBeFocused()
    await tabInside(page, dialog, "Tab")
    await expect(close).not.toBeFocused()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll)
    expect(await focusState(trigger)).toMatchObject({
      focused: true,
      visible: true,
      outlineStyle: "solid",
    })
  })
}

test("a direct legacy coin link leaves the page without an opener ring", async ({ page }) => {
  await page.goto("/market?lang=en")
  await expect(page.getByRole("heading", { name: "Market", exact: true })).toBeVisible()
  await page.goto("/?coin=62&lang=en")
  const coin = page.getByRole("dialog", { name: "Wrenford Dragon Rider" })
  const draw = page.locator("#m-action").getByRole("button", { name: "Draw now" })
  await expect(coin).toBeVisible()
  expect(await focusState(draw)).toMatchObject({
    focused: false,
    visible: false,
    outlineStyle: "none",
  })
  await page.keyboard.press("Escape")
  await expect(coin).toBeHidden()
  expect(await focusState(draw)).toMatchObject({
    focused: false,
    visible: false,
    outlineStyle: "none",
  })
  await page.goBack()
  await expect(page).toHaveURL(/\/market\?lang=en$/)
  await expect(page.getByRole("heading", { name: "Market", exact: true })).toBeVisible()
})

test("Back closes the open menu", async ({ page }) => {
  await page.goto("/market?lang=en")
  await page.locator("#content:not([data-pending]) .market-catalog a.prize").first().click()
  await expect(page).toHaveURL(/\/coins\/\d+\?lang=en$/)
  const trigger = page.locator(".menu-trigger")
  await trigger.click()
  await expect(page.getByRole("menuitem", { name: /^Docs/ })).toBeFocused()
  await page.goBack()
  await expect(page).toHaveURL("/market?lang=en")
  await expect(page.locator("#content .market-catalog")).toBeVisible()
  await expect(trigger).toHaveAttribute("aria-expanded", "false", { timeout: 5000 })
  await expect(page.getByRole("menu", { name: "Menu", exact: true })).toBeHidden()
  await expect(page.locator("#content")).toBeFocused()
})

test("a menu opened in the frame a page arrives keeps focus", async ({ page }) => {
  await page.goto("/market?lang=en")
  await expect(page.locator(".menu-trigger")).toBeEnabled()
  await page.waitForLoadState("networkidle")
  // The press lands in the first frame after the page's commit, ahead of the callbacks the page asked that frame for.
  // Input from outside cannot be aimed there.
  const pressed = page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let arrived = false
        document.addEventListener("luster-route", () => (arrived = true), { once: true })
        const frame = () => {
          if (!arrived) return requestAnimationFrame(frame)
          document.querySelector<HTMLElement>(".menu-trigger")!.click()
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }
        requestAnimationFrame(frame)
      }),
  )
  await page.locator("#content:not([data-pending]) .market-catalog a.prize").first().click()
  await pressed
  await expect(page).toHaveURL(/\/coins\/\d+\?lang=en$/)
  await expect(page.getByRole("menuitem", { name: /^Docs/ })).toBeFocused()
})

for (const pointer of ["mouse", "touch"] as const) {
  test(`mobile Sort & filter can swipe closed with ${pointer} after keyboard opening`, async ({
    page,
    isMobile,
    browserName,
  }, info) => {
    test.skip(!isMobile, "Desktop Sort & filter is a popover with no swipe dismissal")
    test.skip(
      pointer === "touch" && browserName !== "chromium",
      "Trusted touch swipes use Chromium CDP",
    )
    await page.goto("/market?lang=en")
    const trigger = page.getByRole("button", { name: "Sort & filter" })
    const dialog = page.getByRole("dialog", { name: "Sort & filter" })
    await expect(trigger).toBeEnabled()
    await open(page, trigger, "keyboard")
    await expect(dialog).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)")
    const heading = (await dialog.getByRole("heading").boundingBox())!
    const x = heading.x + 40
    const y = heading.y + heading.height / 2
    if (pointer === "touch") {
      const client = await page.context().newCDPSession(page)
      try {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y }],
        })
        for (let step = 1; step <= 5; step++) {
          await client.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x, y: y + step * 44 }],
          })
        }
        await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      } finally {
        await client.detach()
      }
    } else {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y + 220, { steps: 5 })
      await page.mouse.up()
    }
    await expect(dialog).toBeHidden()
    const state = await focusState(trigger)
    await info.attach("focus-after-swipe", {
      body: JSON.stringify(state),
      contentType: "application/json",
    })
    expect(state).toMatchObject({ visible: false, outlineStyle: "none", boxShadow: "none" })
  })
}

test("a design review direct result closes without giving focus to Draw now", async ({ page }) => {
  test.skip(!reviewURL, "Requires the isolated design-review Worker")
  await page.goto(new URL("/?review=result&lang=en", reviewURL).href)
  const dialog = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
  const draw = page.locator("#m-action").getByRole("button", { name: "Draw now" })
  await expect(dialog).toBeVisible()
  expect(await focusState(draw)).toMatchObject({
    focused: false,
    visible: false,
    outlineStyle: "none",
  })
  await closeButton(dialog).click()
  await expect(dialog).toBeHidden()
  expect(await focusState(draw)).toMatchObject({
    focused: false,
    visible: false,
    outlineStyle: "none",
  })
  await page.keyboard.press("Tab")
  expect(await page.evaluate(() => document.activeElement?.matches("a, button, summary"))).toBe(
    true,
  )
})

for (const dismissal of ["Escape", "pointer"] as const) {
  test(`design review draw returns to Draw now after ${dismissal}`, async ({ page, isMobile }) => {
    test.skip(!reviewURL, "Requires the isolated design-review Worker")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto(new URL("/?review=pack-common&lang=en", reviewURL).href)
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    const draw = page.locator("#m-action").getByRole("button", { name: "Draw now" })
    await pack.getByRole("button", { name: "Open the pack", exact: true }).press("Enter")
    const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
    await expect(result.getByRole("heading")).toBeFocused()
    const close = closeButton(result)
    await expect(close).toBeEnabled()
    if (dismissal === "Escape") await page.keyboard.press("Escape")
    else if (isMobile) await close.tap()
    else await close.click()
    await expect(result).toBeHidden()
    expect(await focusState(draw)).toMatchObject({
      focused: true,
      visible: dismissal === "Escape",
      outlineStyle: dismissal === "Escape" ? "solid" : "none",
    })
  })
}

for (const opener of ["Account", "Menu"] as const) {
  for (const input of ["press", "Enter", "ArrowDown"] as const) {
    test(`design review ${opener} opened by ${input} takes the menu's focus back`, async ({
      page,
      isMobile,
    }) => {
      test.skip(!reviewURL, "Requires the design-review Worker")
      await page.goto(new URL("/?review=signed-in&lang=en", reviewURL).href)
      const trigger = page.getByRole("button", { name: opener, exact: true })
      const other = page.getByRole("button", {
        name: opener === "Menu" ? "Account" : "Menu",
        exact: true,
      })
      const menu = headerMenu(page)
      const firstItem = (name: typeof opener) =>
        menu.getByRole("menuitem", {
          name: name === "Menu" && !isMobile ? /^Docs/ : /^Copy address$/,
        })
      const keys = input !== "press"
      const press = (control: Locator) => (isMobile ? control.tap() : control.click())
      await expect(trigger).toBeEnabled()
      if (keys) {
        await tabTo(page, trigger)
        await page.keyboard.press(input)
      } else await press(trigger)
      await expect(menu).toBeVisible()
      await expect(trigger).toHaveAttribute("aria-expanded", "true")
      await expect(other).toHaveAttribute("aria-expanded", String(isMobile))
      expect(await focusState(firstItem(opener))).toMatchObject({ focused: true, visible: keys })
      await page.keyboard.press("Escape")
      await expect(menu).toHaveCount(0)
      expect(await focusState(trigger)).toMatchObject({ focused: true, visible: true })

      await press(trigger)
      await expect(menu).toBeVisible()
      await press(trigger)
      await expect(menu).toHaveCount(0)
      expect(await focusState(trigger)).toMatchObject({ visible: false })

      await press(trigger)
      await press(other)
      await expect(trigger).toHaveAttribute("aria-expanded", "false")
      if (isMobile) {
        await expect(menu).toHaveCount(0)
        expect(await focusState(other)).toMatchObject({ visible: false })
      } else {
        await expect(menu).toHaveCount(1)
        await expect(firstItem(opener === "Menu" ? "Account" : "Menu")).toBeFocused()
      }
    })
  }
}

test("design review the menu returns focus after language change and sign-out", async ({
  page,
}) => {
  test.skip(!reviewURL, "Requires the design-review Worker")
  await page.goto(new URL("/?review=signed-in&lang=en", reviewURL).href)
  await openLanguageMenu(page)
  await page.getByRole("menuitem", { name: "日本語", exact: true }).click()
  await expect(page.locator("html")).toHaveAttribute("lang", "ja")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "メニュー", exact: true })).toBeFocused()

  await page.locator(".account-trigger").click()
  await page.getByRole("menuitem", { name: "サインアウト", exact: true }).click()
  await expect(page.locator(".account-trigger")).toHaveCount(0)
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(page.locator(".account .sign-in")).toBeFocused()
})

for (const [change, event] of [
  ["signs out", "design-review:sign-out"],
  ["changes wallets", "design-review:switch-wallet"],
] as const)
  test(`design review an open menu keeps nothing of the wallet before when the visitor ${change} elsewhere`, async ({
    page,
    isMobile,
  }) => {
    test.skip(!reviewURL, "Requires the design-review Worker")
    const leaves = change === "signs out"
    await page.goto(new URL(`/?review=${leaves ? "funded" : "result"}&lang=en`, reviewURL).href)
    if (!leaves) await closeButton(page.locator("dialog.sheet:modal")).click()
    await expect(page.locator("dialog:modal")).toHaveCount(0)
    const panel = page.locator("#site-menu-panel")
    const identity = panel.locator("#menu-account .data").first()
    await page.locator(".account-trigger").click()
    await expect(panel).toContainText("0.4200 SOL")
    const address = await identity.innerText()
    // The next wallet's balance stays unanswered, so nothing hides one that was left behind.
    await page.route("**/api/design-rpc?*", () => {})

    await page.evaluate((event) => document.dispatchEvent(new Event(event)), event)
    if (leaves) {
      await expect(panel.getByRole("menuitem", { name: "Sign out" })).toHaveCount(0)
      await expect(panel.locator("#menu-account")).toBeEmpty()
      if (isMobile) await expect(panel.getByRole("menuitem", { name: /^Docs/ })).toBeFocused()
      else await expect(page.locator(".account > button")).toBeFocused()
    } else {
      await expect(identity).not.toHaveText(address)
      await expect(panel.getByRole("menuitem", { name: "Copy address" })).toBeFocused()
    }
    expect(await panel.textContent()).not.toContain(address)
    expect(await panel.textContent()).not.toContain("0.4200 SOL")
    await page.keyboard.press("Escape")
    await expect(page.locator(".account > button")).toBeFocused()
  })

for (const preference of ["no-preference", "reduce"] as const) {
  // Draw again closes the result first and then asks for the balance, so the page is already clearing when Add SOL opens.
  test(`design review a quick balance check brings the shade back with ${preference} motion`, async ({
    page,
    isMobile,
  }, info) => {
    test.skip(!reviewURL, "Requires a design-review Worker")
    await page.emulateMedia({ reducedMotion: preference })
    const { again, name, answerBalance } = await openResultWithoutSol(page)
    const reduced = preference === "reduce"
    // WebKit stands still for up to 2 s in all as Add SOL opens on a wide screen, and paints only a few frames of the
    // 100 ms return of reduced motion on a phone.
    const rate = isMobile && !reduced ? 0.25 : 0.05
    await slowTransitions(page, rate)
    const read = await recordSheetExit(again, rate === 0.25 ? 3500 : 9000)
    // About 100 ms into the exit, or halfway through the 100 ms one of reduced motion. The page itself looks at every
    // frame: a question from outside can come after the exit. Once the result is gone it is too late, and the frames say so.
    const leaving = page.evaluate(
      (ms) =>
        new Promise<void>((resolve) => {
          let seen = false
          const look = () => {
            const sheet = document.querySelector("dialog.sheet[data-closing]")
            if (seen && !sheet) return resolve()
            seen = !!sheet
            if (sheet?.getAnimations().some(({ currentTime }) => Number(currentTime) >= ms))
              return resolve()
            requestAnimationFrame(look)
          }
          look()
        }),
      reduced ? 50 : 100,
    )
    if (isMobile) await again.tap()
    else await again.click()
    await leaving
    answerBalance()
    const frames = await read()
    await expectShadeReturns(info, frames, name, {
      rate,
      exit: reduced ? 100 : isMobile ? 300 : 200,
      opening: reduced ? 150 : 300,
    })
    await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toBeVisible()
    await expect(page.locator("dialog:modal")).toHaveCount(1)
  })

  test(`design review a slow balance check shows on the panel before Add SOL opens with ${preference} motion`, async ({
    page,
    isMobile,
  }) => {
    test.skip(!reviewURL, "Requires a design-review Worker")
    await page.emulateMedia({ reducedMotion: preference })
    const { again, answerBalance } = await openResultWithoutSol(page)
    if (isMobile) await again.tap()
    else await again.click()
    await expect(page.locator("dialog:modal")).toHaveCount(0)
    const draw = page.locator("#m-action button")
    await expect(page.locator("#m-action")).toHaveAttribute("data-purchase-step", "preparing")
    await expect(draw).toBeInViewport({ ratio: 1 })
    answerBalance()
    await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toBeVisible()
    await expect(page.locator("dialog:modal")).toHaveCount(1)
  })
}

for (const opener of ["Account", "Menu"] as const)
  test(`design review Add SOL from ${opener} returns desktop keyboard focus to its row and otherwise to the opener`, async ({
    page,
    isMobile,
  }) => {
    test.skip(!reviewURL, "Requires the design-review Worker")
    test.skip(opener === "Menu" && !isMobile, "The desktop site menu has no Add SOL entry")
    await page.goto(new URL("/?review=signed-in&lang=en", reviewURL).href)
    const trigger = page.getByRole("button", { name: opener, exact: true })
    const menu = headerMenu(page)
    const add = menu.getByRole("menuitem", { name: "Add SOL", exact: true })
    const deposit = page.getByRole("dialog", { name: "Add SOL", exact: true })
    for (const input of ["keyboard", isMobile ? "touch" : "mouse"] as const) {
      const keys = input === "keyboard"
      await open(page, trigger, input)
      if (keys) {
        await page.keyboard.press("ArrowDown")
        await expect(add).toBeFocused()
        await page.keyboard.press("Enter")
      } else await (isMobile ? add.tap() : add.click())
      await expect(deposit).toBeVisible()
      await expect(menu).toHaveCount(0)
      expect(await sheetFocus(deposit)).toEqual({ inside: true, ring: keys })
      if (keys) await page.keyboard.press("Escape")
      else await (isMobile ? closeButton(deposit).tap() : closeButton(deposit).click())
      await expect(page.locator("dialog:modal")).toHaveCount(0)
      await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
      if (keys && !isMobile) {
        await expect(add).toBeFocused()
        expect(await focusState(add)).toMatchObject({ visible: true })
        await page.keyboard.press("Escape")
        await expect(trigger).toBeFocused()
      } else {
        const focus = await focusState(trigger)
        if (keys) expect(focus).toMatchObject({ focused: true, visible: true })
        else expect(focus).toMatchObject({ visible: false })
      }
    }
  })

for (const preference of ["no-preference", "reduce"] as const) {
  test(`design review Account avatar opens Wallet once during ${preference} Add SOL exit`, async ({
    page,
    isMobile,
  }) => {
    test.skip(!reviewURL, "Requires the design-review Worker")
    await page.emulateMedia({ reducedMotion: preference })
    await page.goto(new URL("/?review=signed-in&lang=en", reviewURL).href)
    const account = page.getByRole("button", { name: "Account", exact: true })
    const wallet = headerMenu(page)
    const deposit = page.getByRole("dialog", { name: "Add SOL", exact: true })
    const avatar = (await account.boundingBox())!
    const press = (control: Locator) => (isMobile ? control.tap() : control.click())
    const pressAvatarPosition = () => {
      const x = avatar.x + avatar.width / 2
      const y = avatar.y + avatar.height / 2
      return isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
    }

    await press(account)
    await expect(wallet).toHaveCSS("opacity", "1")
    await press(wallet.getByRole("menuitem", { name: "Add SOL", exact: true }))
    await expect(deposit).toBeVisible()
    const outgoingDeposit = await pauseSheetExit(deposit)
    await press(closeButton(deposit))
    await outgoingDeposit.wait()

    await pressAvatarPosition()
    await expect(deposit).toHaveAttribute("data-closing", "", { timeout: 500 })
    await pressAvatarPosition()
    await expect(deposit).toHaveAttribute("data-closing", "", { timeout: 500 })
    await outgoingDeposit.resume()
    await expect(deposit).toHaveCount(0)
    await expect(wallet).toHaveCount(1)
    await expect(wallet.getByRole("menuitem", { name: "Copy address", exact: true })).toBeFocused()

    await page.keyboard.press("Escape")
    await expect(wallet).toHaveCount(0)
    await expect(page.locator("dialog:modal")).toHaveCount(0)
    await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
    expect(await focusState(account)).toMatchObject({ focused: true, visible: true })
    await press(account)
    await expect(wallet).toBeVisible()
    await expect(deposit).toHaveCount(0)
  })
}

for (const [how, act] of [
  ["Add SOL is dismissed", (page: Page) => page.keyboard.press("Escape")],
  [
    "the result is taken out of the page",
    (page: Page) =>
      page.locator("dialog.sheet[data-closing]").evaluate((sheet: HTMLElement) => sheet.remove()),
  ],
  [
    "the wallet changes",
    (page: Page) =>
      page.evaluate(() => document.dispatchEvent(new Event("design-review:switch-wallet"))),
  ],
] as const)
  test(`design review a result that leaves for Add SOL never leaves two shades when ${how}`, async ({
    page,
  }) => {
    test.skip(!reviewURL, "Requires the design-review Worker")
    await page.emulateMedia({ reducedMotion: "no-preference" })
    const { again, name, answerBalance } = await openResultWithoutSol(page)
    const result = page.getByRole("dialog", { name, exact: true })
    const deposit = page.getByRole("dialog", { name: "Add SOL", exact: true })
    const shade = () =>
      deposit.evaluate((sheet) => Number(getComputedStyle(sheet, "::backdrop").opacity))
    const exit = await pauseSheetExit(result)
    await again.click()
    await exit.wait()
    answerBalance()
    await expect(deposit).toBeVisible()
    expect(await shade(), "Add SOL's shade while the result leaves").toBe(0)

    await act(page)
    if (how === "the result is taken out of the page") {
      await expect(page.locator("dialog:modal")).toHaveCount(1)
      expect(await shade(), "Add SOL's shade once the result is gone").toBe(1)
    } else {
      await expect(deposit).toHaveCount(0)
      await exit.resume()
      await expect(page.locator("dialog:modal")).toHaveCount(0)
      await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
    }
  })

// LUS-165: the page darkens again from where it is, also when a press alone still held the last sheet.
test("design review a press released while Add SOL's shade returns lets it return to the end", async ({
  page,
}) => {
  test.skip(!reviewURL, "Requires the design-review Worker")
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const { again, name, answerBalance } = await openResultWithoutSol(page)
  const result = page.getByRole("dialog", { name, exact: true })
  const deposit = page.getByRole("dialog", { name: "Add SOL", exact: true })
  const shades = () =>
    page
      .locator("dialog.sheet:modal")
      .evaluateAll((sheets) =>
        sheets.map((sheet) => Number(getComputedStyle(sheet, "::backdrop").opacity)),
      )
  const exit = await pauseSheetExit(result)
  await again.click()
  await exit.wait()
  await page.mouse.move(8, 8)
  await page.mouse.down()
  await exit.finish()
  expect(await shades(), "the shade once only the press holds the result").toEqual([0])

  // The return takes 20 s or more, so full strength within the test is a jump.
  await slowTransitions(page, 0.01)
  answerBalance()
  await expect(deposit).toBeVisible()
  await page.mouse.up()
  // Time for the page to take the result away.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50))),
  )
  const returning = await shades()
  expect(returning, "the shades of the result and Add SOL after the release").toHaveLength(2)
  expect(returning[0], "the result's shade after the release").toBeLessThan(0.9)
  expect(returning[1], "Add SOL's shade after the release").toBe(0)

  await page.evaluate(() => {
    for (const motion of document.getAnimations())
      if (motion instanceof CSSTransition) motion.finish()
  })
  await expect(page.locator("dialog:modal")).toHaveCount(1)
  expect(await shades(), "Add SOL's shade once the result is gone").toEqual([1])
})

/** LUS-178: presses while Add SOL is leaving, then ends its exit, so only the press still holds the sheet. */
async function pressAcrossExit(
  page: Page,
  presses: "avatar" | "beside",
  down: (deposit: Locator) => Promise<void> = () => page.mouse.down(),
) {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.goto(new URL("/?review=signed-in&lang=en", reviewURL).href)
  const account = page.getByRole("button", { name: "Account", exact: true })
  const wallet = headerMenu(page)
  const deposit = page.getByRole("dialog", { name: "Add SOL", exact: true })
  const avatar = (await account.boundingBox())!
  const at = {
    avatar: [avatar.x + avatar.width / 2, avatar.y + avatar.height / 2],
    beside: [avatar.x - 24, avatar.y + avatar.height / 2],
  } as const
  await account.click()
  await wallet.getByRole("menuitem", { name: "Add SOL", exact: true }).click()
  await expect(wallet).toHaveCount(0)
  await settled(deposit)
  const exit = await pauseSheetExit(deposit)
  await closeButton(deposit).click()
  await exit.wait()

  await page.mouse.move(...at[presses])
  const press = await page.evaluateHandle(() => ({
    pointer: new Promise<number>((resolve) =>
      window.addEventListener("pointerdown", ({ pointerId }) => resolve(pointerId), {
        capture: true,
        once: true,
      }),
    ),
  }))
  await down(deposit)
  const pointerId = await press.evaluate(({ pointer }) => pointer)
  await press.dispose()
  await exit.finish()
  return { account, wallet, deposit, at, pointerId }
}

for (const [how, presses, releases] of [
  ["on the avatar", "avatar", "avatar"],
  ["beside the avatar", "avatar", "beside"],
  ["on the avatar after a press beside it", "beside", "avatar"],
] as const) {
  const opens = presses === "avatar" && releases === "avatar"
  test(`design review a press that outlasts Add SOL's exit ${opens ? "opens Wallet" : "opens nothing"} when released ${how}`, async ({
    page,
  }) => {
    test.skip(!reviewURL, "Requires the design-review Worker")
    const { account, wallet, deposit, at } = await pressAcrossExit(page, presses)
    await page.mouse.move(...at[releases])
    await page.mouse.up()

    await expect(deposit).toHaveCount(0)
    if (opens) {
      await expect(wallet).toHaveCount(1)
      await expect(
        wallet.getByRole("menuitem", { name: "Copy address", exact: true }),
      ).toBeFocused()
      await page.keyboard.press("Escape")
    }
    await expect(wallet).toHaveCount(0)
    await expect(page.locator("dialog:modal")).toHaveCount(0)
    await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
    await expect(account).toBeFocused()
    await account.click()
    await expect(wallet).toBeVisible()
  })
}

// The release may never arrive after these, and a sheet left waiting for it would block the page unseen.
for (const type of ["pointercancel", "dragstart", "contextmenu", "blur"] as const) {
  test(`design review a press that outlasts Add SOL's exit lets the sheet go on ${type}`, async ({
    page,
  }) => {
    test.skip(!reviewURL, "Requires the design-review Worker")
    const { account, wallet, deposit, pointerId } = await pressAcrossExit(page, "avatar")
    await expect(deposit).toHaveCount(1)
    await deposit.evaluate(
      (sheet, { type, pointerId }) => {
        if (type === "blur") window.dispatchEvent(new FocusEvent(type))
        else if (type === "pointercancel")
          sheet.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId }))
        else sheet.dispatchEvent(new MouseEvent(type, { bubbles: true }))
      },
      { type, pointerId },
    )

    await expect(page.locator("dialog:modal")).toHaveCount(0)
    await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
    await page.mouse.up()
    await account.click()
    await expect(wallet).toBeVisible()
  })
}

// A finger's click comes a moment after its release. After a long press, for one, none comes.
const finger = { bubbles: true, isPrimary: true, pointerId: 99, pointerType: "touch" }

test("design review a press that outlasts Add SOL's exit keeps the sheet until a finger's click", async ({
  page,
}) => {
  test.skip(!reviewURL, "Requires the design-review Worker")
  const { account, wallet, deposit } = await pressAcrossExit(page, "avatar", (sheet) =>
    sheet.dispatchEvent("pointerdown", finger),
  )
  await expect(deposit).toHaveCount(1)
  const stayed = await deposit.evaluate(async (sheet, finger) => {
    sheet.dispatchEvent(new PointerEvent("pointerup", finger))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const stayed = sheet.isConnected
    sheet.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    // Less than the longest wait for a click, so it is the click that ends it.
    await new Promise((resolve) => setTimeout(resolve, 50))
    return [stayed, sheet.isConnected]
  }, finger)
  expect(stayed).toEqual([true, false])

  await account.click()
  await expect(wallet).toBeVisible()
})

test("design review a finger that outlasts Add SOL's exit on the avatar opens Wallet once", async ({
  page,
  isMobile,
  browserName,
}) => {
  test.skip(!reviewURL, "Requires the design-review Worker")
  test.skip(!isMobile || browserName !== "chromium", "Only Chromium can hold a touch")
  const touch = await page.context().newCDPSession(page)
  const { account, wallet, deposit } = await pressAcrossExit(page, "avatar", async () => {
    const { x, y, width, height } = (await page.locator(".account-trigger").boundingBox())!
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
    })
  })
  await expect(deposit).toHaveCount(1)
  const openings = await page.evaluateHandle(() => {
    const count = { value: 0 }
    const panel = document.getElementById("site-menu-panel")!
    new MutationObserver(() => {
      if (panel.hasAttribute("data-open")) count.value++
    }).observe(panel, { attributeFilter: ["data-open"] })
    return count
  })
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })

  await expect(deposit).toHaveCount(0)
  await expect(wallet).toBeVisible()
  expect(await sheetFocus(wallet)).toEqual({ inside: true, ring: false })
  await settled(wallet)
  // A second click, or one that closes what the first opened, would have come by now.
  expect(await openings.evaluate((count) => count.value)).toBe(1)
  await expect(page.locator("dialog:modal")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(wallet).toHaveCount(0)
  await expect(account).toBeFocused()
})

test("design review a press that outlasts Add SOL's exit lets the sheet go when a finger's click never comes", async ({
  page,
}) => {
  test.skip(!reviewURL, "Requires the design-review Worker")
  const { account, wallet, deposit } = await pressAcrossExit(page, "avatar", (sheet) =>
    sheet.dispatchEvent("pointerdown", finger),
  )
  await expect(deposit).toHaveCount(1)
  await deposit.dispatchEvent("pointerup", finger)

  await expect(page.locator("dialog:modal")).toHaveCount(0)
  await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
  await account.click()
  await expect(wallet).toBeVisible()
})

test("design review a press whose release never arrives lets Add SOL go on the next press", async ({
  page,
}) => {
  test.skip(!reviewURL, "Requires the design-review Worker")
  const { account, wallet, deposit } = await pressAcrossExit(page, "avatar", (sheet) =>
    sheet.dispatchEvent("pointerdown", finger),
  )
  const stayed = await deposit.evaluate(async (sheet, finger) => {
    // A second finger does not end the first one's press.
    const second = { ...finger, isPrimary: false, pointerId: finger.pointerId + 1 }
    sheet.dispatchEvent(new PointerEvent("pointerdown", second))
    sheet.dispatchEvent(new PointerEvent("pointerup", second))
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50)))
    return sheet.isConnected
  }, finger)
  expect(stayed).toBe(true)

  // The first finger's release was lost, so the next press comes under a new number.
  const next = { ...finger, pointerId: finger.pointerId + 2 }
  await deposit.dispatchEvent("pointerdown", next)
  await deposit.dispatchEvent("pointerup", next)

  await expect(deposit).toHaveCount(0)
  await expect(page.locator("dialog:modal")).toHaveCount(0)
  await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
  await account.click()
  await expect(wallet).toBeVisible()
})

test("design review a press that outlasts Add SOL's exit keeps the sheet through another element's blur and another pointer's release", async ({
  page,
}) => {
  test.skip(!reviewURL, "Requires the design-review Worker")
  const { wallet, deposit, pointerId } = await pressAcrossExit(page, "avatar")
  await expect(deposit).toHaveCount(1)
  await closeButton(deposit).evaluate(async (button, pointerId) => {
    button.dispatchEvent(new FocusEvent("blur"))
    button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: pointerId + 1 }))
    // Time for the page to take the sheet away.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50)))
  }, pointerId)
  expect(await deposit.count()).toBe(1)

  await page.mouse.up()
  await expect(deposit).toHaveCount(0)
  await expect(wallet).toBeVisible()
})

test.describe("desktop mouse handoff", () => {
  test.use({ hasTouch: false })

  for (const [preference, moveFocus] of [
    ["no-preference", false],
    ["reduce", false],
    ["no-preference", true],
  ] as const) {
    const action = moveFocus ? "preserves user focus" : "focuses Wallet"
    test(`design review ${action} after a mouse handoff from Add SOL with ${preference}`, async ({
      page,
      isMobile,
    }, info) => {
      test.skip(!reviewURL || isMobile, "Requires a desktop design-review Worker")
      await page.emulateMedia({ reducedMotion: preference })
      await page.goto(new URL("/?review=signed-in&lang=en", reviewURL).href)
      const account = page.getByRole("button", { name: "Account", exact: true })
      const wallet = headerMenu(page)
      const deposit = page.getByRole("dialog", { name: "Add SOL", exact: true })
      const avatar = (await account.boundingBox())!
      await account.click()
      await wallet.getByRole("menuitem", { name: "Add SOL", exact: true }).click()
      await expect(wallet).toHaveCount(0)
      await expect(deposit).toHaveCSS("opacity", "1")

      const trace = await page.evaluateHandle((moveFocus) => {
        const events: { stage: string; focus: string | null; time: number }[] = []
        const sample = (stage: string) =>
          events.push({
            stage,
            focus:
              document.activeElement?.getAttribute("aria-label") ??
              document.activeElement?.tagName ??
              null,
            time: performance.now(),
          })
        document.addEventListener("focusin", () => sample("focusin"), { capture: true })
        return {
          events,
          sample,
          paints: new Promise<void>((resolve) => {
            const panel = document.getElementById("site-menu-panel")!
            const observer = new MutationObserver(() => {
              if (!panel.hasAttribute("data-open")) return
              observer.disconnect()
              sample("Wallet opened")
              if (moveFocus)
                document
                  .querySelector<HTMLElement>('#main-navigation a[data-locale-path="/market"]')
                  ?.focus()
              requestAnimationFrame(() => {
                sample("next frame")
                requestAnimationFrame(() => {
                  sample("second frame")
                  resolve()
                })
              })
            })
            observer.observe(panel, { attributeFilter: ["data-open"] })
          }),
        }
      }, moveFocus)
      await closeButton(deposit).click()
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      )
      await page.mouse.click(avatar.x + avatar.width / 2, avatar.y + avatar.height / 2)
      await expect(deposit).toHaveCount(0)
      await expect(wallet).toHaveCSS("opacity", "1")
      await info.attach("wallet-handoff-focus", {
        body: JSON.stringify(
          await trace.evaluate(async ({ events, sample, paints }) => {
            await paints
            sample("settled")
            return events
          }),
        ),
        contentType: "application/json",
      })
      await trace.dispose()

      const marketLink = page.getByRole("link", { name: "Market", exact: true })
      if (moveFocus) {
        await expect(marketLink).toBeFocused()
      } else {
        const copy = wallet.getByRole("menuitem", { name: "Copy address", exact: true })
        await expect(copy).toBeFocused({ timeout: 1_000 })
        expect(await focusState(copy)).toMatchObject({ focused: true, visible: false })
        await page.keyboard.press("ArrowDown")
        await expect(wallet.getByRole("menuitem", { name: "Add SOL", exact: true })).toBeFocused()
      }
      await page.keyboard.press("Escape")
      await expect(wallet).toHaveCount(0)
      await expect(page.locator("dialog:modal")).toHaveCount(0)
      await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
      await expect(moveFocus ? marketLink : account).toBeFocused()
    })
  }
})

for (const preference of ["no-preference", "reduce"] as const) {
  test(`design review desktop Account shows a ring for keys and none for the mouse after Add SOL has closed with ${preference}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(!reviewURL || isMobile, "Requires a desktop design-review Worker")
    await page.emulateMedia({ reducedMotion: preference })
    await page.goto(new URL("/?review=signed-in&lang=en", reviewURL).href)
    const account = page.getByRole("button", { name: "Account", exact: true })
    const wallet = headerMenu(page)
    const deposit = page.getByRole("dialog", { name: "Add SOL", exact: true })
    const copy = wallet.getByRole("menuitem", { name: "Copy address", exact: true })
    await account.click()
    await wallet.getByRole("menuitem", { name: "Add SOL", exact: true }).click()
    await expect(deposit).toHaveCSS("opacity", "1")
    await closeButton(deposit).click()
    await expect(deposit).toHaveCount(0)
    await expect(account).toBeFocused()

    await account.click()
    await expect(copy).toBeFocused()
    expect(await focusState(copy)).toMatchObject({ visible: false, outlineStyle: "none" })
    await page.keyboard.press("Escape")
    await expect(wallet).toHaveCount(0)
    await expect(account).toBeFocused()

    await page.keyboard.press("Enter")
    await expect(copy).toBeFocused()
    expect(await focusState(copy)).toMatchObject({
      visible: true,
      outlineColor: "rgb(168, 130, 58)",
      outlineStyle: "solid",
    })
  })
}

async function visitProfileDeposit(page: Page) {
  await page.goto(new URL("/profile?review=funded&lang=en", reviewURL).href)
  const wallet = page.locator("#p-wallet")
  await expect(wallet).toContainText("0.4200 SOL")
  return {
    trigger: wallet.getByRole("button", { name: "Add SOL", exact: true }),
    panel: page.getByRole("dialog", { name: "Add SOL", exact: true }),
  }
}

for (const preference of ["no-preference", "reduce"] as const) {
  test(`design review mobile Profile Add SOL exits with ${preference} motion`, async ({
    page,
    isMobile,
  }, info) => {
    test.skip(!reviewURL || !isMobile, "Requires the mobile design-review Worker")
    await page.emulateMedia({ reducedMotion: preference })
    const { trigger, panel } = await visitProfileDeposit(page)
    await trigger.tap()
    await expect(panel).toHaveCSS("opacity", "1")
    await settled(panel)
    const close = closeButton(panel)
    const { height } = (await panel.boundingBox())!
    const readExit = await recordSheetExit(close)
    await close.tap()
    const frames = await readExit()
    await info.attach("deposit-exit-frames", {
      body: JSON.stringify(frames),
      contentType: "application/json",
    })

    if (preference === "reduce") {
      const visible = frames.filter((frame) => frame.opacity !== null)
      expect(visible.some((frame) => frame.opacity! > 0 && frame.opacity! < 1)).toBe(true)
      expect(visible.every((frame) => frame.offset === 0)).toBe(true)
    } else {
      expectDrawerExit(frames, height)
    }
    await expect(panel).toHaveCount(0)
    await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
    expect(await focusState(trigger)).toMatchObject({ visible: false })
  })
}

for (const dismissal of ["tap backdrop", "click backdrop", "drag"] as const)
  test(`design review mobile Profile Add SOL shows no ring after ${dismissal}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(!reviewURL || !isMobile, "Requires the mobile design-review Worker")
    const { trigger, panel } = await visitProfileDeposit(page)
    await open(page, trigger, "keyboard")
    await expect(panel).toBeVisible()
    if (dismissal === "tap backdrop") await page.touchscreen.tap(8, 8)
    else if (dismissal === "click backdrop") await page.mouse.click(8, 8)
    else {
      await expect(panel).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)")
      const handle = (await panel.locator(".sheet-handle").boundingBox())!
      const x = handle.x + handle.width / 2
      const y = handle.y + handle.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y + 160, { steps: 5 })
      await page.mouse.up()
    }
    await expect(panel).toHaveCount(0)
    expect(await focusState(trigger)).toMatchObject({
      visible: false,
      outlineStyle: "none",
      boxShadow: "none",
    })
  })

for (const press of ["a tap", "a press that outlasts the exit"] as const) {
  test(`design review mobile Profile Add SOL reverses from its own button with ${press}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(!reviewURL || !isMobile, "Requires the mobile design-review Worker")
    await page.emulateMedia({ reducedMotion: "no-preference" })
    const { trigger, panel } = await visitProfileDeposit(page)
    await trigger.scrollIntoViewIfNeeded()
    const button = (await trigger.boundingBox())!
    await trigger.tap()
    await expect(panel).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)")
    const original = await panel.elementHandle()
    const exit = await pauseSheetExit(panel)
    await closeButton(panel).tap()
    await exit.wait()
    const at = [button.x + button.width / 2, button.y + button.height / 2] as const
    if (press === "a tap") {
      await page.touchscreen.tap(...at)
      await exit.resume()
    } else {
      await page.mouse.move(...at)
      await page.mouse.down()
      await exit.finish()
      await page.mouse.up()
    }

    await expect(panel).not.toHaveAttribute("data-closing", "")
    expect(await panel.evaluate((element, first) => element === first, original)).toBe(true)
    expect(await sheetFocus(panel)).toMatchObject({ ring: false })
    await page.keyboard.press("Escape")
    await expect(panel).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
  })
}

test("design review Add SOL opened from the menu keeps its width boundary", async ({
  page,
  isMobile,
}) => {
  test.skip(!reviewURL || isMobile, "Requires the resizable desktop fixture")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto(new URL("/?review=signed-in&lang=en", reviewURL).href)
  const account = page.getByRole("button", { name: "Account", exact: true })
  const deposit = page.getByRole("dialog", { name: "Add SOL", exact: true })

  for (const width of [639, 640, 767, 768]) {
    await page.setViewportSize({ width, height: 900 })
    await account.click()
    await page.getByRole("menuitem", { name: "Add SOL", exact: true }).click()
    await expect(deposit).toBeVisible()
    const bottomGap = await deposit.evaluate(
      (sheet) => innerHeight - sheet.getBoundingClientRect().bottom,
    )
    if (width <= 767) expect(bottomGap).toBeCloseTo(0)
    else expect(bottomGap).toBeGreaterThan(0)
    await page.keyboard.press("Escape")
    await expect(page.locator("dialog:modal")).toHaveCount(0)
    await expect(account).toBeFocused()
  }
})

async function openProfileDeposit(
  page: Page,
  balance: "funded" | "empty",
  browserName: PlaywrightWorkerOptions["browserName"],
) {
  await page.goto(new URL(`/profile?review=${balance}&lang=en`, reviewURL).href)
  const wallet = page.locator("#p-wallet")
  const add = wallet.getByRole("button", { name: "Add SOL", exact: true, includeHidden: true })
  const draw = page.locator("#m-action button")
  await expect(add).toBeEnabled()
  if (balance === "empty") {
    await expect(wallet).toContainText("0.0000 SOL")
    // In this macOS WebKit fixture, Option+Tab includes links in the focus order.
    const key = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab"
    await tabTo(page, wallet.getByRole("link", { name: "Draw now", exact: true }), key)
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(new URL("/?lang=en", reviewURL).href)
  } else await open(page, add, "keyboard")

  const sheet = page.getByRole("dialog", { name: "Add SOL", exact: true })
  await expect(sheet).toBeVisible()
  return { sheet, opener: balance === "empty" ? draw : add }
}

for (const [balance, origin] of [
  ["funded", "Profile Add SOL"],
  ["empty", "empty Profile Draw now"],
] as const) {
  for (const input of ["Escape", "Enter", "Space", "click", "tap"] as const) {
    test(`design review ${origin} restores Add SOL focus after ${input}`, async ({
      page,
      browserName,
    }) => {
      test.skip(!reviewURL, "Requires the isolated design-review Worker")
      const { sheet, opener } = await openProfileDeposit(page, balance, browserName)
      const close = closeButton(sheet)
      if (input === "click") await close.click()
      else if (input === "tap") await close.tap()
      else if (input === "Escape") await page.keyboard.press(input)
      else {
        await tabTo(page, close)
        await page.keyboard.press(input)
      }
      await expect(sheet).toHaveCount(0)
      const focus = await focusState(opener)
      if (input === "click" || input === "tap")
        expect(focus).toMatchObject({ visible: false, outlineStyle: "none" })
      else
        expect(focus).toMatchObject({
          focused: true,
          visible: true,
          outlineColor: "rgb(168, 130, 58)",
          outlineStyle: "solid",
          outlineWidth: "2px",
          outlineOffset: "5px",
        })
    })
  }

  test(`design review ${origin} clears Add SOL on sign out`, async ({ page, browserName }) => {
    test.skip(!reviewURL, "Requires the isolated design-review Worker")
    const { sheet, opener } = await openProfileDeposit(page, balance, browserName)
    const original = await opener.elementHandle()

    await page.evaluate(() => document.dispatchEvent(new Event("design-review:sign-out")))
    await expect(sheet).toHaveCount(0)
    await expect(page.locator(".account .sign-in")).toBeVisible()
    // Profile drops the wallet's own buttons. The one on Gacha belongs to the page and stays for the visitor.
    expect(await original.evaluate((element) => element.isConnected)).toBe(balance === "empty")
    if (balance === "empty") await expect(opener).toHaveText("Draw now")
  })
}

test("design review browser Back clears Add SOL and unlocks the page", async ({ page }) => {
  test.skip(!reviewURL, "Requires the isolated design-review Worker")
  const home = new URL("/?review=funded&lang=en", reviewURL)
  await page.goto(home.href)
  const sameDocument = await markDocument(page)
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Profile" })
    .click()
  await expect(page).toHaveURL(new URL("/profile?lang=en", reviewURL).href)

  const add = page.locator("#p-wallet").getByRole("button", { name: "Add SOL", exact: true })
  await add.click()
  await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toBeVisible()
  await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden")

  await page.goBack()
  await expect(page).toHaveURL(home.href)
  expect(await sameDocument()).toBe(true)
  await expect(page.locator("dialog:modal")).toHaveCount(0)
  await expect(page.locator('dialog[aria-label="Add SOL"]')).toHaveCount(0)
  await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden")
  await expect(add).toHaveCount(0)
  await page.getByRole("button", { name: "Menu", exact: true }).click()
  await expect(page.getByRole("menu", { name: "Menu", exact: true })).toBeVisible()
})

test("design review Profile opens the saved result and returns to its row", async ({ page }) => {
  test.skip(!reviewURL, "Requires the isolated design-review wallet fixture")
  await page.goto(new URL("/profile?review=history&lang=en", reviewURL).href)
  await page.getByText("Pulls", { exact: true }).click()
  const entry = page.locator("#p-pulls").getByRole("button", { name: "Korvia Owl", exact: true })
  const dialog = page.getByRole("dialog", { name: "Korvia Owl" })
  await entry.click()
  await expect(dialog).toBeVisible()
  await dialog.getByText("Proof", { exact: true }).click()
  await expect(
    dialog
      .locator(".facts dt")
      .filter({ hasText: /^Receipt$/ })
      .locator("+ dd a"),
  ).toHaveAttribute("href", /^https:\/\/explorer\.solana\.com\/address\//)
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  expect(await focusState(entry)).toMatchObject({
    focused: true,
    visible: true,
    outlineStyle: "solid",
  })
})

/** What a visitor sees on the control that holds focus in the open sheet. */
function sheetFocus(sheet: Locator) {
  return sheet.evaluate((element) => {
    const active = document.activeElement!
    return {
      inside: element.contains(active) && active !== element,
      ring: active.matches(":focus-visible") && getComputedStyle(active).outlineStyle !== "none",
    }
  })
}

type OpenableSheet = {
  sheet: string
  review?: boolean
  visit(page: Page): Promise<{ trigger: Locator; dialog: Locator }>
}

const reviewPage = (page: Page, path: string) => page.goto(new URL(path, reviewURL).href)

const openableSheets: OpenableSheet[] = [
  {
    sheet: "trade",
    async visit(page) {
      await page.goto(trade)
      return { trigger: tradeOpener(page), dialog: tradeSheet(page) }
    },
  },
  {
    sheet: "Sort & filter",
    async visit(page) {
      await page.goto("/market?lang=en")
      return {
        trigger: page.getByRole("button", { name: "Sort & filter" }),
        dialog: page.getByRole("dialog", { name: "Sort & filter" }),
      }
    },
  },
  {
    sheet: "coin",
    async visit(page) {
      // Reduced motion keeps the recent pulls still under the pointer.
      await page.emulateMedia({ reducedMotion: "reduce" })
      const blockTime = Math.floor(Date.now() / 1000)
      await page.route("**/api/v3/events?**", (route) =>
        route.fulfill({
          json: {
            items: [{ kind: "settle", ok: true, serials: [62], signature: "e2e-62", blockTime }],
            pages: 1,
          },
        }),
      )
      await page.goto("/?lang=en")
      return {
        trigger: page.getByRole("button", { name: /Wrenford Dragon Rider/ }),
        dialog: page.getByRole("dialog", { name: "Wrenford Dragon Rider" }),
      }
    },
  },
  {
    sheet: "Add SOL",
    review: true,
    async visit(page) {
      await reviewPage(page, "/profile?review=funded&lang=en")
      return {
        trigger: page
          .locator("#p-wallet")
          .getByRole("button", { name: "Add SOL", exact: true, includeHidden: true }),
        dialog: page.getByRole("dialog", { name: "Add SOL", exact: true }),
      }
    },
  },
]

for (const { sheet, review, ...target } of openableSheets) {
  for (const input of ["touch", "mouse", "mouse on the focused trigger", "Enter", "Space"]) {
    const title = `${review ? "design review " : ""}${sheet} sheet opened by ${input} shows its first focus ring only for keys`
    test(title, async ({ page }) => {
      test.skip(!!review && !reviewURL, "Requires the isolated design-review Worker")
      const { trigger, dialog } = await target.visit(page)
      await expect(trigger).toBeEnabled()
      await trigger.scrollIntoViewIfNeeded()
      const keys = input === "Enter" || input === "Space"
      if (keys || input === "mouse on the focused trigger") {
        await tabTo(page, trigger)
        expect(await focusState(trigger)).toMatchObject({ visible: true })
      }
      const scroll = await page.evaluate(() => scrollY)
      if (keys) await page.keyboard.press(input)
      else if (input === "touch") await trigger.tap()
      else await trigger.click()

      await expect(dialog).toBeVisible()
      expect(await sheetFocus(dialog)).toEqual({ inside: true, ring: keys })
      expect(await page.evaluate(() => scrollY)).toBe(scroll)

      if (await dialog.evaluate((element) => element.matches(":modal"))) {
        await tabInside(page, dialog, "Shift+Tab")
        expect(await sheetFocus(dialog)).toEqual({ inside: true, ring: true })
      }
      await tabInside(page, dialog, "Tab")
      expect(await sheetFocus(dialog)).toEqual({ inside: true, ring: true })

      await page.keyboard.press("Escape")
      await expect(dialog).toBeHidden()
      expect(await focusState(trigger)).toMatchObject({ focused: true, visible: true })
    })
  }
}

for (const query of ["coin=62&lang=ja", "coin=62&lang=en"]) {
  test(`a coin link /?${query} opens without a focus ring until a key moves focus`, async ({
    page,
  }) => {
    await page.goto(`/?${query}`)
    const dialog = page.locator("dialog.sheet:modal")
    await expect(dialog).toBeVisible()
    await expect(dialog.locator(".chip-status .sk")).toHaveCount(0)
    expect(await sheetFocus(dialog)).toEqual({ inside: true, ring: false })
    await tabInside(page, dialog, "Shift+Tab")
    expect(await sheetFocus(dialog)).toEqual({ inside: true, ring: true })
    await tabInside(page, dialog, "Tab")
    expect(await sheetFocus(dialog)).toEqual({ inside: true, ring: true })
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
  })
}

for (const [from, to] of [
  [390, 700],
  [700, 390],
] as const) {
  for (const input of ["touch", "mouse", "keyboard", "touch, then Tab"] as const) {
    test(`Sort & filter opened by ${input} keeps its focus ring as it was from ${from}px to ${to}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: from, height: 844 })
      await page.goto("/market?lang=en")
      const trigger = page.getByRole("button", { name: "Sort & filter" })
      const dialog = page.getByRole("dialog", { name: "Sort & filter" })
      const modal = () => dialog.evaluate((element) => element.matches(":modal"))
      await expect(trigger).toBeEnabled()
      await open(page, trigger, input === "touch, then Tab" ? "touch" : input)
      await expect(dialog).toBeVisible()
      expect(await modal()).toBe(from === 390)
      if (input === "touch, then Tab") await page.keyboard.press("Tab")
      const ring = input === "keyboard" || input === "touch, then Tab"
      expect(await sheetFocus(dialog)).toEqual({ inside: true, ring })

      await page.setViewportSize({ width: to, height: 844 })
      await expect.poll(modal).toBe(to === 390)
      expect(await sheetFocus(dialog)).toEqual({ inside: true, ring })
    })
  }
}
