import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test"

import { message } from "../src/i18n/messages"
import { locales, type Locale } from "../src/i18n/preferences"
import { openLanguageMenu } from "./site-menu"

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

/** Opens the deposit sheet from the address menu, the header's only route to it. */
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
      .locator("#account-menu")
      .evaluate((menu) =>
        Promise.all(
          [menu, menu.closest("dialog")].flatMap(
            (element) => element?.getAnimations().map((motion) => motion.finished) ?? [],
          ),
        ),
      )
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

async function closeDeposit(page: Page, lang: Locale) {
  await page.keyboard.press("Escape")
  await expect(depositSheet(page, lang)).toBeHidden()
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
    await closeDeposit(page, lang)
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
        lang === "en" ? "SIGN IN" : "サインイン",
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
        await expect(page.getByRole("menuitemradio")).toHaveCount(4)
      }
    }
  })

  test(`operation failures show once and remain operable in a sheet in ${lang}`, async ({
    context,
    isMobile,
  }) => {
    const newPage = fixturePages(context)
    let page = await newPage()
    const openPayment = async (
      state: "quote-error" | "payment-error",
      failure?: "balance" | "unconfirmed",
    ) => {
      const url = new URL("/", review)
      url.search = new URLSearchParams({ pay: "1", review: state, lang }).toString()
      if (failure) url.searchParams.set("failure", failure)
      page = await newPage()
      // Leave room above Pay to exercise its notice actions. Clipped viewports have separate tests.
      await page.setViewportSize({ width: isMobile ? 390 : 1440, height: 1440 })
      await page.goto(url.href)
    }
    const toast = () => page.locator(".operation-toast")
    const failure = (en: string, ja: string) =>
      expect(toast().getByRole("alert")).toHaveText(lang === "en" ? en : ja)
    const retry = () => toast().getByRole("button", { name: lang === "en" ? "Retry" : "もう一度" })
    const close = () => toast().getByRole("button", { name: lang === "en" ? "Close" : "閉じる" })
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
    await closeDeposit(page, lang)

    page = await newPage()
    await visit(page, "logout-error", lang)
    const member = page.locator(".account-trigger")
    await member.click()
    await page.getByRole("menuitem", { name: message("Sign out", lang) }).click()
    await failure("Couldn’t sign out.", "ログアウトできませんでした")
    await expect(member).toBeVisible()
    await retry().click()
    await expect(page.locator(".account .sign-in")).toBeVisible()
    await expect(toast()).toHaveCount(0)

    await openPayment("quote-error")
    const sheet = () => page.locator("dialog[open]")
    await failure("Couldn’t get a quote.", "見積もりを取得できませんでした")
    await expect(sheet().locator(".quote [role=alert]")).toHaveCount(0)
    await sheet()
      .getByRole("button", { name: message("Quote again", lang) })
      .click()
    await failure("Couldn’t get a quote.", "見積もりを取得できませんでした")
    await expect(sheet().locator(".operation-toast")).toBeVisible()
    await retry().focus()
    await page.keyboard.press("Enter")
    await failure("Couldn’t get a quote.", "見積もりを取得できませんでした")
    await expect(toast()).toHaveCount(1)
    await close().click()
    await expect(toast()).toHaveCount(0)
    await expect(sheet()).toBeVisible()

    await openPayment("payment-error")
    await sheet().getByRole("button", { name: "Simulate payment" }).click()
    await failure("Payment didn’t go through.", "支払いを完了できませんでした")
    await expect(sheet().locator(".operation-toast")).toBeVisible()
    await expect(sheet().locator('.wallet-status[data-tone="warn"]')).toHaveCount(0)
    await retry().click()
    await failure("Payment didn’t go through.", "支払いを完了できませんでした")
    await expect(toast()).toHaveCount(1)
    await expect(sheet().locator('.wallet-status[data-tone="warn"]')).toHaveCount(0)
    await close().focus()
    await page.keyboard.press("Enter")
    await expect(toast()).toHaveCount(0)

    await openPayment("payment-error", "balance")
    await sheet().getByRole("button", { name: "Simulate payment" }).click()
    await expect(sheet().locator(".operation-inline").getByRole("alert")).toHaveText(
      lang === "en"
        ? "Your balance is too low, so no payment or draw happened."
        : "残高が不足しています。支払いも抽選も行われていません。",
    )
    await expect(sheet().locator(".operation-inline button")).toHaveCount(0)
    await expect(toast()).toHaveCount(0)

    await openPayment("payment-error", "unconfirmed")
    const check = sheet().getByRole("button", {
      name: lang === "en" ? "Check payment status" : "支払い状況を確認",
    })
    await check.click()
    await failure(
      "We couldn’t confirm the payment. Check payment status.",
      "支払い結果を確認できませんでした。支払い状況を確認してください。",
    )
    await expect(retry()).toHaveCount(0)
    await expect(sheet().locator(".operation-inline").getByRole("alert")).toHaveText(
      message("We couldn’t confirm the payment. Check payment status.", lang),
    )
    await expect(sheet().locator(".operation-inline button")).toHaveCount(0)
    await expect(check).toBeEnabled()
    await expect(sheet().locator('.wallet-status[data-tone="warn"]')).toHaveCount(0)

    page = await newPage()
    await visit(page, "draw-error", lang)
    const draw = page.locator("#m-action button")
    await draw.click()
    await page.getByRole("button", { name: /Cancel|キャンセル/ }).click()
    await expect(toast()).toHaveCount(0)
    await draw.click()
    await page.getByRole("button", { name: /Approve|承認/ }).click()
    await failure("Couldn’t complete the draw.", "ガチャを引けませんでした")
    await expect(toast()).toHaveCount(1)
    await page.locator('#main-navigation a[data-locale-path="/market"]').click()
    await expect(page).toHaveURL(/\/market/)
    await expect(toast()).toHaveCount(1)
  })
}

