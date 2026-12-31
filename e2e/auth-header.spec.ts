import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test"

import { message } from "../src/i18n/messages"
import { locales, type Locale } from "../src/i18n/preferences"
import { markDocument } from "./same-document"
import { headerMenu, languageRow, openLanguageMenu, openMenu } from "./site-menu"
import { test } from "./test"

const review = process.env.DESIGN_REVIEW_URL
test.skip(!review, "Requires the separate read-only design-review Worker")

const visit = (page: Page, state: string, lang: Locale, path = "/") =>
  page.goto(new URL(path + `?lang=${lang}&review=${state}`, review).href, {
    waitUntil: "commit",
  })

function fixturePages(context: BrowserContext) {
  let activePage: Page | undefined
  return async () => {
    // Review states are independent fixtures. Avoid replacing a running document in WebKit.
    await activePage?.close()
    activePage = await context.newPage()
    return activePage
  }
}

const trigger = (page: Page) => page.locator(".account-trigger")
const depositSheet = (page: Page, lang: Locale) =>
  page.getByRole("dialog", { name: message("Add SOL", lang), exact: true })

/** Opens the deposit sheet from the menu, the header's only route to it. */
async function openDeposit(page: Page, lang: Locale, input: "pointer" | "keyboard", touch = false) {
  const add = page.getByRole("menuitem", { name: message("Add SOL", lang), exact: true })
  if (input === "keyboard") {
    await trigger(page).focus()
    await page.keyboard.press("Enter")
    await expect(
      page.getByRole("menuitem", { name: message("Copy address", lang), exact: true }),
    ).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(add).toBeFocused()
    await page.keyboard.press("Enter")
  } else {
    if (touch) await trigger(page).tap()
    else await trigger(page).click()
    // Playwright scrolls the page when it clicks a row that is still moving.
    await page
      .locator("#site-menu-panel")
      .evaluate((menu) => Promise.all(menu.getAnimations().map((motion) => motion.finished)))
    if (touch) await add.tap()
    else await add.click()
  }
  await expect(depositSheet(page, lang)).toBeVisible()
  await expect(depositSheet(page, lang)).toHaveCount(1)
}

/** Largest channel difference between two same-size PNGs. Glyph edges can round by 1 of 255. */
const pixelDifference = (page: Page, images: Buffer[]) =>
  page.evaluate(
    async (sources) => {
      const [before, after] = await Promise.all(
        sources.map(async (source) => {
          const image = new Image()
          image.src = "data:image/png;base64," + source
          await image.decode()
          const canvas = new OffscreenCanvas(image.width, image.height)
          const context = canvas.getContext("2d")!
          context.drawImage(image, 0, 0)
          return context.getImageData(0, 0, image.width, image.height).data
        }),
      )
      return before!.reduce((most, value, i) => Math.max(most, Math.abs(value - after![i]!)), 0)
    },
    images.map((image) => image.toString("base64")),
  )

async function closeDeposit(page: Page, lang: Locale, resumesItem = false) {
  await page.keyboard.press("Escape")
  await expect(depositSheet(page, lang)).toBeHidden()
  if (resumesItem) {
    await expect(
      page.getByRole("menuitem", { name: message("Add SOL", lang), exact: true }),
    ).toBeFocused()
    await page.keyboard.press("Escape")
  }
  await expect(trigger(page)).toBeFocused()
}

