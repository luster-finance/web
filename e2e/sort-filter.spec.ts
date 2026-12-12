import { readFileSync } from "node:fs"
import { createServer, request as requestHTTP } from "node:http"
import { request as requestHTTPS } from "node:https"
import { setTimeout as delay } from "node:timers/promises"

import { chromium, expect, test, type Page } from "@playwright/test"
import type { Manifest } from "vite"

const settingsName = "Sort & filter"

async function recordedRoute(page: Page, name: string, navigation?: "document") {
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  if (await menu.isVisible()) await menu.tap()
  const nav = page.getByRole("navigation", { name: "Main" })
  const link = nav.getByRole("link", { name, exact: true })
  if (navigation === "document") await link.evaluate((node) => node.setAttribute("target", "_self"))
  await link.click()
}

async function serveSlowMarket(baseURL: string) {
  const upstream = new URL(baseURL)
  const request = upstream.protocol === "https:" ? requestHTTPS : requestHTTP
  let marketRequests = 0
  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url!, upstream)
    const navigation = incoming.headers["sec-fetch-mode"] === "navigate"
    if (navigation && url.pathname === "/market") {
      marketRequests++
      await delay(1_000)
    }
    const forward = request(
      url,
      { method: incoming.method, headers: { ...incoming.headers, host: upstream.host } },
      (response) => {
        // Keep the connection and document native without testing the upstream cache policy.
        if (navigation) response.headers["cache-control"] = "private, max-age=0"
        outgoing.writeHead(response.statusCode!, response.headers)
        response.pipe(outgoing)
      },
    )
    forward.on("error", () => outgoing.destroy())
    outgoing.on("close", () => forward.destroy())
    incoming.pipe(forward)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Market test server has no port")
  return {
    origin: `http://127.0.0.1:${address.port}`,
    marketRequests: () => marketRequests,
    close: () => server.close(),
  }
}

test("slow Market entry skips motion but a native history restore reuses the fast path", async ({
  baseURL,
  browserName,
  page,
  viewport,
  hasTouch,
  isMobile,
}) => {
  // The full Chromium channel supports BFCache. Playwright's WebKit inspector disables it.
  const restores = browserName === "chromium"
  const context = restores
    ? await chromium.launchPersistentContext("", {
        channel: "chromium",
        ignoreDefaultArgs: ["--disable-back-forward-cache"],
        args: ["--enable-features=BackForwardCache"],
        viewport,
        hasTouch,
        isMobile,
      })
    : undefined
  const routePage = context?.pages()[0] ?? page
  const server = await serveSlowMarket(baseURL!)
  try {
    await routePage.addInitScript(() => {
      window.addEventListener("pagehide", () => {
        document.documentElement.dataset.routeMotion = "pending"
      })
      window.addEventListener("pageshow", (event) => {
        document.documentElement.dataset.historyRestored = String(event.persisted)
      })
      window.addEventListener("pagereveal", (event) => {
        const data = document.documentElement.dataset
        data.routeMotion = "missing"
        void event.viewTransition?.ready.then(
          () => (data.routeMotion = "ready"),
          () => (data.routeMotion = "skipped"),
        )
      })
    })
    const html = routePage.locator("html")
    const timing = () =>
      routePage.evaluate(() => ({
        started: performance.timeOrigin,
        response: (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming)
          .responseStart,
      }))
    await routePage.goto(server.origin + "/?lang=en")
    await recordedRoute(routePage, "Market", "document")
    await routePage.waitForURL("**/market?lang=en")
    await expect(html).toHaveAttribute("data-history-restored", "false")
    await expect(html).toHaveAttribute("data-route-motion", "skipped")
    const original = await timing()
    expect(original.response).toBeGreaterThan(700)
    expect(server.marketRequests()).toBe(1)

    await recordedRoute(routePage, "Profile", "document")
    await routePage.waitForURL("**/profile?lang=en")
    await expect(html).toHaveAttribute("data-route-motion", "ready")
    await routePage.evaluate(() => history.back())
    await routePage.waitForURL("**/market?lang=en", { waitUntil: "commit" })
    await expect(html).toHaveAttribute("data-history-restored", String(restores))
    const returned = await timing()
    expect(returned.response).toBeGreaterThan(700)
    if (restores) {
      expect(returned).toEqual(original)
      expect(server.marketRequests()).toBe(1)
      await expect(html).toHaveAttribute("data-route-motion", "ready", { timeout: 3_000 })
    } else {
      expect(returned.started).toBeGreaterThan(original.started)
      expect(server.marketRequests()).toBe(2)
      await expect(html).toHaveAttribute("data-route-motion", "skipped")
    }
  } finally {
    await context?.close()
    server.close()
  }
})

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
  await expect(settings).toHaveCSS("opacity", "1")
  const actions = await settings
    .getByRole("button", { name: "Show 100 results" })
    .evaluate((apply) => {
      const footer = apply.parentElement!
      const rightPadding = parseFloat(getComputedStyle(footer).paddingRight)
      const { left, right } = apply.getBoundingClientRect()
      return {
        gap: left - footer.querySelector("button")!.getBoundingClientRect().right,
        right: footer.getBoundingClientRect().right - right - rightPadding,
      }
    })
  expect(actions.gap).toBeCloseTo(8, 0)
  expect(actions.right).toBeCloseTo(0, 0)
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