for (const action of ["Retry", "Close"] as const) {
  test(`${action} on a notice works while the account sheet is still closing`, async ({
    context,
  }) => {
    const page = await fixturePages(context)()
    // The account opens as a sheet at phone widths only.
    await page.setViewportSize({ width: 390, height: 844 })
    await visit(page, "logout-error", "en")
    await trigger(page).click()
    // Hold the exit where it starts, so the tap lands inside it at any machine speed.
    await page.evaluate(() => {
      const hold = () => {
        const sheet = document.querySelector("dialog.sheet[data-closing]")
        if (!sheet) return requestAnimationFrame(hold)
        for (const motion of sheet.getAnimations({ subtree: true }))
          if (motion instanceof CSSTransition) motion.pause()
      }
      requestAnimationFrame(hold)
    })
    await page.getByRole("menuitem", { name: "Sign out" }).click()
    const closing = page.locator("dialog.sheet[data-closing]")
    const button = closing.locator(".operation-toast").getByRole("button", { name: action })
    const presses = await button.evaluateHandle((element) => {
      const count = { value: 0 }
      element.addEventListener("click", () => count.value++)
      return count
    })
    await button.click()
    expect(await presses.evaluate((count) => count.value)).toBe(1)
    await expect(page.locator(".operation-toast")).toHaveCount(0)
    if (action === "Retry") {
      await expect(page.locator(".account .sign-in")).toBeVisible()
    } else {
      // Dismissing the notice neither retries the sign-out nor cuts the exit short.
      await expect(closing).toBeVisible()
      await closing.evaluate((sheet) => {
        for (const motion of sheet.getAnimations({ subtree: true })) motion.play()
      })
      await expect(trigger(page)).toBeVisible()
    }
    await expect(page.locator("dialog.sheet")).toHaveCount(0)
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
  const start = await page.evaluate(() => performance.timeOrigin)
  for (const path of ["/market", "/profile", "/"]) {
    await page.locator(`#main-navigation a[data-locale-path="${path}"]`).click()
    await expect.poll(() => new URL(page.url()).pathname).toBe(path)
    await expect(trigger(page)).toBeVisible()
    expect(requests).toBe(initialRequests)
  }
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start)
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
  await expect(icon).toHaveCSS("width", "36px")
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
  await trigger(page).click()
  const identity = page.locator("#account-menu .account-avatar")
  await expect(identity).toHaveCSS("width", "32px")
  await expect(identity.locator(":scope > div")).toHaveCSS("width", "28px")
  await page.keyboard.press("Escape")
  await expect(identity).toBeHidden()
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

test("the header menus hand off focus and close without moving the page", async ({
  page,
  isMobile,
}) => {
  for (const width of isMobile ? [390, 360] : [1440]) {
    await page.setViewportSize({ width, height: isMobile ? 844 : 1000 })
    await visit(page, "signed-in", "en", "/market")
    const account = trigger(page)
    const menu = page.getByRole("button", { name: "Menu", exact: true })
    const language = page.getByRole("menuitem", { name: "Language: English", exact: true })
    const copy = page.getByRole("menuitem", { name: "Copy address", exact: true })
    const openWithKey = async (opener: Locator) => {
      await opener.evaluate((button) => button.focus({ preventScroll: true }))
      await page.keyboard.press("ArrowDown")
    }
    const openWithPointer = async (opener: Locator) => {
      const box = await opener.boundingBox()
      expect(box).not.toBeNull()
      const [x, y] = [box!.x + box!.width / 2, box!.y + box!.height / 2]
      if (isMobile) await page.touchscreen.tap(x, y)
      else await page.mouse.click(x, y)
    }
    await expect(account).toBeEnabled()
    await expect(menu).toBeEnabled()
    await expect(page.locator("#content .market-catalog")).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, 320))
    expect(await page.evaluate(() => window.scrollY)).toBe(320)

    await openWithKey(menu)
    await expect(language).toBeFocused()
    await openWithPointer(account)
    await expect(menu).toHaveAttribute("aria-expanded", "false")
    await expect(copy).toBeFocused()

    if (isMobile) {
      const sheet = page.getByRole("dialog", { name: "Account", exact: true })
      await expect(sheet).toBeVisible()
      await page.touchscreen.tap(8, 8)
      await expect(sheet).toBeHidden()
      await openWithKey(account)
      await page.keyboard.press("Escape")
      await expect(sheet).toBeHidden()
      await expect(account).toBeFocused()
      await openWithPointer(menu)
    } else {
      const [panel, bar] = await Promise.all([
        page.getByRole("menu", { name: "Account", exact: true }).boundingBox(),
        page.locator(".bar").boundingBox(),
      ])
      expect(panel!.x + panel!.width).toBeCloseTo(bar!.x + bar!.width, 0)
      expect(panel!.x).toBeGreaterThanOrEqual(0)
      await page.mouse.click(4, 24)
      await expect(account).toHaveAttribute("aria-expanded", "false")
      await expect(account).toBeFocused()
      await openWithKey(account)
      await expect(copy).toBeFocused()
      await openWithPointer(menu)
      await expect(account).toHaveAttribute("aria-expanded", "false")
    }
    await expect(language).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(menu).toBeFocused()
    expect(await page.evaluate(() => window.scrollY)).toBe(320)
  }
})