for (const lang of locales) {
  test(`header keeps one wallet button without status dots in ${lang}`, async ({
    context,
    isMobile,
    browserName,
  }) => {
    const newPage = fixturePages(context)
    for (const width of isMobile ? [390, 360] : [1440]) {
      const layouts: number[][][] = []
      let viewport = 0
      let main: number[] = []
      for (const state of ["auth-loading", "auth-out", "signed-in", "auth-no-wallet"]) {
        const page = await newPage()
        await page.addInitScript(() => {
          const measured = PerformanceObserver.supportedEntryTypes.includes("layout-shift")
          const shifts: number[] = []
          Object.assign(window, { shifts: measured ? shifts : null })
          if (measured)
            new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                const shift = entry as PerformanceEntry & {
                  value: number
                  sources: { node: Node | null }[]
                }
                const header = document.querySelector(".site-header")
                if (shift.sources.some(({ node }) => header?.contains(node)))
                  shifts.push(shift.value)
              }
            }).observe({ type: "layout-shift", buffered: true })
        })
        await page.addInitScript(
          (member) => localStorage.setItem("luster-session-hint", member ? "in" : "out"),
          state === "signed-in" || state === "auth-no-wallet",
        )
        await page.setViewportSize({ width, height: isMobile ? 844 : 1000 })
        await visit(page, state, lang)
        const account = page.locator(".account")
        const slot =
          state === "auth-loading"
            ? ".sk-pill"
            : state === "auth-out"
              ? ".sign-in"
              : ".account-trigger"
        await expect(account.locator(slot)).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        await expect.soft(page.locator("#header-deposit")).toHaveCount(0)
        await expect.soft(account.getByRole("button")).toHaveCount(state === "auth-loading" ? 0 : 1)
        await expect.soft(page.locator(".site-header")).not.toContainText("Devnet")
        await expect(page.locator("footer")).toContainText("Devnet")

        const header = await page.locator(".site-header").evaluate((element) => {
          const box = (selector: string) => {
            const { x, y, width, height } = element.querySelector(selector)!.getBoundingClientRect()
            return [x, y, width, height]
          }
          const button = element.querySelector<HTMLElement>(".account > *")!
          const content = document.createRange()
          content.selectNodeContents(button)
          const inner = content.getBoundingClientRect()
          const outer = button.getBoundingClientRect()
          const style = getComputedStyle(button)
          const inset = (side: "left" | "right") =>
            parseFloat(style.getPropertyValue(`border-${side}-width`)) +
            parseFloat(style.getPropertyValue(`padding-${side}`))
          const main = document.querySelector("main")!.getBoundingClientRect()
          return {
            layout: [
              ".bar",
              ".brand",
              "#main-navigation",
              ".menu-trigger",
              ".account",
              ".account > *",
            ].map(box),
            green: [...element.querySelectorAll("*")].filter(
              (node) => getComputedStyle(node).backgroundColor === "rgb(47, 111, 85)", // --positive
            ).length,
            looping: element
              .getAnimations({ subtree: true })
              .filter((motion) => motion.effect?.getTiming().iterations === Infinity).length,
            fits:
              !button.childNodes.length ||
              (inner.left >= outer.left + inset("left") - 0.5 &&
                inner.right <= outer.right - inset("right") + 0.5),
            overflow: document.documentElement.scrollWidth - innerWidth,
            // Width left for the page once a classic scrollbar (Linux CI) takes its gutter. With
            // scrollbar-gutter: stable, documentElement.clientWidth still reports the full 1440 there.
            viewport: element.getBoundingClientRect().width,
            main: [main.x, main.width],
          }
        })
        expect.soft(header.green).toBe(0)
        expect.soft(header.looping).toBe(0)
        expect(header.fits, `${state} content inside the button padding`).toBe(true)
        expect(header.overflow).toBeLessThanOrEqual(0)
        layouts.push(header.layout)
        viewport = header.viewport
        main = header.main

        if (slot === ".account-trigger") {
          await expect(trigger(page)).toHaveAccessibleName(message("Account", lang))
          await expect(trigger(page)).toHaveCSS("width", "40px")
          await expect(trigger(page).locator(".account-avatar")).toHaveAttribute(
            "aria-hidden",
            "true",
          )
          await expect(trigger(page)).toHaveText("")
          if (state === "auth-no-wallet") {
            await expect(trigger(page).locator(".account-avatar > svg")).toBeVisible()
          }
        }
        const shifts = await page.evaluate(
          () => (window as Window & { shifts?: number[] | null }).shifts,
        )
        // Only Chromium reports layout shifts. Elsewhere the rectangles below cover movement between states.
        if (browserName === "chromium") expect(shifts).toEqual([])
        else {
          expect(shifts).toBeNull()
          test.info().annotations.push({
            type: "CLS",
            description: `${width}px ${state}: not measured in ${browserName}`,
          })
        }
      }
      expect(layouts[0]).toEqual(layouts[1])
      expect(layouts[2]).toEqual(layouts[3])
      expect(layouts[2]!.slice(0, 4)).toEqual(layouts[0]!.slice(0, 4))
      expect(layouts[2]![4]![0]! - layouts[0]![4]![0]!).toBe(56)
      // Positions follow the bar, which centres in the width the scrollbar leaves.
      const [bar, brand, , menu, account] = layouts[0]!
      const right = (box: number[]) => box[0]! + box[2]!
      if (isMobile) expect([bar![0], bar![2]]).toEqual([16, viewport - 32])
      else {
        expect(bar![2]).toBe(1200)
        expect(bar![0]).toBe((viewport - 1200) / 2)
        expect(main).toEqual([bar![0], bar![2]])
      }
      expect(account![2]).toBe(96)
      expect(right(menu!)).toBe(right(bar!))
      expect(brand![0]).toBe(bar![0])
      expect(menu![0]! - right(account!)).toBe(isMobile ? 8 : 12)
    }
  })

  test(`the tab bar hides the page scrolling behind it in ${lang}`, async ({
    context,
    isMobile,
  }) => {
    test.skip(!isMobile, "The bottom tab bar is a phone layout")
    const page = await fixturePages(context)()
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 })
      await visit(page, "signed-in", lang)
      await expect(trigger(page)).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const nav = page.locator("#main-navigation")
      const atTop = await nav.screenshot()
      for (const y of [400, 900, 1400]) {
        await page.evaluate((top) => scrollTo(0, top), y)
        expect(
          await pixelDifference(page, [atTop, await nav.screenshot()]),
          `tab bar at scroll ${y}`,
        ).toBeLessThanOrEqual(1)
      }
      for (const link of await nav.getByRole("link").all()) {
        const box = (await link.boundingBox())!
        expect(box.width).toBeGreaterThanOrEqual(width / 3 - 1)
        expect(box.height).toBeGreaterThanOrEqual(44)
      }
    }
  })

  test(`the address menu opens and closes the deposit sheet in ${lang}`, async ({
    context,
    isMobile,
  }) => {
    const page = await fixturePages(context)()
    await visit(page, "signed-in", lang)
    await openDeposit(page, lang, "pointer", isMobile)
    await closeDeposit(page, lang)
    await openDeposit(page, lang, "keyboard")
    await closeDeposit(page, lang, !isMobile)
  })
}

