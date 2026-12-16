// How a page arrives inside the document (LUS-115): only the new body moves, the header and the tabs stay.
// Each test records every frame from the action until the motion is over and judges what those frames show.
import { expect, test, type Page } from "@playwright/test"

import { installRecorder, record, type Frame } from "./motion-recorder"

type MenuPath = "/" | "/market" | "/profile"
const h1 = { "/": "Luster Coin Pack", "/market": "Market", "/profile": "Profile" } as const
const lists = { "/": ".market", "/market": ".market-catalog" } as const

async function press(page: Page, path: MenuPath, isMobile: boolean) {
  const link = page.locator(`#main-navigation a[data-locale-path="${path}"]`)
  const { x, y, width, height } = (await link.boundingBox())!
  if (isMobile) await page.touchscreen.tap(x + width / 2, y + height / 2)
  else await page.mouse.click(x + width / 2, y + height / 2)
}

// Opens the page and waits for the menu's warm-up, so a press answers from memory.
async function open(page: Page, path: string) {
  await page.addInitScript(installRecorder)
  await page.goto(path)
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await page.waitForLoadState("networkidle")
  await page.waitForTimeout(300)
}

// The x offset of a computed transform, `none` or `matrix(a, b, c, d, x, y)`.
const translateX = (transform: string) =>
  transform === "none" ? 0 : Number(/matrix\(([^)]+)\)/.exec(transform)![1]!.split(",")[4])
// Waits in the page until a page motion is on screen (the body's fade or a View Transition), then acts in that
// same frame, so the action certainly lands while the motion runs.
const whileMoving = (
  page: Page,
  action: { press: MenuPath } | "back" | "forward",
  at = "/",
  first?: "back",
) =>
  page.evaluate(
    ([action, at, first]) =>
      new Promise<void>((resolve) => {
        // Starting the first move here watches its motion from its first frame.
        if (first === "back") history.back()
        const check = () => {
          // The router has published the page whose motion this is.
          const running =
            location.pathname.startsWith(at) &&
            (document.documentElement.dataset.routeMotion !== undefined ||
              document
                .getElementById("content")!
                .getAnimations()
                .some(({ playState }) => playState === "running"))
          if (!running) return requestAnimationFrame(check)
          if (action === "back") history.back()
          else if (action === "forward") history.forward()
          else
            document
              .querySelector<HTMLAnchorElement>(
                `#main-navigation a[data-locale-path="${action.press}"]`,
              )!
              .click()
          resolve()
        }
        requestAnimationFrame(check)
      }),
    [action, at, first] as const,
  )
const narrow = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640

// What every page change must keep: one page on screen in every frame, and the header and the tabs untouched.
function expectCleanFrames(frames: Frame[], destination: string) {
  expect(frames.length).toBeGreaterThan(5)
  for (const frame of frames) {
    expect(frame.heads, `frame at ${frame.t} ms shows exactly one page`).toHaveLength(1)
    if (frame.snapshot) {
      expect(frame.snapshot.old, `old body at ${frame.t} ms`).toBe(false)
      // The header and the tabs the transition shows stay where they were, fully opaque, as one image each.
      const first = frames.find(({ snapshot }) => snapshot)!.snapshot!
      expect(frame.snapshot.chrome).toEqual(first.chrome)
      for (const part of frame.snapshot.chrome.filter((entry) => /^(old|new) /.test(entry)))
        expect(part).toMatch(/^(old|new) 1 none$/)
    }
    expect(frame.chrome).toBe(1)
    expect(frame.header).toEqual(frames[0]!.header)
    expect(frame.tabs).toEqual(frames[0]!.tabs)
  }
  expect(frames.at(-1)!.heads).toEqual([destination])
}