for (const name of ["Menu", "Account"] as const) {
  test(`closing the ${name} menu from Sort & filter preserves dialog focus`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "Mobile Account is a modal sheet")
    await visit(page, "signed-in", "en", "/market")
    const opener = name === "Menu" ? page.getByRole("button", { name, exact: true }) : trigger(page)
    const panel = page.getByRole("menu", { name, exact: true })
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
  await expect(notices.nth(1).getByRole("alert")).toHaveText("Couldn’t complete the draw.")
  await expect(notices.nth(2).getByRole("status")).toContainText("A longer example notification")
  await notices.first().getByRole("button", { name: "Close" }).press("Enter")
  await expect(notices).toHaveCount(3)
  await expect(notices.last().getByRole("alert")).toHaveText("Couldn’t sign in.")
})

test("persistent errors leave the account and language menus operable by pointer", async ({
  page,
}) => {
  await page.clock.install()
  await visit(page, "notices", "en")
  await page.getByRole("button", { name: "Show sample notifications" }).click()
  await page.clock.runFor(8600)
  const errors = page.locator(".operation-toast").getByRole("alert")
  await expect(errors).toHaveCount(2)
  await openLanguageMenu(page)
  await page.getByRole("menuitemradio", { name: "日本語" }).click({ timeout: 3000 })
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
  await expect(page.getByRole("menuitem", { name: "Language: English" })).toBeFocused()
  await page.keyboard.press("ArrowRight")
  const japanese = page.getByRole("menuitemradio", { name: "日本語" })
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("menuitemradio", { name: "English" })).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(japanese).toBeFocused()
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

test("three notices preserve menu and toast hit targets and respect reduced motion", async ({
  page,
  isMobile,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.install()
  await visit(page, "notices", "en")
  await page.getByRole("button", { name: "Show sample notifications" }).press("Enter")
  const notices = page.locator(".operation-toast")
  const closes = notices.getByRole("button", { name: "Close" })
  const account = isMobile
    ? page.getByRole("dialog", { name: "Account" })
    : page.getByRole("menu", { name: "Account" })
  await expect(notices).toHaveCount(3)
  const closed = (await notices.first().boundingBox())!
  async function expectPlacement(menu: Locator, row: "menuitem" | "menuitemradio") {
    const panel = (await menu.boundingBox())!
    const toast = (await notices.first().boundingBox())!
    expect(toast.x).toBeCloseTo(closed.x, 0)
    expect(toast.width).toBeCloseTo(closed.width, 0)
    if (menu === account && isMobile) {
      expect(toast.y).toBeCloseTo(closed.y, 0)
      const last = (await notices.last().boundingBox())!
      expect(last.y + last.height).toBeLessThanOrEqual(panel.y)
    } else expect(toast.y - (panel.y + panel.height)).toBeCloseTo(isMobile ? 8 : 12, 0)
    await expect(notices).toHaveCount(3)
    await expect(menu.getByRole(row)).toHaveCount(4)
    await expectHitTargets(menu.getByRole(row))
    await expectHitTargets(closes)
  }

  await trigger(page).click()
  await expect(account).toBeVisible()
  await expectPlacement(account, "menuitem")
  await closes.first().click()
  await page.clock.runFor(180)
  await expect(account).toBeVisible()
  await expect(notices.last().getByRole("alert")).toHaveText("Couldn’t sign in.")
  await account.getByRole("menuitem", { name: "Add SOL" }).focus()
  await page.keyboard.press("Escape")
  await expect(account).toBeHidden()
  await expect(notices).toHaveCount(3)

  await openLanguageMenu(page)
  const language = page.getByRole("menu", { name: "Menu", exact: true })
  await expect(language).toBeVisible()
  await expectPlacement(language, "menuitemradio")
  await closes.first().click()
  await page.clock.runFor(180)
  await expect(language).toBeVisible()
  await language.getByRole("menuitemradio", { name: "English" }).focus()
  await page.keyboard.press("Escape")
  await expect(language).toBeHidden()
  await expect(notices).toHaveCount(2)
  expect((await notices.first().boundingBox())!.y).toBeCloseTo(closed.y, 0)
})

test("opening a header menu moves the stack down in 220ms and returns in 150ms", async ({
  page,
}) => {
  await visit(page, "notices", "en")
  await page.getByRole("button", { name: "Show sample notifications" }).press("Enter")
  const stack = page.locator(".toast-stack")
  const closed = (await stack.boundingBox())!.y
  await page.getByRole("button", { name: "Menu", exact: true }).press("Enter")
  await page.keyboard.press("ArrowRight")
  await expect(stack).toHaveCSS("transition-property", "translate")
  await expect(stack).toHaveCSS("transition-duration", "0.22s")
  await expect.poll(async () => (await stack.boundingBox())!.y).toBeGreaterThan(closed + 100)
  await page.keyboard.press("Escape")
  await expect(stack).toHaveCSS("transition-duration", "0.15s")
  await expect.poll(async () => (await stack.boundingBox())!.y).toBeCloseTo(closed, 0)
})

const paymentExample = () => new URL("/?pay=1&review=payment-error&lang=en", review).href
const paymentFailure = "Payment didn’t go through."

for (const width of [390, 640, 700, 767]) {
  test(`Pay failure is fully visible immediately in a short ${width}px sheet`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile !== (width === 390), "Use the matching desktop or phone context")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width, height: width === 390 ? 844 : 740 })
    for (const expanded of [false, true]) {
      await page.goto(paymentExample())
      const payment = page.getByRole("dialog", { name: "Pay with a token" })
      const attempt = payment.getByRole("button", { name: "Simulate payment" })
      const alert = payment.locator(".operation-inline").getByRole("alert")
      const retry = payment.getByRole("button", { name: "Retry", exact: true })
      const history = payment.locator(".paid-mine")
      const summary = history.locator("summary")
      const close = payment.getByRole("button", { name: "Close" })
      await expect(payment.getByRole("region", { name: "Quote", exact: true })).toBeVisible()
      if (expanded) await summary.click()
      expect(await history.evaluate((node: HTMLDetailsElement) => node.open)).toBe(expanded)
      await expect(alert).toHaveCount(0)
      await attempt.click()

      await expect(alert).toHaveText(paymentFailure)
      await expect(alert).toBeInViewport({ ratio: 1, timeout: 2500 })
      await expect(retry).toBeInViewport({ ratio: 1, timeout: 2500 })
      await expectHitTargets(alert)
      await expectHitTargets(retry)
      await expectHitTargets(close)
      await expect(page.locator(".operation-toast")).toHaveCount(0)

      const warning = (await payment.locator(".operation-inline").boundingBox())!
      const button = (await attempt.boundingBox())!
      const draws = (await history.boundingBox())!
      expect(button.y - (warning.y + warning.height)).toBeGreaterThanOrEqual(12)
      expect(draws.y - (button.y + button.height)).toBeGreaterThanOrEqual(12)
      const oldRetry = await retry.elementHandle()
      await retry.click()
      expect(await oldRetry!.evaluate((element) => element.isConnected)).toBe(false)
      await expect(alert).toHaveText(paymentFailure)
      await expect(retry).toBeInViewport({ ratio: 1 })

      await summary.click()
      expect(await history.evaluate((node: HTMLDetailsElement) => node.open)).toBe(!expanded)
      await close.click()
      await expect(payment).toBeHidden()
      await expect(page.locator(".operation-toast").getByRole("alert")).toHaveText(paymentFailure)
    }
  })
}