for (const lang of ["en", "ja"] as const) {
  test(`shared header and wallet entry keep their geometry in ${lang}`, async ({
    context,
    isMobile,
  }) => {
    const newPage = fixturePages(context)
    const openState = async (state: string, width: number) => {
      const page = await newPage()
      await page.setViewportSize({ width, height: isMobile ? 844 : 1000 })
      const hint = state === "restoring" ? "in" : "out"
      await page.addInitScript((value) => localStorage.setItem("luster-session-hint", value), hint)
      await visit(page, state, lang)
      return page
    }
    // Read in one step: the account slot is replaced when the client mounts.
    const buttons = (page: Page) =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".bar .brand, .menu-trigger, .account, .account > :is(button,.sk-pill), #main-navigation, main",
          ),
        ].map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect()
          return [x, y, width, element.matches("main") ? 0 : height]
        }),
      )
    for (const width of isMobile ? [390, 360] : [1440]) {
      const signedOut = await openState("auth-out", width)
      await expect(signedOut.locator(".account .sign-in")).toHaveText(
        lang === "en" ? "Sign in" : "ログイン",
      )
      await expect(signedOut.locator(".account .sign-in")).toBeEnabled()
      const guest = await buttons(signedOut)
      const loading = await openState("auth-loading", width)
      const account = loading.locator(".account")
      await expect(account).toHaveAttribute("aria-busy", "true")
      await expect(account.locator(".sk-pill")).toHaveAttribute("aria-hidden", "true")
      expect(await buttons(loading)).toEqual(guest)
      const restoring = await openState("restoring", width)
      await expect(restoring.locator(".account")).toHaveAttribute("aria-busy", "true")
      await expect(restoring.locator(".account")).toHaveCSS("width", "40px")
      await expect(trigger(restoring)).toHaveCount(0)
      await expect(trigger(restoring)).toBeVisible()
      const member = await buttons(restoring)
      expect(member.slice(0, 1)).toEqual(guest.slice(0, 1))
      expect(member.at(-1)).toEqual(guest.at(-1))
      await openDeposit(restoring, lang, "pointer", isMobile)
      expect(await buttons(restoring)).toEqual(member)
      await closeDeposit(restoring, lang)
      const page = await openState("auth-bridge-late", width)
      await page.locator(".account .sign-in").click()
      await openDeposit(page, lang, "pointer", isMobile)
      await closeDeposit(page, lang)
      if (isMobile) {
        const nav = page.locator("#main-navigation")
        await expect(nav).toBeVisible()
        await page.evaluate(() => scrollTo(0, 2000))
        const drawBar = page.locator("#draw-bar")
        await expect(drawBar).toBeVisible()
        const bottom = (await drawBar.boundingBox())!
        expect(bottom.y + bottom.height).toBeLessThanOrEqual((await nav.boundingBox())!.y)
        await nav.locator('a[data-locale-path="/market"]').click()
        await expect(nav.locator('a[data-locale-path="/market"]')).toHaveAttribute(
          "aria-current",
          "page",
        )
        await openLanguageMenu(page)
        await expect(page.locator(".menu-languages").getByRole("menuitem")).toHaveCount(3)
      }
    }
  })

  test(`operation failures show once and can be retried in ${lang}`, async ({
    context,
    isMobile,
  }) => {
    const newPage = fixturePages(context)
    let page = await newPage()
    const toast = () => page.locator(".operation-toast")
    const failure = (en: string, ja: string) =>
      expect(toast().getByRole("alert")).toHaveText(lang === "en" ? en : ja)
    const retry = () => toast().getByRole("button", { name: lang === "en" ? "Retry" : "もう一度" })
    await visit(page, "auth-error", lang)
    const signIn = page.locator(".account .sign-in")
    await expect(signIn).toBeEnabled()
    await signIn.focus()
    await expect(signIn).toBeFocused()
    await page.keyboard.press("Enter")
    await failure("Couldn’t sign in.", "ログインできませんでした")
    await expect(toast()).toHaveCount(1)
    await expect(signIn).toBeFocused()
    await retry().click()
    await expect(trigger(page)).toBeVisible()
    await expect(toast()).toHaveCount(0)
    await openDeposit(page, lang, "keyboard")
    await closeDeposit(page, lang, !isMobile)

    page = await newPage()
    await visit(page, "logout-error", lang)
    const member = page.locator(".account-trigger")
    await member.click()
    await page
      .getByRole("menuitem", {
        name: lang === "en" ? "Sign out" : "ログアウト",
        exact: true,
      })
      .click()
    await failure("Couldn’t sign out.", "ログアウトできませんでした")
    await expect(member).toBeVisible()
    await retry().click()
    await expect(page.locator(".account .sign-in")).toBeVisible()
    await expect(toast()).toHaveCount(0)
  })
}