test("the desktop settings close button stays reachable under the sticky header", async ({
  page,
}) => {
  test.skip(
    (page.viewportSize()?.width ?? 1440) <= 639,
    "Only the desktop surface follows the trigger",
  )
  await page.setViewportSize({ width: 700, height: 900 })
  await page.goto("/market?lang=en")
  const trigger = page.getByRole("button", { name: settingsName })
  const settings = page.getByRole("dialog", { name: settingsName })
  await trigger.click()
  await expect(settings).toHaveCSS("opacity", "1")
  await expect.soft(settings).not.toHaveCSS("border-bottom-left-radius", "0px", { timeout: 1_000 })
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener("scroll", () => requestAnimationFrame(() => resolve()), {
          once: true,
        })
        scrollBy(0, 220)
      }),
  )
  const close = settings.getByRole("button", { name: "Close", exact: true })
  const box = (await close.boundingBox())!
  expect(
    await close.evaluate(
      (button, { x, y, width, height }) =>
        document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button") === button,
      box,
    ),
  ).toBe(true)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(settings).toBeHidden({ timeout: 2_000 })
})

test("Draw now from a legacy coin sheet focuses the Gacha action after exit", async ({ page }) => {
  await page.route("**/api/v3/assets/12", (route) =>
    route.fulfill({
      json: {
        pool: "pool",
        index: { indexedAt: 1 },
        asset: { serial: 12, id: "coin", indexed: true, minted: true, inEscrow: true },
        history: [],
      },
    }),
  )
  await page.goto("/?coin=12&lang=en")
  const dialog = page.getByRole("dialog", { name: "Castorin Laureate" })
  await dialog.getByRole("button", { name: "Draw now" }).click()
  await expect(dialog).toBeHidden({ timeout: 2_000 })
  await expect(page.locator("#m-action").getByRole("button", { name: "Draw now" })).toBeFocused({
    timeout: 2_000,
  })
})