for (const width of [640, 700, 767]) {
  test(`Pay Retry stays above paid draws in a short ${width}px sheet`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "Use the actual intermediate-width desktop viewport")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width, height: 740 })
    await page.goto(paymentExample())
    const payment = page.getByRole("dialog", { name: "Pay with a token" })
    const body = payment.locator(".sheet-body")
    const attempt = payment.getByRole("button", { name: "Simulate payment" })
    const feedback = payment.locator(".operation-inline")
    const retry = feedback.getByRole("button", { name: "Retry" })
    const history = payment.locator(".paid-mine")
    const summary = history.locator("summary")

    await expect(payment.getByRole("region", { name: "Quote", exact: true })).toBeVisible()
    await attempt.click()
    await expect(feedback.getByRole("alert")).toHaveText(paymentFailure)
    await expect(summary).toHaveText("Your paid draws")
    await expect(page.locator(".operation-toast")).toHaveCount(0)

    for (const expanded of [false, true]) {
      if (expanded) await summary.click()
      expect(await history.evaluate((element: HTMLDetailsElement) => element.open)).toBe(expanded)
      await body.evaluate((element) => element.scrollTo(0, element.scrollHeight))
      expect(await body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
      await expect(summary).toBeInViewport()
      await expect(retry).toBeInViewport()

      const button = (await attempt.boundingBox())!
      const warning = (await feedback.boundingBox())!
      const draws = (await history.boundingBox())!
      expect
        .soft(button.y - (warning.y + warning.height), "space before payment")
        .toBeGreaterThanOrEqual(12)
      expect
        .soft(draws.y - (button.y + button.height), "space above paid draws")
        .toBeGreaterThanOrEqual(12)
      await expectHitTargets(retry)

      const oldRetry = await retry.elementHandle()
      await retry.click({ timeout: 5000 })
      expect(await oldRetry!.evaluate((element) => element.isConnected)).toBe(false)
      await expect(feedback.getByRole("alert")).toHaveText(paymentFailure)
    }

    await payment.getByRole("button", { name: "Close" }).click()
    await expect(payment).toBeHidden()
    await expect(page.locator(".operation-toast").getByRole("alert")).toHaveText(paymentFailure)
  })
}