for (const action of ["Retry", "Close"] as const)
  test(`${action} on a failed sign-out works while the menu is still closing`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await visit(page, "logout-error", "en")
    await openMenu(page)
    const panel = page.locator("#site-menu-panel")
    await expect(panel).toHaveCSS("transform", "none")
    // Hold the exit where it starts, so the press lands inside it at any machine speed.
    await page.evaluate(() => {
      const panel = document.getElementById("site-menu-panel")!
      const hold = () => {
        if (panel.hasAttribute("data-open")) return requestAnimationFrame(hold)
        for (const motion of panel.getAnimations()) motion.pause()
      }
      requestAnimationFrame(hold)
    })
    await panel.getByRole("menuitem", { name: "Sign out" }).click()
    const toast = page.locator(".operation-toast")
    await expect(toast.getByRole("alert")).toHaveText("Couldn’t sign out.")
    await toast.getByRole("button", { name: action }).click()
    await expect(toast).toHaveCount(0)
    if (action === "Retry") {
      await expect(page.locator(".account .sign-in")).toBeVisible()
      await expect(panel.locator("#menu-account, #menu-sign-out")).toHaveText(["", ""])
    } else await expect(trigger(page)).toBeVisible()
    await panel.evaluate((element) => {
      for (const motion of element.getAnimations()) motion.play()
    })
    await expect(panel).toBeHidden()
  })

for (const held of [undefined, "mouse", "finger"] as const) {
  // LUS-169: the browser sends no click when the notice changes its place in the page between the press and the release.
  // A finger's click comes a moment after the release, and lands beside the button when the notice has moved by then.
  const when = held
    ? `when Add SOL's exit ends during the press of a ${held}`
    : "while Add SOL is still closing"
  test(`Close on a notice works ${when}`, async ({ context, browserName }) => {
    test.skip(held === "finger" && browserName !== "chromium", "Only Chromium can hold a touch")
    const page = await fixturePages(context)()
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }),
    )
    // Keep the phone's bottom sheet, with room for a global notice above the embedded-wallet guide.
    await page.setViewportSize({ width: 390, height: 1000 })
    await visit(page, "signed-in", "en")
    // The embedded fixture permits copying. Copy from the account menu to create a global notice.
    await trigger(page).click()
    await page.getByRole("menuitem", { name: "Copy address" }).click()
    await expect(page.locator(".operation-toast").getByRole("alert")).toContainText("Copy failed")
    await page.getByRole("menuitem", { name: "Add SOL" }).click()
    const opened = depositSheet(page, "en")
    await expect(opened.locator(".deposit-recipient")).toContainText("Luster wallet")
    await expect(opened.locator(".operation-toast").getByRole("alert")).toContainText("Copy failed")
    await opened.evaluate((sheet) =>
      Promise.allSettled(sheet.getAnimations().map((motion) => motion.finished)),
    )
    const exit = await opened.evaluateHandle((element) => {
      const sheet = element as HTMLDialogElement
      const motions: CSSTransition[] = []
      const paused = Promise.withResolvers<string | undefined>()
      const requested = new WeakSet<CSSTransition>()
      let surface: CSSTransition | undefined
      let backdrop: CSSTransition | undefined
      let frame = 0
      const describe = (motion: CSSTransition | undefined) =>
        `found=${!!motion}, playState=${motion?.playState ?? "n/a"}, pending=${motion?.pending ?? "n/a"}`
      const finish = (reason?: string) => {
        closing.disconnect()
        cancelAnimationFrame(frame)
        clearTimeout(deadline)
        paused.resolve(
          reason &&
            `${reason}. data-closing=${sheet.hasAttribute("data-closing")}. ` +
              `Sheet transform (${describe(surface)}). Backdrop opacity (${describe(backdrop)}).`,
        )
      }
      const hold = () => {
        if (!sheet.open || !sheet.isConnected) return finish("Add SOL closed before both pauses")
        const transitions = sheet.getAnimations({ subtree: true })
        surface = transitions.find(
          (motion): motion is CSSTransition =>
            motion instanceof CSSTransition &&
            motion.transitionProperty === "transform" &&
            (motion.effect as KeyframeEffect | null)?.target === sheet,
        )
        backdrop = transitions.find((motion): motion is CSSTransition => {
          if (!(motion instanceof CSSTransition) || motion.transitionProperty !== "opacity")
            return false
          const effect = motion.effect as KeyframeEffect | null
          // WebKit can report the backdrop on the dialog. At wider widths, distinguish the sheet's own fade.
          return effect?.pseudoElement === "::backdrop" || effect?.target === sheet
        })
        for (const motion of [surface, backdrop]) {
          if (!motion || requested.has(motion)) continue
          motion.pause()
          requested.add(motion)
        }
        if (
          surface?.playState === "paused" &&
          !surface.pending &&
          backdrop?.playState === "paused" &&
          !backdrop.pending
        ) {
          motions.push(surface, backdrop)
          return finish()
        }
        frame = requestAnimationFrame(hold)
      }
      // Observe closing before sending Escape and keep sampling until both pauses take effect.
      const closing = new MutationObserver(() => {
        if (!sheet.hasAttribute("data-closing")) return
        closing.disconnect()
        hold()
      })
      closing.observe(sheet, { attributeFilter: ["data-closing"] })
      const deadline = window.setTimeout(
        () => finish("Add SOL did not pause both transitions within 5s"),
        5_000,
      )
      return { sheet, motions, paused: paused.promise }
    })
    await page.keyboard.press("Escape")
    const failure = await exit.evaluate(({ paused }) => paused)
    expect(failure, failure).toBeUndefined()
    const closing = page.locator("dialog.sheet[data-closing]")
    const button = closing.locator(".operation-toast").getByRole("button", { name: "Close" })
    const presses = await button.evaluateHandle((element, { sheet }) => {
      const clicks = { count: 0, whileClosing: false }
      element.addEventListener("click", () => {
        clicks.count++
        clicks.whileClosing =
          sheet.open && sheet.hasAttribute("data-closing") && sheet.contains(element)
      })
      return clicks
    }, exit)
    if (held) {
      await button.hover()
      const { x, y, width, height } = (await button.boundingBox())!
      const touch = held === "finger" ? await context.newCDPSession(page) : undefined
      if (touch)
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
        })
      else await page.mouse.down()
      await exit.evaluate(async ({ motions }) => {
        for (const motion of motions) motion.finish()
        await Promise.all(motions.map((motion) => motion.finished))
        // Keep the pointer down through the next frame and any delayed sheet removal.
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50)))
      })
      await expect(closing).toBeVisible()
      if (touch) await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      else await page.mouse.up()
    } else await button.click()
    await expect.poll(() => presses.jsonValue()).toEqual({ count: 1, whileClosing: true })
    await expect(page.locator(".operation-toast")).toHaveCount(0)
    if (!held) {
      // Dismissing the notice does not cut the exit short.
      await expect(closing).toBeVisible()
      await exit.evaluate(({ motions }) => {
        for (const motion of motions) motion.play()
      })
    }
    await expect(page.locator("dialog.sheet")).toHaveCount(0)
    await expect(trigger(page)).toBeVisible()
  })
}