// The new body is readable from its first frame at 40% and reaches full strength without moving.
function expectFade(frames: Frame[], destination: string) {
  const arrived = frames.filter((frame) => frame.heads[0] === destination)
  const first = arrived[0]!
  expect(first.opacity).toBeGreaterThanOrEqual(0.4)
  expect(first.opacity).toBeLessThan(1)
  const full = arrived.find((frame) => frame.opacity === 1)
  expect(full, "reaches full opacity").toBeDefined()
  // The fade lasts 120 ms (its declared duration is checked separately); headless WebKit spaces frames unevenly.
  expect(full!.t - first.t).toBeLessThanOrEqual(400)
  for (const [index, frame] of arrived.entries()) {
    expect(frame.transform).toBe("none")
    expect(frame.snapshot).toBeNull()
    if (index)
      expect(
        frame.opacity,
        JSON.stringify(arrived.map((f) => [f.t, f.opacity, f.opening])),
      ).toBeGreaterThanOrEqual(arrived[index - 1]!.opacity)
  }
}

function expectStill(frames: Frame[]) {
  for (const frame of frames) {
    expect(frame.opacity, `opacity at ${frame.t} ms`).toBe(1)
    expect(frame.transform).toBe("none")
    expect(frame.snapshot).toBeNull()
  }
}

// On a phone a coin and its list slide 24 px in the direction of travel while fading from 40%, over 200 ms.
function expectSlide(result: Awaited<ReturnType<typeof record>>, direction: 1 | -1) {
  expect(result.transitions).toBe(1)
  expect(result.durations).toEqual([200])
  // The declared start, which headless WebKit may not paint: 40% and 24 px in the direction of travel.
  const [start] = result.keyframes[0]!
  expect(Number(start!.opacity)).toBe(0.4)
  expect(start!.transform).toMatch(new RegExp(`^translateX?\\(${24 * direction}px\\)$`))
  const moving = result.frames.filter((frame) => frame.snapshot)
  // Headless WebKit can paint as few as two frames in 200 ms.
  expect(moving.length).toBeGreaterThan(0)
  const first = moving[0]!.snapshot!
  expect(first.opacity).toBeGreaterThanOrEqual(0.4)
  expect(first.opacity).toBeLessThan(1)
  expect(translateX(first.transform) * direction).toBeGreaterThan(0)
  expect(Math.abs(translateX(first.transform))).toBeLessThanOrEqual(24)
  for (const frame of moving) expect(frame.snapshot!.old).toBe(false)
  expect(result.frames.at(-1)!.snapshot).toBeNull()
}