for (const width of [1440, 1280, 1024, 768, 390]) {
  test(`Pay keeps its controls reachable with a notice at ${width}px`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile !== (width === 390), "Use the matching desktop or phone context")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width, height: isMobile ? 844 : 900 })
    await page.goto(paymentExample())
    const payment = page.getByRole("dialog", { name: "Pay with a token" })
    const heading = payment.getByRole("heading", { level: 2 })
    const attempt = payment.getByRole("button", { name: "Simulate payment" })
    const close = payment.locator(".sheet-close")
    const notices = page.locator(".operation-toast")

    // Loading the quote rebuilds the controls. Measure the final button after scrolling it into view.
    await expect(payment.getByRole("region", { name: "Quote", exact: true })).toBeVisible()
    await attempt.click({ trial: true })
    await expectHitTargets(attempt)
    await attempt.click()
    const feedback = payment.locator(".operation-inline")
    await expect(feedback.getByRole("alert")).toHaveText(paymentFailure)
    await expect(feedback.getByRole("button", { name: "Retry" })).toBeEnabled()
    await attempt.click({ trial: true })
    await expectHitTargets(attempt)
    await expectHitTargets(heading)
    await expectHitTargets(close)
    if (width === 1440) {
      await expect(notices).toHaveCount(1)
      const dialog = (await payment.boundingBox())!
      const notice = (await notices.boundingBox())!
      const layout = (await page.locator("html").boundingBox())!
      expect(dialog.width).toBe(540)
      expect(notice.width).toBe(360)
      expect(notice.x - (dialog.x + dialog.width)).toBeCloseTo(16, 0)
      expect(layout.x + layout.width - (notice.x + notice.width)).toBeGreaterThanOrEqual(16)
      const dismiss = notices.getByRole("button", { name: "Close" })
      await expectHitTargets(dismiss)
      await dismiss.click()
      await expect(notices).toHaveCount(0)
    } else {
      await expect(notices).toHaveCount(0)
      if (width === 1024) {
        const retry = feedback.getByRole("button", { name: "Retry" })
        await expectHitTargets(retry)
        await retry.click()
        await expect(feedback.getByRole("alert")).toHaveText(paymentFailure)
        await expect(notices).toHaveCount(0)
      }
    }
    await close.click()
    await expect(payment).toBeHidden()
    if (width !== 1440) {
      await expect(notices.getByRole("alert")).toHaveText(paymentFailure)
      const dismiss = notices.getByRole("button", { name: "Close" })
      await expectHitTargets(dismiss)
      await dismiss.click()
      await expect(notices).toHaveCount(0)
    }
  })
}