test("a failed sign-in remains available until the visitor dismisses it", async ({ page }) => {
  await page.clock.install()
  await visit(page, "auth-error", "en")
  const signIn = page.locator(".account .sign-in")
  await signIn.press("Enter")
  const toast = page.locator(".operation-toast")
  await expect(toast.getByRole("alert")).toHaveText("Couldn’t sign in.")
  await page.clock.runFor(9_000)
  await expect(toast.getByRole("alert")).toBeVisible()
  await toast.getByRole("button", { name: "Close" }).press("Enter")
  await expect(toast).toHaveCount(0)
  await expect(signIn).toBeFocused()
})

test("the previous session only reserves the width of the loading account button", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("luster-session-hint", "in"))
  await visit(page, "auth-loading", "en")
  const account = page.locator(".account")
  await expect(account.locator(".sk-pill")).toBeVisible()
  await expect(account).toHaveCSS("width", "40px")
  await expect(account.getByRole("button")).toHaveCount(0)
})

test("the saved width cannot show an account after a guest session resolves", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("luster-session-hint", "in"))
  await visit(page, "auth-out", "en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await expect(page.locator(".account")).toHaveCSS("width", "96px")
  await expect(trigger(page)).toHaveCount(0)
})

test("the guest header works when localStorage cannot be accessed", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get: () => {
        throw new DOMException("Blocked", "SecurityError")
      },
    })
  })
  await visit(page, "auth-out", "en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await expect(page.locator(".account")).toHaveCSS("width", "96px")
})

test("the home mark is preloaded and reused on every main route", async ({ page }) => {
  const asset = "/brand/mark-ink.svg"
  const transferred = () =>
    page.evaluate(
      (asset) =>
        performance
          .getEntriesByName(new URL(asset, location.href).href)
          .filter(
            (entry): entry is PerformanceResourceTiming =>
              entry instanceof PerformanceResourceTiming && entry.transferSize > 0,
          )
          .map((entry) => entry.initiatorType),
      asset,
    )
  let requests = 0
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === asset) requests++
  })
  await visit(page, "auth-in", "en")
  await expect(trigger(page)).toBeVisible()
  await page.waitForLoadState("load")
  await expect(page.locator(`link[rel=preload][href="${asset}"]`)).toHaveCount(1)
  // Chrome can report a separate cache hit for the CSS mask without transferring it.
  await expect.poll(transferred).toEqual(["link"])
  const initialRequests = requests
  const sameDocument = await markDocument(page)
  for (const path of ["/market", "/profile", "/"]) {
    await page.locator(`#main-navigation a[data-locale-path="${path}"]`).click()
    await expect.poll(() => new URL(page.url()).pathname).toBe(path)
    await expect(trigger(page)).toBeVisible()
    expect(requests).toBe(initialRequests)
  }
  expect(await sameDocument()).toBe(true)
  expect(await transferred()).toEqual(["link"])
})