test.describe("menu presses", () => {
  test("after the warm-up show only the new page, from 40% to full in 120 ms", async ({
    page,
    isMobile,
  }) => {
    await open(page, "/?lang=en")
    for (const to of ["/market", "/profile", "/"] as const) {
      const result = await record(page, () => press(page, to, isMobile))
      await expect(page).toHaveURL(to + "?lang=en")
      expect(result.transitions).toBe(0)
      expect(result.fades).toEqual([120])
      expectCleanFrames(result.frames, h1[to])
      // The page replaces its opening screen under the same fade.
      expectFade(result.frames, h1[to])
      expect(result.frames.at(-1)!.opening).toBe(false)
    }
  })

  test("a page visited before fades again from memory, with no request after the warm-up", async ({
    page,
    isMobile,
  }) => {
    let payloads = 0
    page.on("request", (request) => {
      if (new URL(request.url()).searchParams.has("_rsc")) payloads++
    })
    await open(page, "/?lang=en")
    expect(payloads).toBe(2)
    for (const to of ["/market", "/", "/market", "/profile", "/market", "/"] as const) {
      const result = await record(page, () => press(page, to, isMobile))
      await expect(page).toHaveURL(to + "?lang=en")
      expect(result.fades).toEqual([120])
      expectFade(result.frames, h1[to])
      // Idle time after the commit, where the menu is warmed again.
      await page.waitForTimeout(500)
    }
    await page.waitForTimeout(1_500)
    expect(payloads).toBe(2)
  })

  test("before the warm-up the opening screen and the page that replaces it never fade", async ({
    page,
    isMobile,
  }) => {
    const gate = Promise.withResolvers<void>()
    await page.route(
      (url) => url.searchParams.has("_rsc"),
      async (route) => {
        await gate.promise
        await route.continue().catch(() => {})
      },
    )
    await page.addInitScript(installRecorder)
    await page.goto("/?lang=en")
    await expect(page.locator(".account .sign-in")).toBeEnabled()
    const result = await record(page, async () => {
      await press(page, "/market", isMobile)
      await page.waitForTimeout(300)
      gate.resolve()
      await expect(page).toHaveURL("/market?lang=en")
    })
    expect(result.frames[0]!.opening || result.frames[0]!.heads[0] === h1["/"]).toBe(true)
    expect(result.frames.some((frame) => frame.opening)).toBe(true)
    expectCleanFrames(result.frames, h1["/market"])
    expectStill(result.frames)
    expect(result.fades).toEqual([])
  })

  test("a press during a fade shows its page at full strength at once, and the next press fades", async ({
    page,
    isMobile,
  }) => {
    await open(page, "/?lang=en")
    const cut = await record(page, async () => {
      await press(page, "/market", isMobile)
      await whileMoving(page, { press: "/profile" }, "/market")
    })
    await expect(page).toHaveURL("/profile?lang=en")
    expect(cut.transitions).toBe(0)
    expect(cut.fades).toEqual([120])
    for (const frame of cut.frames) expect(frame.heads).toHaveLength(1)
    expectStill(cut.frames.filter((frame) => frame.heads[0] === h1["/profile"]))
    const next = await record(page, () => press(page, "/", isMobile))
    await expect(page).toHaveURL("/?lang=en")
    expect(next.fades).toEqual([120])
    expectFade(next.frames, h1["/"])
  })

  test("a burst after a cut stays still to its end, and the next press on its own fades", async ({
    page,
    isMobile,
  }) => {
    await open(page, "/profile?lang=en")
    const burst = await record(page, async () => {
      await press(page, "/", isMobile)
      await whileMoving(page, { press: "/market" })
      await page.waitForTimeout(50)
      await press(page, "/profile", isMobile)
      await page.waitForTimeout(50)
      await press(page, "/market", isMobile)
    })
    await expect(page).toHaveURL("/market?lang=en")
    expect(burst.fades).toEqual([120])
    for (const frame of burst.frames) expect(frame.heads).toHaveLength(1)
    const last = burst.frames.findIndex(
      (frame, index) =>
        index > 0 &&
        frame.heads[0] === h1["/market"] &&
        burst.frames.slice(index).every(({ heads }) => heads[0] === h1["/market"]),
    )
    expectStill(burst.frames.slice(last))
    await page.waitForTimeout(300)
    const next = await record(page, () => press(page, "/", isMobile))
    expect(next.fades).toEqual([120])
    expectFade(next.frames, h1["/"])
  })

  test("the last of rapid presses wins", async ({ page, isMobile }) => {
    await open(page, "/?lang=en")
    const result = await record(page, async () => {
      for (const to of ["/market", "/profile", "/market", "/"] as const) {
        await press(page, to, isMobile)
        await page.waitForTimeout(60)
      }
    })
    await expect(page).toHaveURL("/?lang=en")
    expect(result.transitions).toBe(0)
    for (const frame of result.frames) expect(frame.heads).toHaveLength(1)
    expect(result.frames.at(-1)).toMatchObject({ heads: [h1["/"]], opacity: 1 })
  })
})