test("Pay notices fit above a bottom sheet and wait at the centered breakpoint", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "Resize one desktop context across the sheet breakpoints")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize({ width: 639, height: 1180 })
  await page.goto(paymentExample())
  const sheet = page.getByRole("dialog", { name: "Pay with a token" })
  await expect(sheet.getByRole("region", { name: "Quote", exact: true })).toBeVisible()
  const principal = sheet.getByRole("button", { name: "Simulate payment" })
  const close = sheet.locator(".sheet-close")
  const toast = page.locator(".operation-toast")
  await principal.click()
  for (const width of [639, 640, 700, 767, 768]) {
    await page.setViewportSize({ width, height: 1180 })
    await expectHitTargets(sheet.getByRole("heading", { level: 2 }))
    await expectHitTargets(close)
    await principal.click({ trial: true })
    await expectHitTargets(principal)
    await expectHitTargets(sheet.locator(".operation-inline button"))
    if (width === 768) {
      await expect(toast).toHaveCount(0)
    } else {
      await expect(toast.getByRole("alert")).toHaveText(paymentFailure)
      const sheetBox = (await sheet.boundingBox())!
      const toastBox = (await toast.boundingBox())!
      const layout = (await page.locator("html").boundingBox())!
      expect(sheetBox.x).toBeCloseTo(layout.x, 0)
      expect(sheetBox.width).toBeCloseTo(layout.width, 0)
      expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(sheetBox.y)
      await expectHitTargets(toast.getByRole("button", { name: "Close" }))
      await page.setViewportSize({ width, height: 740 })
      await expect(toast).toHaveCount(0)
      await expectHitTargets(close)
    }
  }
  await close.click()
  await expect(toast.getByRole("alert")).toHaveText(paymentFailure)
  await toast.getByRole("button", { name: "Close" }).click()
  await expect(toast).toHaveCount(0)
})