test("the signed-in avatar stays the same across routes and a reload", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 })
  // A route change within this fixture drops the review query, so the reload uses its default wallet.
  await visit(page, "signed-in", "en")
  const avatar = trigger(page).locator(".account-avatar")
  const icon = avatar.locator(":scope > div")
  await expect(avatar).toHaveCSS("width", "40px")
  await expect(icon).toHaveCSS("width", "33px")
  await expect(icon).toHaveCSS("height", "33px")
  const renderedGraphic = () =>
    avatar.evaluate((slot) => {
      const svg = slot.querySelector(":scope > div > svg")
      if (!svg?.querySelector("rect[fill][transform]")) return null
      const { width, height } = svg.getBoundingClientRect()
      if (!width || !height || getComputedStyle(svg).visibility !== "visible") return null
      return svg.outerHTML
    })
  await expect.poll(renderedGraphic).toEqual(expect.any(String))
  const graphic = await renderedGraphic()
  await page.locator('#main-navigation a[data-locale-path="/market"]').click()
  await expect(page).toHaveURL(/\/market\?lang=en$/)
  await expect.poll(renderedGraphic).toBe(graphic)
  await page.reload()
  await expect.poll(renderedGraphic).toBe(graphic)

  await visit(page, "result", "en", "/profile")
  await expect.poll(renderedGraphic).toBe(graphic)
  await page.evaluate(() => document.dispatchEvent(new Event("design-review:switch-wallet")))
  await expect
    .poll(async () => {
      const next = await renderedGraphic()
      return next !== null && next !== graphic
    })
    .toBe(true)

  await visit(page, "auth-no-wallet", "en", "/profile")
  await expect(avatar.locator(":scope > svg")).toBeVisible()
  expect(await renderedGraphic()).toBeNull()
})

test("the menu takes focus from both of its buttons and closes without moving the page", async ({
  page,
  isMobile,
}) => {
  for (const width of isMobile ? [390, 360] : [1440]) {
    await page.setViewportSize({ width, height: isMobile ? 844 : 1000 })
    await visit(page, "signed-in", "en", "/market")
    const account = trigger(page)
    const menu = page.getByRole("button", { name: "Menu", exact: true })
    const panel = headerMenu(page)
    const press = async (opener: Locator) => {
      const box = (await opener.boundingBox())!
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      if (isMobile) await page.touchscreen.tap(x, y)
      else await page.mouse.click(x, y)
    }
    await expect(account).toBeEnabled()
    await expect(menu).toBeEnabled()
    await expect(page.locator("#content .market-catalog")).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, 320))
    expect(await page.evaluate(() => window.scrollY)).toBe(320)

    for (const opener of [menu, account]) {
      const first = panel.getByRole("menuitem", {
        name: !isMobile && opener === menu ? /^Docs/ : /^Copy address$/,
      })
      await opener.evaluate((button) => button.focus({ preventScroll: true }))
      await page.keyboard.press("ArrowDown")
      await expect(first).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(panel).toBeHidden()
      await expect(opener).toBeFocused()

      await press(opener)
      await expect(first).toBeFocused()
      const [box, button] = await Promise.all([panel.boundingBox(), opener.boundingBox()])
      if (isMobile) expect(box).toMatchObject({ x: 0, width })
      else expect(box!.x + box!.width).toBeCloseTo(button!.x + button!.width, 0)
      await page.mouse.click(4, 24)
      await expect(panel).toBeHidden()
      await expect(opener).toHaveAttribute("aria-expanded", "false")
      await expect(opener).toBeFocused()
    }
    expect(await page.evaluate(() => window.scrollY)).toBe(320)
  }
})

for (const name of ["Menu", "Account"] as const) {
  test(`closing the ${name} menu from Sort & filter preserves dialog focus`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "On a phone the open menu covers Sort & filter")
    await visit(page, "signed-in", "en", "/market")
    const opener = name === "Menu" ? page.getByRole("button", { name, exact: true }) : trigger(page)
    const panel = headerMenu(page)
    const sort = page.getByRole("button", { name: "Sort & filter", exact: true })
    await expect(opener).toBeEnabled()
    await expect(sort).toBeEnabled()
    await opener.press("ArrowDown")
    await expect(panel).toBeVisible()

    await sort.click()
    const dialog = page.getByRole("dialog", { name: "Sort & filter" })
    await expect(dialog).toBeVisible()
    await expect(panel).toBeHidden()
    await expect(dialog.locator(":focus")).toHaveCount(1)
  })
}

test("new notifications stack above earlier errors and reveal them when space opens", async ({
  page,
}) => {
  await page.goto(new URL("/?review=notices&lang=en", review).href)
  await page.getByRole("button", { name: "Show sample notifications" }).click()
  const notices = page.locator(".operation-toast")
  await expect(notices).toHaveCount(3)
  await expect(notices.nth(0).getByRole("status")).toContainText("Address copied")
  await expect(notices.nth(1).getByRole("alert")).toHaveText("Couldn’t sign out.")
  await expect(notices.nth(2).getByRole("status")).toContainText("A longer example notification")
  await notices.first().getByRole("button", { name: "Close" }).press("Enter")
  await expect(notices).toHaveCount(3)
  await expect(notices.last().getByRole("alert")).toHaveText("Couldn’t sign in.")
})

test("persistent errors leave the menu operable by pointer from both of its buttons", async ({
  page,
}) => {
  await page.clock.install()
  await visit(page, "notices", "en")
  await page.getByRole("button", { name: "Show sample notifications" }).click()
  await page.clock.runFor(8600)
  const errors = page.locator(".operation-toast").getByRole("alert")
  await expect(errors).toHaveCount(2)
  await openLanguageMenu(page)
  await page
    .locator("#site-menu-panel")
    .getByRole("menuitem", { name: "日本語" })
    .click({ timeout: 3000 })
  await expect(page.locator("html")).toHaveAttribute("lang", "ja")
  await expect(page.getByRole("button", { name: message("Menu", "ja") })).toBeFocused()
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} } }),
  )
  await trigger(page).click()
  await page.getByRole("menuitem", { name: message("Copy address", "ja") }).click({ timeout: 3000 })
  await expect(
    page.getByRole("status").filter({ hasText: message("Address copied", "ja") }),
  ).toBeVisible()
  await expect(errors).toHaveCount(2)
  await trigger(page).click()
  await page.getByRole("menuitem", { name: message("Your coins", "ja") }).click({ timeout: 3000 })
  await expect(page).toHaveURL(/\/profile\?lang=ja/)
})