for (const from of ["/", "/market"] as const)
  test.describe(`${from === "/" ? "Gacha" : "Market"} and a coin`, () => {
    test("open, Back, Forward and the back link move in the direction of travel", async ({
      page,
    }) => {
      await open(page, from + "?lang=en")
      const card = page.locator(`${lists[from]} .prize`).nth(4)
      const href = (await card.getAttribute("href"))!
      const scroll = await card.evaluate((link) => {
        link.scrollIntoView({ block: "center" })
        return Math.round(scrollY)
      })
      const coin = new URL(href, page.url()).href
      const listHead = h1[from]

      const opened = await record(page, () => card.click())
      await expect(page).toHaveURL(coin)
      const coinHead = opened.frames.at(-1)!.heads[0]!
      expectCleanFrames(opened.frames, coinHead)
      if (narrow(page)) expectSlide(opened, 1)
      else {
        expect(opened.transitions).toBe(0)
        expectFade(opened.frames, coinHead)
      }

      const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
      await expect(page).toHaveURL(new RegExp(`${from === "/" ? "/" : "/market"}\\?lang=en$`))
      expectCleanFrames(back.frames, listHead)
      if (narrow(page)) expectSlide(back, -1)
      else expectFade(back.frames, listHead)
      expect(Math.round(await page.evaluate(() => scrollY))).toBe(scroll)

      const forward = await record(page, () => page.goForward({ waitUntil: "commit" }))
      await expect(page).toHaveURL(coin)
      expectCleanFrames(forward.frames, coinHead)
      if (narrow(page)) expectSlide(forward, 1)
      else expectFade(forward.frames, coinHead)

      const link = await record(page, () => page.locator("#content .back-link").click())
      await expect(page).toHaveURL(/\/market\?lang=en$/)
      expectCleanFrames(link.frames, h1["/market"])
      if (narrow(page)) expectSlide(link, -1)
      else expectFade(link.frames, h1["/market"])
    })
  })