test("three Pay notices wait across real viewport resizes and return after Escape", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "The desktop can seed three notices beside the sheet")
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(paymentExample())
  const payment = page.getByRole("dialog", { name: "Pay with a token" })
  const attempt = payment.getByRole("button", { name: "Simulate payment" })
  const close = payment.locator(".sheet-close")
  const notices = page.locator(".operation-toast")
  const stack = page.locator(".toast-stack")
  for (let count = 1; count <= 3; count++) {
    await attempt.click()
    await expect(notices).toHaveCount(count)
  }
  await expect(stack).toHaveCSS("transition-duration", "0.22s")
  await expectHitTargets(notices.getByRole("button", { name: "Close" }))
  for (const width of [1280, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await expect(notices).toHaveCount(0)
    await expectHitTargets(close)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(notices).toHaveCount(3)
  await expectHitTargets(notices.getByRole("button", { name: "Close" }))
  await close.focus()
  await page.keyboard.press("Escape")
  await expect(payment).toBeHidden()
  await expect(stack).toHaveCSS("transition-duration", "0.15s")
  await expect(notices).toHaveCount(3)
  const header = (await page.locator(".site-header .bar").boundingBox())!
  await expect
    .poll(async () => {
      const toastBox = (await stack.boundingBox())!
      return toastBox.x + toastBox.width
    })
    .toBeCloseTo(header.x + header.width, 0)
  const dismiss = notices.getByRole("button", { name: "Close" })
  await dismiss.first().click()
  await expect(dismiss).toHaveCount(2)
  await dismiss.first().click()
  await expect(dismiss).toHaveCount(1)
  await dismiss.first().click()
  await expect(dismiss).toHaveCount(0)
})

test("the Pay inline Retry and toast Retry consume the same failed attempt", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "Both Retry controls are visible at desktop width")
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(paymentExample())
  const payment = page.getByRole("dialog", { name: "Pay with a token" })
  const notices = page.locator(".operation-toast")
  const retry = payment.locator(".operation-inline").getByRole("button", { name: "Retry" })
  await payment.getByRole("button", { name: "Simulate payment" }).click()
  const used = await notices.getByRole("button", { name: "Retry" }).elementHandle()
  const first = await retry.elementHandle()
  await retry.click()
  await expect(first.evaluate((node) => node.isConnected)).resolves.toBe(false)
  await expect(notices).toHaveCount(1)
  await used.evaluate((node) => (node as HTMLButtonElement).click())
  await expect(notices).toHaveCount(1)

  const inline = await retry.elementHandle()
  await notices.getByRole("button", { name: "Retry" }).click()
  await expect(inline.evaluate((node) => node.isConnected)).resolves.toBe(false)
  await inline.evaluate((node) => (node as HTMLButtonElement).click())
  await expect(notices).toHaveCount(1)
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

test("long notices keep their full text and expire at the eight-second limit", async ({ page }) => {
  await page.clock.install()
  await page.goto(new URL("/?review=notices&lang=en", review).href)
  await page.getByRole("button", { name: "Show sample notifications" }).press("Enter")
  const notice = page
    .locator(".operation-toast")
    .filter({ hasText: "A longer example notification" })
  await expect(notice.getByRole("status")).toContainText(
    "A longer example notification to review truncation on narrow screens",
  )
  const heading = notice.locator(".toast-title")
  await expect(heading).toHaveCSS("white-space", "nowrap")
  await page.clock.runFor(7500)
  await expect(notice).toBeVisible()
  await page.clock.runFor(800)
  await expect(notice).toHaveCount(0)
  await expect(page.locator(".operation-toast").getByRole("alert")).toHaveCount(2)
})