test("a queued error uses the current language when brought back by keyboard", async ({ page }) => {
  await page.clock.install()
  await visit(page, "notices", "en")
  const sample = page.getByRole("button", { name: "Show sample notifications" })
  await sample.press("Enter")
  const notices = page.locator(".operation-toast")
  await expect(notices).toHaveCount(3)
  await page.getByRole("button", { name: "Menu", exact: true }).press("Enter")
  const japanese = page.locator("#site-menu-panel").getByRole("menuitem", { name: "日本語" })
  await languageRow(page).press("Enter")
  await japanese.focus()
  await page.keyboard.press("Enter")
  await expect(page.locator("html")).toHaveAttribute("lang", "ja")
  await notices
    .first()
    .getByRole("button", { name: message("Close", "ja") })
    .press("Enter")
  await page.clock.runFor(180)
  await expect(notices).toHaveCount(3)
  const restored = notices.last()
  await expect(restored.getByRole("alert")).toHaveText(message("Couldn’t sign in.", "ja"), {
    timeout: 3000,
  })
  await expect(restored.getByRole("button", { name: message("Close", "ja") })).toBeVisible()
  await expect(restored.locator(".toast-title")).toHaveAttribute(
    "title",
    message("Couldn’t sign in.", "ja"),
  )
  await expect(sample).toBeFocused()
})

async function expectHitTargets(targets: Locator) {
  for (const target of await targets.all()) {
    await expect(target).toBeVisible()
    await expect
      .poll(() =>
        target.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect()
          return node.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        }),
      )
      .toBe(true)
  }
}

test("notices stay below the open menu, and those without room wait for it to close", async ({
  page,
  isMobile,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.install()
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 })
  await visit(page, "notices", "en")
  await page.getByRole("button", { name: "Show sample notifications" }).press("Enter")
  const notices = page.locator(".operation-toast")
  const closes = notices.getByRole("button", { name: "Close" })
  const menu = headerMenu(page)
  await expect(notices).toHaveCount(3)
  const closed = (await notices.first().boundingBox())!
  const errors = notices.getByRole("alert")

  for (const opener of [trigger(page), page.getByRole("button", { name: "Menu", exact: true })]) {
    await opener.click()
    await expect(menu).toBeVisible()
    const panel = (await menu.boundingBox())!
    const end = isMobile
      ? (await page.locator("#main-navigation").boundingBox())!.y
      : page.viewportSize()!.height
    const first = (await notices.first().boundingBox())!
    expect(first.x).toBeCloseTo(closed.x, 0)
    expect(first.width).toBeCloseTo(closed.width, 0)
    expect(first.y - (panel.y + panel.height)).toBeCloseTo(isMobile ? 8 : 12, 0)
    const last = (await notices.last().boundingBox())!
    expect(last.y + last.height).toBeLessThanOrEqual(end)
    await expectHitTargets(menu.getByRole("menuitem"))
    await expectHitTargets(closes)
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await expect(notices).toHaveCount(3)
    expect((await notices.first().boundingBox())!.y).toBeCloseTo(closed.y, 0)
  }

  // Too low for any notice under the menu: they all wait, and their time stands still.
  await page.setViewportSize({ width: isMobile ? 390 : 1440, height: isMobile ? 664 : 366 })
  await openMenu(page)
  await expect(menu).toBeVisible()
  await expect(notices).toHaveCount(0)
  await page.clock.runFor(20_000)
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  await expect(notices).toHaveCount(3)
  await page.clock.runFor(9_000)
  await expect(notices).toHaveCount(2)
  await expect(errors).toHaveCount(2)

  // A press on a notice is not a press outside the menu.
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 })
  await openMenu(page)
  await expect(menu).toBeVisible()
  await closes.first().click()
  await expect(notices).toHaveCount(1)
  await expect(page.locator(".menu-trigger")).toHaveAttribute("aria-expanded", "true")
  await expect(menu).toBeVisible()
})

test("opening a header menu moves the stack down in 220ms and returns in 150ms", async ({
  page,
}) => {
  await visit(page, "notices", "en")
  await page.getByRole("button", { name: "Show sample notifications" }).press("Enter")
  const stack = page.locator(".toast-stack")
  const closed = (await stack.boundingBox())!.y
  await page.getByRole("button", { name: "Menu", exact: true }).press("Enter")
  await expect(stack).toHaveCSS("transition-property", "translate")
  await expect(stack).toHaveCSS("transition-duration", "0.22s")
  await expect.poll(async () => (await stack.boundingBox())!.y).toBeGreaterThan(closed + 100)
  await page.keyboard.press("Escape")
  await expect(stack).toHaveCSS("transition-duration", "0.15s")
  await expect.poll(async () => (await stack.boundingBox())!.y).toBeCloseTo(closed, 0)
})