test("a coin pressed on a menu page's opening screen moves as a coin, not as the menu press", async ({
  page,
}) => {
  const gate = Promise.withResolvers<void>()
  await page.route(
    (url) => url.searchParams.has("_rsc"),
    async (route) => {
      await gate.promise
      await route.continue().catch(() => {})
    },
  )
  await page.addInitScript(installRecorder)
  await page.goto("/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await page.locator('#main-navigation a[data-locale-path="/market"]').click()
  const card = page.locator("[data-route-skeleton] .market-catalog .prize").first()
  const coin = new URL((await card.getAttribute("href"))!, page.url()).href
  const result = await record(page, async () => {
    await card.click()
    await page.waitForTimeout(200)
    gate.resolve()
    await page.waitForURL(coin)
    await expect(page.locator("#coin-page")).toBeVisible()
  })
  const coinHead = result.frames.at(-1)!.heads[0]!
  // From the opening screen straight to the coin: Gacha, the page left, never comes back.
  for (const frame of result.frames) {
    expect(frame.heads).toHaveLength(1)
    expect([h1["/market"], coinHead]).toContain(frame.heads[0])
  }
  expect(result.frames[0]!.opening).toBe(true)
  if (narrow(page)) expectSlide(result, 1)
  else {
    expect(result.transitions).toBe(0)
    expect(result.fades).toEqual([120])
    expectFade(result.frames, coinHead)
  }
})

test("a press from a coin to a menu page fades like any menu press", async ({ page, isMobile }) => {
  await open(page, "/market?lang=en")
  await page.locator(".market-catalog .prize").first().click()
  await expect(page.locator("#coin-page")).toBeVisible()
  await page.waitForTimeout(400)
  const result = await record(page, () => press(page, "/profile", isMobile))
  await expect(page).toHaveURL("/profile?lang=en")
  expect(result.transitions).toBe(0)
  expectCleanFrames(result.frames, h1["/profile"])
  expectFade(result.frames, h1["/profile"])
  expect(result.fades).toEqual([120])
})

test("the coin photo shows at the body's strength from its first frame, with no fade of its own", async ({
  page,
}) => {
  await open(page, "/market?lang=en")
  const card = page.locator(".market-catalog .prize").first()
  const frame = page.locator("#coin-page .coin-photo")
  // A picture still loading keeps its placeholder, then appears at once.
  const first = await record(page, () => card.click())
  await expect(frame).toHaveAttribute("data-photo", "ready")
  const loading = first.frames.filter(({ photo }) => photo !== null)
  for (const { t, photo } of loading) expect([0, 1], `photo opacity at ${t} ms`).toContain(photo)
  expect(loading.at(-1)!.photo).toBe(1)
  // A picture already decoded shows with the body from the coin's first frame.
  await page.goBack()
  await expect(card).toBeVisible()
  await page.waitForTimeout(400)
  const again = await record(page, () => card.click())
  await expect(frame).toHaveAttribute("data-photo", "ready")
  const shown = again.frames.filter(({ photo }) => photo !== null)
  expect(shown.length).toBeGreaterThan(0)
  for (const { t, photo } of shown) expect(photo, `photo opacity at ${t} ms`).toBe(1)
})

for (const native of [false, true])
  test(`Back or Forward during a coin's motion shows its page at once${native ? ", also after a swipe" : ""}`, async ({
    page,
  }) => {
    await open(page, "/market?lang=en")
    const card = page.locator(".market-catalog .prize").first()
    const coin = new URL((await card.getAttribute("href"))!, page.url()).href
    if (native)
      await page.evaluate(() =>
        Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", {
          get: () => true,
        }),
      )
    const back = await record(page, async () => {
      await card.click()
      await whileMoving(page, "back", "/coins/")
      await page.waitForURL("**/market?lang=en")
    })
    for (const frame of back.frames) {
      expect(frame.heads).toHaveLength(1)
      if (frame.snapshot) expect(frame.snapshot.old).toBe(false)
    }
    // From the frame after the coin was last on screen, if it ever was.
    const returned =
      back.frames.map(({ heads }) => heads[0] !== h1["/market"]).lastIndexOf(true) + 1
    expect(back.frames.length - returned).toBeGreaterThan(3)
    expectStill(back.frames.slice(returned))

    // Forward while the next Back still moves.
    if (native)
      await page.evaluate(() =>
        Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", {
          get: () => false,
        }),
      )
    await page.evaluate(() => history.forward())
    await page.waitForURL(coin)
    await expect(page.locator("#coin-page")).toBeVisible()
    await page.waitForTimeout(400)
    const forward = await record(page, async () => {
      await whileMoving(page, "forward", "/market", "back")
      await page.waitForURL(coin)
    })
    const arrived =
      forward.frames.map(({ heads }) => heads[0] === h1["/market"]).lastIndexOf(true) + 1
    expect(forward.frames.length - arrived).toBeGreaterThan(3)
    expectStill(forward.frames.slice(arrived))

    // The next action moves as usual.
    const again = await record(page, () => page.locator("#content .back-link").click())
    await expect(page).toHaveURL(/\/market\?lang=en$/)
    if (narrow(page)) expectSlide(again, -1)
    else expectFade(again.frames, h1["/market"])
  })

test("Back during a coin's motion after a language change still shows the list at once", async ({
  page,
  isMobile,
}) => {
  await open(page, "/market?lang=en")
  // The language switch replaces the history entry without the router's state, so Back cannot restore a snapshot
  // and the router plans the page a second time.
  if (isMobile) await page.locator("#menu-toggle").tap()
  await page.locator(".pref-trigger").click()
  await page.getByRole("menuitemradio", { name: "日本語" }).click()
  await page.keyboard.press("Escape")
  await expect(page).toHaveURL("/market?lang=ja")
  await page.waitForTimeout(400)
  const list = (await page.locator("#content h1").first().textContent())!
  const back = await record(page, async () => {
    await page.locator(".market-catalog .prize").first().click()
    await whileMoving(page, "back", "/coins/")
    await page.waitForURL("**/market?lang=ja")
  })
  const returned = back.frames.map(({ heads }) => heads[0] !== list).lastIndexOf(true) + 1
  expect(back.frames.length - returned).toBeGreaterThan(3)
  expectStill(back.frames.slice(returned))
})