for (const { reducedMotion, exit, frame } of [
  { reducedMotion: "no-preference", exit: "button", frame: 80 },
  { reducedMotion: "reduce", exit: "button", frame: 80 },
  { reducedMotion: "no-preference", exit: "Escape", frame: 60 },
  { reducedMotion: "no-preference", exit: "Escape", frame: 150 },
] as const) {
  test(`Market reverses a closing panel from the trigger coordinates (${exit}, ${frame}ms, ${reducedMotion})`, async ({
    page,
  }) => {
    const mobile = (page.viewportSize()?.width ?? 1440) <= 639
    test.skip(!mobile && exit === "Escape", "The mobile exit lasts 250ms")
    await page.emulateMedia({ reducedMotion })
    await page.goto("/market?lang=en")
    const trigger = page.getByRole("button", { name: settingsName })
    const settings = page.getByRole("dialog", { name: settingsName })
    const serial = settings.getByRole("radio", { name: "Coin number" })
    const close = settings.getByRole("button", { name: "Close", exact: true })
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
    const holdExit = (at: number) =>
      settings.evaluate((dialog, frame) => {
        // Hold a particular frame so the real tap can land during the short exit even on busy CI.
        const observer = new MutationObserver(() => {
          if (!dialog.hasAttribute("data-closing")) return
          for (const animation of dialog.getAnimations({ subtree: true })) {
            animation.pause()
            animation.currentTime = frame
          }
          observer.disconnect()
        })
        observer.observe(dialog, { attributeFilter: ["data-closing"] })
      }, at)
    await holdExit(frame)
    await settings.evaluate((dialog) => {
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
    if (exit === "Escape") await page.keyboard.press("Escape")
    else if (mobile) await close.tap()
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
    if (exit === "Escape") {
      await holdExit(frame)
      await page.keyboard.press("Escape")
      await expect(settings).toHaveAttribute("data-closing", "")
      await page.keyboard.press("Escape")
      await expect(settings).toBeVisible()
      await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden")
      await settings.evaluate((dialog) => {
        for (const animation of dialog.getAnimations({ subtree: true })) animation.play()
      })
    } else if (mobile) await close.tap()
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
    const start = document.startViewTransition?.bind(document)
    if (!start) return
    document.startViewTransition = (update) => {
      const transition = start(update)
      void transition.ready.then(
        () => document.documentElement.setAttribute("data-route-transition", "ready"),
        () => {},
      )
      return transition
    }
  })
  await page.goto("/?lang=en")
  await recordedRoute(page, "Market")
  await expect(page).toHaveURL(/\/market\?lang=en$/)
  const supported = await page.evaluate(() => typeof document.startViewTransition === "function")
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

test("native document navigation moves the Market coin to the stable detail image and back", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.addEventListener("pagereveal", (event) => {
      if (!event.viewTransition) return
      const started = performance.now()
      const image = document.querySelector<HTMLImageElement>("img[data-transition-coin]")
      const pseudo = `::view-transition-group(coin-${image?.dataset.transitionCoin})`
      const state = { initial: 0, midpoint: 0, final: 0, ms: 0, duration: "", sameImage: false }
      void event.viewTransition.ready.then(
        () => {
          const motion = document
            .getAnimations()
            .find(
              (animation) =>
                animation.effect instanceof KeyframeEffect &&
                animation.effect.pseudoElement === pseudo,
            )
          if (!motion) return
          const group = () => getComputedStyle(document.documentElement, pseudo)
          const time = motion.currentTime
          // Sample the snapshot's timeline even when a busy runner skips rendering frames.
          motion.currentTime = 0
          state.initial = parseFloat(group().width)
          state.duration = group().animationDuration
          motion.currentTime = 100
          state.midpoint = parseFloat(group().width)
          motion.currentTime = time
        },
        () => {},
      )
      void event.viewTransition.finished.then(() => {
        state.ms = performance.now() - started
        state.final = image?.getBoundingClientRect().width ?? 0
        state.sameImage = image === document.querySelector("img[data-transition-coin]")
        document.documentElement.dataset.coinMotion = JSON.stringify(state)
      })
    })
  })
  await page.goto("/market?lang=en")
  test.skip(
    !(await page.evaluate(() => "onpagereveal" in window)),
    "Native route motion unavailable",
  )
  const market = page.locator(".market-catalog .prize").first()
  const marketImage = market.locator("img")
  await expect
    .poll(() =>
      marketImage.evaluate(
        (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
      ),
    )
    .toBe(true)
  const coinWidth = (await marketImage.boundingBox())!.width
  await market.evaluate((link) => link.setAttribute("target", "_self"))
  await market.click()
  await expect(page).toHaveURL(/\/coins\/\d+\?lang=en$/)
  const html = page.locator("html")
  const measure = async () => {
    await expect(html).toHaveAttribute("data-coin-motion", /duration/, { timeout: 3_000 })
    return JSON.parse((await html.getAttribute("data-coin-motion"))!)
  }
  const forward = await measure()
  expect(forward.sameImage).toBe(true)
  expect(forward.duration).toBe("0.3s")
  expect(forward.ms).toBeGreaterThan(240)
  expect(Math.abs(forward.initial - coinWidth)).toBeLessThan(2)
  expect(forward.midpoint).toBeGreaterThan(forward.initial + 2)
  expect(forward.midpoint).toBeLessThan(forward.final - 2)

  await page.goBack({ waitUntil: "commit" })
  await expect(page).toHaveURL(/\/market\?lang=en$/)
  const back = await measure()
  expect(back.duration).toBe("0.3s")
  expect(back.ms).toBeGreaterThan(240)
  expect(back.midpoint).toBeGreaterThan(back.final + 2)
  expect(back.midpoint).toBeLessThan(back.initial - 2)
  expect(Math.abs(back.final - coinWidth)).toBeLessThan(2)
})

test("the signed-out header keeps the pill while the next document client is held", async ({
  page,
}) => {
  await page.goto("/market?lang=en")
  test.skip(
    !(await page.evaluate(() => "onpagereveal" in window)),
    "Native route motion unavailable",
  )
  const signIn = page.getByRole("banner").getByRole("button", { name: "Sign in", exact: true })
  await expect(signIn).toBeEnabled()
  const before = await signIn.evaluate((button) => ({
    background: getComputedStyle(button).backgroundColor,
    height: button.getBoundingClientRect().height,
    width: button.getBoundingClientRect().width,
  }))
  let resume!: () => void
  const held = new Promise<void>((resolve) => {
    resume = resolve
  })
  await page.route("**/_next/static/**/*.js", async (route) => {
    await held
    await route.continue()
  })
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  if (await menu.isVisible()) await menu.tap()
  const profile = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Profile" })
  await profile.evaluate((link) => link.setAttribute("target", "_self"))
  const { x, y, width, height } = (await profile.boundingBox())!
  await page.mouse.click(x + width / 2, y + height / 2)
  try {
    await page.waitForURL(/\/profile\?lang=en$/, { waitUntil: "commit" })
    const account = page.locator(".account")
    await expect
      .poll(
        () =>
          account.evaluate((element) => {
            const pill = getComputedStyle(element, "::before")
            return {
              text: pill.content,
              background: pill.backgroundColor,
              height: parseFloat(pill.height),
              width: parseFloat(pill.width),
            }
          }),
        { timeout: 3_000 },
      )
      .toEqual({ text: expect.stringContaining("Sign in"), ...before })
  } finally {
    resume()
  }
  await expect(signIn).toBeEnabled()
})