test("focus and hover both pause the same remaining time while reduced motion keeps the fade", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "Hover requires a pointer")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.install()
  await page.goto(new URL("/?review=notices&lang=en", review).href)
  const button = page.getByRole("button", { name: "Show sample notifications" })
  await button.click()
  const notice = page.locator(".operation-toast").filter({ hasText: "Address copied" })
  const card = notice.locator(".toast-card")
  await expect(card).toHaveCSS("animation-duration", "0.22s")
  await page.clock.runFor(2000)
  await expect(card).toHaveCSS("opacity", "1")
  const offset = await card.evaluate((node) => {
    const transform = getComputedStyle(node).transform
    const matrix = new DOMMatrixReadOnly(transform === "none" ? undefined : transform)
    return { x: matrix.m41, y: matrix.m42 }
  })
  expect(offset).toEqual({ x: 0, y: 0 })
  await notice.hover()
  await notice.getByRole("button", { name: "Close" }).focus()
  await page.mouse.move(0, 0)
  await page.clock.runFor(4000)
  await expect(notice).toBeVisible()
  await notice.hover()
  await button.focus()
  await page.clock.runFor(5000)
  await expect(notice).toBeVisible()
  await page.mouse.move(0, 0)
  await page.clock.runFor(2500)
  await expect(notice).toBeVisible()
  await page.clock.runFor(1200)
  await expect(notice).toHaveCount(0)
})

test("long notices take two lines, keep their full text and expire at the eight-second limit", async ({
  page,
}) => {
  await page.clock.install()
  await page.goto(new URL("/?review=notices&lang=en", review).href)
  await page.getByRole("button", { name: "Show sample notifications" }).press("Enter")
  const notice = page
    .locator(".operation-toast")
    .filter({ hasText: "A longer example notification" })
  const title = "A longer example notification to review truncation on narrow screens"
  await expect(notice.getByRole("status")).toContainText(title)
  const heading = notice.locator(".toast-title")
  await expect(heading).toHaveCSS("-webkit-line-clamp", "2")
  await expect(heading).toHaveAttribute("title", title)
  const lines = await heading.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const line = parseFloat(getComputedStyle(element).lineHeight)
    return {
      shown: Math.round(element.getBoundingClientRect().height / line),
      needed: new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size,
    }
  })
  expect(lines).toEqual({ shown: 2, needed: 2 })
  await page.clock.runFor(7500)
  await expect(notice).toBeVisible()
  await page.clock.runFor(800)
  await expect(notice).toHaveCount(0)
  await expect(page.locator(".operation-toast").getByRole("alert")).toHaveCount(2)
})

test("a pending address copy leaves a reopened menu alone", async ({ page }) => {
  await visit(page, "signed-in", "en")
  const clipboard = await page.evaluateHandle(() => {
    const pending = Promise.withResolvers<void>()
    const writes: string[] = []
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText(value: string) {
          writes.push(value)
          return writes.length === 1 ? pending.promise : Promise.resolve()
        },
      },
    })
    return { writes, finish: pending.resolve }
  })
  const account = trigger(page)
  const menu = headerMenu(page)
  const copy = menu.getByRole("menuitem", { name: "Copy address" })
  const notices = page.locator(".operation-toast")

  await account.press("Enter")
  await expect(copy).toBeFocused()
  await page.keyboard.press("Enter")
  expect(await clipboard.evaluate(({ writes }) => writes)).toHaveLength(1)
  await page.keyboard.press("Escape")
  await expect(page.locator("#site-menu-panel")).toBeHidden()
  await expect(account).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(copy).toBeFocused()

  await clipboard.evaluate(({ finish }) => finish())
  await expect(copy).toBeFocused({ timeout: 3000 })
  await expect(notices).toHaveCount(0)

  await page.keyboard.press("Enter")
  await expect(menu).toBeHidden()
  await expect(account).toBeFocused()
  await expect(notices.getByRole("status")).toContainText("Address copied")
})

test("focus returns to the menu when resizing hides every notification", async ({
  page,
  isMobile,
}) => {
  const width = isMobile ? 390 : 1440
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize({ width, height: 1000 })
  await visit(page, "notices", "en")
  await page.getByRole("button", { name: "Show sample notifications" }).press("Enter")
  const notices = page.locator(".operation-toast")
  await trigger(page).press("Enter")
  const menu = headerMenu(page)
  const firstRow = menu.getByRole("menuitem", { name: "Copy address" })
  await expect(firstRow).toBeFocused()
  const close = notices.first().getByRole("button", { name: "Close" })
  await close.focus()
  await expect(close).toBeFocused()

  await page.setViewportSize({ width, height: isMobile ? 664 : 314 })
  await expect(notices).toHaveCount(0)
  await expect(firstRow).toBeFocused({ timeout: 3000 })
  await page.keyboard.press("ArrowDown")
  const add = menu.getByRole("menuitem", { name: "Add SOL" })
  await expect(add).toBeFocused()

  await page.setViewportSize({ width, height: 1000 })
  await expect(close).toBeVisible()
  await page.setViewportSize({ width, height: isMobile ? 664 : 314 })
  await expect(notices).toHaveCount(0)
  await expect(add).toBeFocused()
})