test.describe("no motion", () => {
  test("with reduced motion, menus and coins change at once", async ({ page, isMobile }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await open(page, "/market?lang=en")
    const menu = await record(page, () => press(page, "/", isMobile))
    await expect(page).toHaveURL("/?lang=en")
    expect(menu.transitions).toBe(0)
    expectStill(menu.frames)
    expect(menu.fades).toEqual([])
    const opened = await record(page, () => page.locator(".market .prize").first().click())
    await expect(page.locator("#coin-page")).toBeVisible()
    expect(opened.transitions).toBe(0)
    expectStill(opened.frames)
    const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
    await expect(page).toHaveURL("/?lang=en")
    expect(back.transitions).toBe(0)
    expectStill(back.frames)
  })

  test("a phone Back the browser already animated changes at once", async ({ page }) => {
    test.skip(!narrow(page), "The swipe back is a phone gesture")
    await open(page, "/market?lang=en")
    await page.locator(".market-catalog .prize").first().click()
    await expect(page.locator("#coin-page")).toBeVisible()
    await page.waitForTimeout(400)
    // iOS reports its own swipe animation on the popstate event.
    await page.evaluate(() =>
      Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", { get: () => true }),
    )
    const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
    await expect(page).toHaveURL("/market?lang=en")
    expect(back.transitions).toBe(0)
    expectCleanFrames(back.frames, h1["/market"])
    expectStill(back.frames)
  })

  test("without View Transitions, menus and coins change at once", async ({ page, isMobile }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Document.prototype, "startViewTransition", { value: undefined })
    })
    await open(page, "/market?lang=en")
    const menu = await record(page, () => press(page, "/", isMobile))
    await expect(page).toHaveURL("/?lang=en")
    expectCleanFrames(menu.frames, h1["/"])
    expectStill(menu.frames)
    expect(menu.fades).toEqual([])
    const opened = await record(page, () => page.locator(".market .prize").first().click())
    await expect(page.locator("#coin-page")).toBeVisible()
    expectCleanFrames(opened.frames, opened.frames.at(-1)!.heads[0]!)
    expectStill(opened.frames)
    expect(opened.fades).toEqual([])
    const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
    await expect(page).toHaveURL("/?lang=en")
    expectStill(back.frames)
    expect(back.fades).toEqual([])
  })
})

test("every move stays in one document without Privy requests or layout shifts", async ({
  page,
  isMobile,
}) => {
  await open(page, "/?lang=en")
  const origin = await page.evaluate(() => performance.timeOrigin)
  const privy: string[] = []
  page.on("request", (request) => {
    if (/privy/i.test(request.url())) privy.push(request.url())
  })
  const measured = await page.evaluate(() => {
    const shifts: number[] = []
    Object.assign(window, { shifts })
    const supported = PerformanceObserver.supportedEntryTypes.includes("layout-shift")
    if (supported)
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          if (!(entry as PerformanceEntry & { hadRecentInput: boolean }).hadRecentInput)
            shifts.push((entry as PerformanceEntry & { value: number }).value)
      }).observe({ type: "layout-shift" })
    return supported
  })
  // WebKit has no layout-shift entries; its positions are measured frame by frame in the tests above.
  if (!measured)
    test.info().annotations.push({ type: "CLS", description: "not measured: no layout-shift API" })
  const chrome = () =>
    page.evaluate(() =>
      [".site-header .bar", "#main-navigation"].map((selector) => {
        const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect()
        return [x, y, width, height]
      }),
    )
  const before = await chrome()
  for (const to of ["/market", "/profile", "/"] as const) {
    await press(page, to, isMobile)
    await expect(page).toHaveURL(to + "?lang=en")
    await page.waitForTimeout(300)
    expect(await chrome()).toEqual(before)
  }
  await page.locator(".market .prize").first().click()
  await expect(page.locator("#coin-page")).toBeVisible()
  await page.waitForTimeout(300)
  await page.goBack()
  await expect(page).toHaveURL("/?lang=en")
  await page.waitForTimeout(300)
  await page.goForward()
  await expect(page.locator("#coin-page")).toBeVisible()
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin)
  expect(privy).toEqual([])
  if (measured)
    expect(await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts)).toEqual(
      [],
    )
})
