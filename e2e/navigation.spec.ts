import { readFileSync } from "node:fs"

import { expect, type Locator, type Page } from "@playwright/test"
import type { Manifest } from "vite"

import notFoundDisplay from "../src/edition/not-found-display.json" with { type: "json" }
import { serve } from "./draw-chain"
import { useTestWallet } from "./read-only-wallet"
import { answerRent } from "./rent"
import { markDocument } from "./same-document"
import { openLanguageMenu } from "./site-menu"
import { test } from "./test"

type MenuPath = "/" | "/market" | "/profile"
const h1 = { "/": "Luster Coin Pack", "/market": "Market", "/profile": "Profile" } as const
const link = (page: Page, path: MenuPath) =>
  page.locator(`#main-navigation a[data-locale-path="${path}"]`)
const isPayload = (url: URL) => url.searchParams.has("_rsc")

async function press(page: Page, path: MenuPath, isMobile: boolean) {
  const { x, y, width, height } = (await link(page, path).boundingBox())!
  if (isMobile) await page.touchscreen.tap(x + width / 2, y + height / 2)
  else await page.mouse.click(x + width / 2, y + height / 2)
}

// What the visitor sees: one current tab, one visible h1 and the first cards at the top of the window.
const view = (page: Page) =>
  page.evaluate(() => {
    const shown = (element: Element) => element.checkVisibility()
    const rect = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return [x, y, width, height].map((value) => Math.round(value * 10) / 10)
    }
    const heads = [...document.querySelectorAll("#content h1")].filter(shown)
    return {
      current: [...document.querySelectorAll("#main-navigation [aria-current]")].map((tab) =>
        tab.getAttribute("data-locale-path"),
      ),
      h1: heads.map((head) => head.textContent),
      top: heads.map(rect),
      cards: [...document.querySelectorAll("#content .prize:not(.sk)")]
        .filter(shown)
        .slice(0, 6)
        .map((card) => [card.querySelector(".prize-name")?.textContent, rect(card)]),
    }
  })

async function holdPayloads(page: Page) {
  const gate = Promise.withResolvers<void>()
  await page.route(isPayload, async (route) => {
    await gate.promise
    await route.continue().catch(() => {})
  })
  return gate.resolve
}

for (const [from, to] of [
  ["/profile", "/"],
  ["/", "/market"],
  ["/market", "/profile"],
] as const)
  test(`a press before the warm-up shows ${to} at once and keeps every position`, async ({
    page,
    isMobile,
  }) => {
    // The first cards are drawn, so each gets a word the first screen could not know. The real pool changes under a run.
    await page.route("**/api/v3/inventory?*", (route) => route.fulfill({ json: pool(40) }))
    const release = await holdPayloads(page)
    await page.goto(from + "?lang=en")
    await expect(page.locator(".account .sign-in")).toBeEnabled()
    await page.evaluate(() => scrollTo(0, 200))
    await page.evaluate(() => {
      const shifts: number[] = []
      Object.assign(window, { shifts })
      if (PerformanceObserver.supportedEntryTypes.includes("layout-shift"))
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries())
            shifts.push((entry as PerformanceEntry & { value: number }).value)
        }).observe({ type: "layout-shift" })
      // The state one frame after the press, before any answer.
      document.addEventListener(
        "click",
        () =>
          requestAnimationFrame(() => {
            const tab = document.querySelector("#main-navigation [aria-current]")
            document.documentElement.dataset.nextFrame = tab?.getAttribute("data-locale-path") ?? ""
          }),
        { capture: true, once: true },
      )
    })
    await press(page, to, isMobile)
    await expect(page.locator("html")).toHaveAttribute("data-next-frame", to)
    const before = await view(page)
    expect(before.current).toEqual([to])
    expect(before.h1).toEqual([h1[to]])
    if (to !== "/profile") expect(before.cards).toHaveLength(6)
    await expect(page).toHaveURL(from + "?lang=en")
    release()
    await expect(page).toHaveURL(to + "?lang=en")
    await expect(page.locator("[data-route-skeleton]")).toHaveCount(0)
    if (to !== "/profile")
      await expect(page.locator("#content .prize-left").first()).toHaveText("Drawn")
    expect(await view(page)).toEqual(before)
    expect(await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts)).toEqual(
      [],
    )
    expect(await page.evaluate(() => scrollY)).toBe(0)
  })

// How an element looks: its words, colours, effective opacity and box. The first screen and the settled page
// must agree on all of them, so both are read by the same function in the page.
type Look = {
  text: string
  pressed: string | null
  colors: string[]
  opacity: number
  box: number[]
}
type Reader = { readLooks: (selector: string) => Look[]; firstFrame?: Look[] }
const installLooks = (page: Page) =>
  page.evaluate(() => {
    const look = (element: Element): Look => {
      let opacity = 1
      for (let node: Element | null = element; node; node = node.parentElement)
        opacity *= Number(getComputedStyle(node).opacity)
      const style = getComputedStyle(element)
      const { x, y, width, height } = element.getBoundingClientRect()
      return {
        text: (element as HTMLElement).innerText.trim(),
        pressed: element.getAttribute("aria-pressed"),
        colors: [style.backgroundColor, style.color, style.borderTopColor],
        opacity: Math.round(opacity * 100) / 100,
        box: [x, y, width, height].map((value) => Math.round(value * 10) / 10),
      }
    }
    const readLooks = (selector: string) =>
      [...document.querySelectorAll(selector)].filter((node) => node.checkVisibility()).map(look)
    Object.assign(window, { readLooks })
  })
const looks = (page: Page, selector: string) =>
  page.evaluate((selector) => (window as unknown as Reader).readLooks(selector), selector)
// Records `selector`'s look in the first frame after the next click, before any answer can arrive.
async function recordFirstFrame(page: Page, selector: string) {
  await installLooks(page)
  await page.evaluate((selector) => {
    const reader = window as unknown as Reader
    document.addEventListener(
      "click",
      () => requestAnimationFrame(() => (reader.firstFrame = reader.readLooks(selector))),
      { capture: true, once: true },
    )
  }, selector)
}
const firstFrame = (page: Page) => page.evaluate(() => (window as unknown as Reader).firstFrame)

test("before the warm-up, Gacha shows the settled Draw now button, which starts nothing yet", async ({
  page,
  isMobile,
}) => {
  const started: string[] = []
  page.on("request", (request) => {
    if (/privy/i.test(request.url())) started.push(request.url())
  })
  // The Worker reads the real pool, which can be closed or sold out while the test runs.
  await page.route("**/api/v3/inventory?*", (route) => route.fulfill({ json: pool(40) }))
  const release = await holdPayloads(page)
  await page.goto("/profile?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  const button = "#content #m-action > button"
  await recordFirstFrame(page, button)
  await press(page, "/", isMobile)
  await expect.poll(() => firstFrame(page)).toBeDefined()
  const opening = await looks(page, button)
  expect(opening).toHaveLength(1)
  expect(await page.locator(button).getAttribute("aria-disabled")).toBe("true")
  // A press on it before the page arrives starts no sign-in or draw, now or once the page settles.
  const { x, y, width, height } = (await page.locator(button).boundingBox())!
  if (isMobile) await page.touchscreen.tap(x + width / 2, y + height / 2)
  else await page.mouse.click(x + width / 2, y + height / 2)
  release()
  await expect(page).toHaveURL("/?lang=en")
  await expect(page.locator(button)).not.toHaveAttribute("aria-disabled")
  await expect(page.locator(button)).toBeEnabled()
  const settled = await looks(page, button)
  expect(settled).toEqual(opening)
  expect(await firstFrame(page)).toEqual(settled)
  expect(settled[0]).toMatchObject({
    text: "Draw now",
    colors: ["rgb(22, 20, 15)", expect.any(String), expect.any(String)],
    opacity: 1,
  })
  await page.waitForTimeout(500)
  expect(started).toEqual([])
  await expect(page.locator("dialog[open], .sheet[open]")).toHaveCount(0)
})

test("before the warm-up, Market's chips look as they do once the page settles", async ({
  page,
  isMobile,
}) => {
  const release = await holdPayloads(page)
  await page.goto("/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  const chips = "#content .market-catalog .coin-filters .chip"
  await recordFirstFrame(page, chips)
  await press(page, "/market", isMobile)
  await expect.poll(() => firstFrame(page)).toBeDefined()
  const opening = await looks(page, chips)
  expect(opening.map(({ text, pressed }) => [text, pressed])).toEqual([
    ["ALL COINS", "true"],
    ["IN GACHA", "false"],
    ["DRAWN", "false"],
  ])
  release()
  await expect(page).toHaveURL("/market?lang=en")
  await expect(page.locator("[data-route-skeleton]")).toHaveCount(0)
  await expect(page.locator(chips).first()).not.toHaveAttribute("aria-disabled")
  const settled = await looks(page, chips)
  expect(settled).toEqual(opening)
  expect(await firstFrame(page)).toEqual(settled)
})

// Every frame from the press until the page settles: what the wallet card and the coin list show.
const watchProfile = (page: Page) =>
  page.evaluate(() => {
    const frames: string[] = []
    Object.assign(window, { profileFrames: frames })
    document.addEventListener(
      "click",
      () => {
        const start = performance.now()
        const tick = () => {
          const shown = (selector: string) =>
            [...document.querySelectorAll(selector)].filter((node) => node.checkVisibility())
          const coins = shown("#content #p-coins")
          const text = coins.map((node) => (node as HTMLElement).innerText.trim()).join("|")
          const skeleton = shown("#content #p-coins .sk").length
          const wallet = shown("#content #p-wallet")
            .map((node) => (node as HTMLElement).innerText.trim().split("\n")[0])
            .join("|")
          frames.push(`${wallet} / ${skeleton ? "skeleton" : text}`)
          if (performance.now() - start < 2500) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      },
      { capture: true, once: true },
    )
  })
const profileFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { profileFrames: string[] }).profileFrames)

test("before the warm-up, a signed-out Profile shows its sign-in notes from the first frame", async ({
  page,
  isMobile,
}) => {
  const release = await holdPayloads(page)
  await page.goto("/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await watchProfile(page)
  await installLooks(page)
  await press(page, "/profile", isMobile)
  await expect.poll(async () => (await profileFrames(page)).length).toBeGreaterThan(2)
  const opening = await looks(page, "#content #p-wallet, #content #p-coins")
  release()
  await expect(page).toHaveURL("/profile?lang=en")
  await expect(page.locator("[data-route-skeleton]")).toHaveCount(0)
  await expect(page.locator("#p-coins button")).not.toHaveAttribute("aria-disabled")
  expect(await looks(page, "#content #p-wallet, #content #p-coins")).toEqual(opening)
  await page.waitForTimeout(2600)
  const frames = await profileFrames(page)
  expect([...new Set(frames)]).toEqual(["Not signed in / Sign in to see your coins\n\nSign in"])
})

test("before the warm-up, a signed-in Profile keeps card-shaped placeholders and no sign-in notes", async ({
  page,
  isMobile,
}) => {
  await useTestWallet(page)
  // The connected wallet's balance and the draw settings.
  await serve(page, undefined, { injectSigner: false })
  // The wallet's coins answer only when the test says so; until then the placeholders stay.
  const owned = Promise.withResolvers<void>()
  await page.route("**/api/v3/inventory?*", async (route) => {
    if (!new URL(route.request().url()).searchParams.has("owner"))
      return route.fulfill({ json: pool(40) })
    await owned.promise
    await route.fulfill({ json: { ...pool(40), items: [{ serial: 1 }], total: 1 } })
  })
  const release = await holdPayloads(page)
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account .sign-in").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await watchProfile(page)
  await press(page, "/profile", isMobile)
  await expect.poll(async () => (await profileFrames(page)).length).toBeGreaterThan(2)
  const card = page.locator("[data-route-skeleton] #p-coins li").first()
  await expect(card.locator(".prize .prize-img")).toBeVisible()
  await expect(card.locator(".prize .tier-label .sk")).toBeVisible()
  await expect(card.locator(".prize .prize-name .sk")).toBeVisible()
  await expect(card.locator(".prize .prize-row .sk")).toBeVisible()
  expect((await profileFrames(page))[0]).toMatch(/ \/ skeleton$/)
  expect((await profileFrames(page)).join()).not.toContain("Sign in")
  const box = async (card: Locator) => {
    await expect(card).toBeVisible()
    const rect = await card.boundingBox()
    if (!rect) throw new Error("Profile coin card disappeared before its box could be measured")
    const { x, y, width, height } = rect
    return [x, y, width, height].map((value) => Math.round(value * 10) / 10)
  }
  const placeholder = await box(card)
  release()
  await expect(page).toHaveURL("/profile?lang=en")
  await expect(page.locator("[data-route-skeleton]")).toHaveCount(0)
  // The server also renders the actions, but its buttons are disabled until Profile starts.
  await expect(page.locator("#p-wallet .wallet-actions button").first()).toBeEnabled()
  // While the coins load, the page keeps the same cards; the first coin then takes the first card's box.
  const loadingCard = page.locator("#p-coins .prizes[aria-hidden=true] > li").first()
  expect(await box(loadingCard)).toEqual(placeholder)
  expect((await profileFrames(page)).every((frame) => frame.endsWith(" / skeleton"))).toBe(true)
  owned.resolve()
  const coin = page.locator("#p-coins button.prize")
  await expect(coin).toHaveCount(1)
  await expect(coin).toBeVisible()
  expect(await box(page.locator("#p-coins li"))).toEqual(placeholder)
  expect((await profileFrames(page)).join()).not.toContain("Sign in")
})

test("before the warm-up, Profile does not claim signed out while the session is unknown", async ({
  page,
  isMobile,
}) => {
  await page.addInitScript(() => localStorage.setItem("privy:token", "restoring"))
  const manifest: Manifest = JSON.parse(readFileSync("dist/client/.vite/manifest.json", "utf8"))
  const sdk = "/" + manifest["src/privy-provider.ts"]!.file
  await page.route("**" + sdk, () => {})
  const release = await holdPayloads(page)
  // The held SDK keeps the load event from firing. The shell marks the session as unknown when it mounts, just
  // before it takes over the menu's clicks.
  await page.goto("/?lang=en", { waitUntil: "domcontentloaded" })
  await expect(page.locator("html")).toHaveAttribute("data-session", "unknown")
  await expect(page.locator(".account .sk-pill")).toBeVisible()
  await watchProfile(page)
  await press(page, "/profile", isMobile)
  await expect.poll(async () => (await profileFrames(page)).length).toBeGreaterThan(2)
  await expect(
    page.locator("[data-route-skeleton] #p-coins li .prize .prize-img").first(),
  ).toBeVisible()
  expect((await profileFrames(page)).join()).not.toContain("Sign in")
  release()
  await expect(page).toHaveURL("/profile?lang=en")
  await page.waitForTimeout(500)
  expect((await profileFrames(page)).join()).not.toContain("Sign in")
})

test("pages answer from memory after the warm-up, in the current language", async ({
  page,
  isMobile,
}) => {
  let payloads = 0
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (isPayload(url) && Object.hasOwn(h1, url.pathname)) payloads++
  })
  await page.goto("/?lang=en")
  await expect.poll(() => payloads).toBe(2)
  await page.waitForLoadState("networkidle")
  for (const path of ["/market", "/profile", "/", "/market", "/"] as const) {
    await press(page, path, isMobile)
    await expect(page).toHaveURL(path + "?lang=en")
    expect((await view(page)).h1).toEqual([h1[path]])
  }
  expect(payloads).toBe(2)
  await page.goBack()
  await expect(page).toHaveURL("/market?lang=en")
  await page.goForward()
  await expect(page).toHaveURL("/?lang=en")

  await openLanguageMenu(page)
  await page.locator("#site-menu-panel").getByRole("menuitem", { name: "日本語" }).click()
  await page.keyboard.press("Escape")
  await press(page, "/profile", isMobile)
  await expect(page).toHaveURL("/profile?lang=ja")
  expect((await view(page)).h1).toEqual(["マイページ"])
  await expect(page.locator("html")).toHaveAttribute("lang", "ja")
})

test("a missing page warms the menu too, although it has no page module", async ({
  page,
  isMobile,
}) => {
  let payloads = 0
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (isPayload(url) && Object.hasOwn(h1, url.pathname)) payloads++
  })
  await page.goto("/no-such-page?lang=en")
  await expect(page.locator("#content h1")).toHaveText(notFoundDisplay.heading)
  await expect.poll(() => payloads).toBe(3)
  await page.waitForLoadState("networkidle")
  await press(page, "/market", isMobile)
  await expect(page).toHaveURL((url) => url.pathname === "/market")
  expect((await view(page)).h1).toEqual([h1["/market"]])
  expect(payloads).toBe(3)
})

test("a page module that arrives during a press waits, and runs if the press is taken back", async ({
  page,
  isMobile,
}) => {
  const manifest: Manifest = JSON.parse(readFileSync("dist/client/.vite/manifest.json", "utf8"))
  const file = "/" + manifest["src/edition/market.ts"]!.file
  const module = Promise.withResolvers<void>()
  await page.route(
    "**" + file,
    async (route) => {
      await module.promise
      await route.continue()
    },
    { times: 1 },
  )
  const release = await holdPayloads(page)
  await Promise.all([
    page.waitForRequest((request) => new URL(request.url()).pathname === file),
    page.goto("/?lang=en", { waitUntil: "domcontentloaded" }),
  ])
  const bound = () =>
    page.evaluate(() => !!document.querySelector<HTMLButtonElement>("#draw-bar button")?.onclick)
  await press(page, "/market", isMobile)
  await expect(page.locator("[data-route-skeleton]")).toBeAttached()
  const cards = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("[data-route-skeleton] .prize")].slice(0, 6).map((card) => {
        const { height } = card.getBoundingClientRect()
        return [card.querySelector(".prize-left")?.textContent, Math.round(height * 10) / 10]
      }),
    )
  const drawn = await cards()
  expect(drawn).toHaveLength(6)

  // Gacha's module arrives behind Market's opening screen. It must not bind to those cards.
  const arrived = page.waitForResponse((response) => new URL(response.url()).pathname === file)
  module.resolve()
  await (await arrived).finished()
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  expect(await cards()).toEqual(drawn)
  expect(await bound()).toBe(false)

  // Taking the press back keeps Gacha, which now gets its controls.
  await press(page, "/", isMobile)
  await expect(page.locator("[data-route-skeleton]")).not.toBeAttached()
  await expect.poll(bound).toBe(true)
  expect((await view(page)).h1).toEqual([h1["/"]])

  await press(page, "/market", isMobile)
  release()
  await expect(page).toHaveURL("/market?lang=en")
  expect((await view(page)).h1).toEqual([h1["/market"]])
})

test("a page's module waits for a press made in the frame after its page committed", async ({
  page,
  isMobile,
}) => {
  // Market's page never arrives, so a press on it stays pending.
  await page.route(
    (url) => url.searchParams.has("_rsc") && url.pathname === "/market",
    () => {},
  )
  const warmed = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.searchParams.has("_rsc") && url.pathname === "/profile"
  })
  await page.goto("/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await warmed
  await press(page, "/profile", isMobile)
  await expect(page).toHaveURL("/profile?lang=en")
  const bound = () =>
    page.evaluate(() => !!document.querySelector<HTMLButtonElement>("#draw-bar button")?.onclick)
  // Market is pressed in the first frame after Gacha commits. This frame callback is requested during the commit,
  // before Gacha's module asks for the frame it starts after, so the press always lands first.
  await page.evaluate(() =>
    document.addEventListener(
      "luster-route",
      () =>
        requestAnimationFrame(() =>
          document
            .querySelector<HTMLAnchorElement>('#main-navigation a[data-locale-path="/market"]')!
            .click(),
        ),
      { once: true },
    ),
  )
  await press(page, "/", isMobile)
  await expect(page.locator('[data-route-skeleton="/market"]')).toBeAttached()
  await page.waitForTimeout(500)
  expect(await bound()).toBe(false)
  // Taking Market back leaves Gacha, which now gets its controls.
  await press(page, "/", isMobile)
  await expect(page.locator("[data-route-skeleton]")).not.toBeAttached()
  await expect.poll(bound).toBe(true)
  await expect(page).toHaveURL("/?lang=en")
})

test("a first press taken back before its frame leaves the next press to start the router after its frame", async ({
  page,
  isMobile,
}) => {
  await page.goto("/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await page.waitForLoadState("networkidle")
  const entries = await page.evaluate(() => history.length)
  // Market is pressed and taken back in one task, so the router never ran.
  await page.evaluate(() => {
    const link = (path: string) =>
      document.querySelector<HTMLAnchorElement>(`#main-navigation a[data-locale-path="${path}"]`)!
    link("/market").click()
    link("/").click()
  })
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => history.length)).toBe(entries)
  await expect(page).toHaveURL("/?lang=en")
  // The next press is still the router's first: the opening screen is painted before the router writes history.
  await page.evaluate(() => {
    const marks: string[] = []
    Object.assign(window, { marks })
    const replace = history.replaceState.bind(history)
    history.replaceState = (...args: Parameters<History["replaceState"]>) => {
      marks.push("history")
      replace(...args)
    }
    document.addEventListener("click", () => requestAnimationFrame(() => marks.push("frame")), {
      capture: true,
      once: true,
    })
  })
  await press(page, "/profile", isMobile)
  await expect(page).toHaveURL("/profile?lang=en")
  const marks = await page.evaluate(() => (window as unknown as { marks: string[] }).marks)
  expect(marks[0]).toBe("frame")
  expect(marks).toContain("history")
})

test("Back returns to the position the visitor left, also after a press is taken back", async ({
  page,
  isMobile,
}) => {
  await page.goto("/?lang=en")
  await page.waitForLoadState("networkidle")
  await page.evaluate(() => scrollTo(0, 700))
  await press(page, "/market", isMobile)
  await expect(page).toHaveURL("/market?lang=en")
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await page.goBack()
  await expect(page).toHaveURL("/?lang=en")
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(700)

  // Two presses in one frame, then the page being left: nothing is pushed and the position stays.
  const entries = await page.evaluate(() => history.length)
  await page.evaluate(() => {
    const link = (path: string) =>
      document.querySelector<HTMLAnchorElement>(`#main-navigation a[data-locale-path="${path}"]`)!
    link("/market").click()
    link("/profile").click()
    link("/").click()
  })
  await page.waitForTimeout(500)
  await expect(page).toHaveURL("/?lang=en")
  expect(await page.evaluate(() => [scrollY, history.length])).toEqual([700, entries])
  expect((await view(page)).current).toEqual(["/"])

  // A second press after the first one reached the router still keeps the position for Back.
  const release = await holdPayloads(page)
  await press(page, "/market", isMobile)
  await page.waitForTimeout(300)
  await press(page, "/profile", isMobile)
  await page.waitForTimeout(300)
  release()
  await expect(page).toHaveURL("/profile?lang=en")
  await page.goBack()
  await expect(page).toHaveURL(/\/(market)?\?lang=en$/)
  if (new URL(page.url()).pathname === "/market") await page.goBack()
  await expect(page).toHaveURL("/?lang=en")
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(700)
})

test("the last press wins while pages are loading, and history follows it", async ({
  page,
  isMobile,
}) => {
  const release = await holdPayloads(page)
  await page.goto("/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await press(page, "/market", isMobile)
  await press(page, "/profile", isMobile)
  expect((await view(page)).h1).toEqual([h1["/profile"]])
  // Pressing the page the visitor is still on takes the pending one back.
  await press(page, "/", isMobile)
  expect(await view(page)).toMatchObject({ current: ["/"], h1: [h1["/"]] })
  release()
  await page.waitForLoadState("networkidle")
  await expect(page).toHaveURL("/?lang=en")
  expect(await view(page)).toMatchObject({ current: ["/"], h1: [h1["/"]] })

  await press(page, "/market", isMobile)
  await press(page, "/profile", isMobile)
  await expect(page).toHaveURL("/profile?lang=en")
  await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/(market)?\?lang=en$/)
  const { pathname } = new URL(page.url())
  expect(await view(page)).toMatchObject({ current: [pathname], h1: [h1[pathname as MenuPath]] })
})

const pool = (left: number) => ({
  index: {
    indexedAt: 1,
    running: false,
    pool: {
      seeded: 100,
      pending: 0,
      availableSerials: Array.from({ length: left }, (_, i) => i + 1),
    },
  },
  items: [],
  pages: 1,
  total: 100,
})
const settled = (signature: string, serial: number) => ({
  kind: "settle",
  ok: true,
  serials: [serial],
  signature,
  blockTime: 1_797_000_000,
})

test("a return shows the last public numbers at once and replaces them with the new answer", async ({
  page,
  isMobile,
}) => {
  let left = 40
  let gate = Promise.resolve()
  await page.route("**/api/v3/inventory?*", async (route) => {
    const body = pool(left)
    await gate
    await route.fulfill({ json: body })
  })
  await page.route("**/api/v3/events?*", (route) =>
    route.fulfill({ json: { index: {}, items: [settled("a", 1)], pages: 1, total: 1 } }),
  )
  await page.clock.install()
  await page.goto("/?lang=en")
  await expect(page.locator("#m-left")).toHaveText("40/100")
  await press(page, "/market", isMobile)
  await expect(page.locator("#market-left")).toHaveText("40 of 100 coins left")
  await page.clock.fastForward(30_000)
  left = 39
  const answer = Promise.withResolvers<void>()
  gate = answer.promise
  await press(page, "/", isMobile)
  await expect(page).toHaveURL("/?lang=en")
  await expect(page.locator("#m-left")).toHaveText("40/100", { timeout: 2_000 })
  await expect(page.locator("#m-recent .sk")).toHaveCount(0)
  answer.resolve()
  await expect(page.locator("#m-left")).toHaveText("39/100")
})

test("leaving Gacha adds no pulls to the row the visitor no longer sees", async ({
  page,
  isMobile,
}) => {
  await page.route("**/api/v3/events?*", (route) =>
    route.fulfill({
      json: {
        index: {},
        items: Array.from({ length: 8 }, (_, i) => settled("s" + i, i + 1)),
        pages: 1,
        total: 8,
      },
    }),
  )
  const release = await holdPayloads(page)
  await page.goto("/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  const row = page.locator("#m-recent > li:not(.sk)")
  await expect(row.first()).toBeVisible()
  const before = await row.count()
  await press(page, "/market", isMobile)
  await expect(page.locator("[data-route-skeleton]")).toBeVisible()
  // Two frames: a resize observer answers in the first one.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  expect(await row.count()).toBeLessThanOrEqual(before)
  release()
})

test("the visible Market coin opens even when new detail requests stop responding", async ({
  page,
}) => {
  await answerRent(page)
  const payloads: string[] = []
  const assets: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith("/coins/") && isPayload(url))
      payloads.push(url.pathname + "?lang=" + url.searchParams.get("lang"))
    if (url.pathname.startsWith("/api/v3/assets/")) assets.push(url.pathname)
  })
  const waitForCoin = (serial: number, lang: string) =>
    page
      .waitForResponse((response) => {
        const url = new URL(response.url())
        return (
          url.pathname === "/coins/" + serial &&
          url.searchParams.get("lang") === lang &&
          isPayload(url)
        )
      })
      .then((response) => response.finished())

  await Promise.all([waitForCoin(51, "en"), page.goto("/market?lang=en")])
  await openLanguageMenu(page)
  await Promise.all([
    waitForCoin(51, "ja"),
    page.locator("#site-menu-panel").getByRole("menuitem", { name: "日本語" }).click(),
  ])
  const coin = (url: URL) => url.pathname === "/coins/10" && isPayload(url)
  const card = page.locator('.market-catalog a[data-serial="10"]')
  await expect(card).not.toBeInViewport()
  expect(payloads.some((href) => href.startsWith("/coins/10?"))).toBe(false)
  await Promise.all([waitForCoin(10, "ja"), card.scrollIntoViewIfNeeded()])
  expect(payloads.filter((href) => href === "/coins/51?lang=ja")).toHaveLength(1)
  expect(assets).toEqual([])
  const held = Promise.withResolvers<void>()
  await page.route(coin, async (route) => {
    await held.promise
    await route.continue().catch(() => {})
  })
  try {
    await card.click()
    const detail = page.locator('#coin-page[data-serial="10"]')
    await expect(detail.getByRole("heading", { level: 1 })).toHaveText("Korvia Owl", {
      timeout: 3_000,
    })
    await expect(detail.locator(".coin-price b")).toHaveText("￥300")
    await expect(detail.locator("a[data-free-draw]")).toHaveAttribute("href", "/?lang=ja")
    await detail.locator("a[data-free-draw]").click({ trial: true })
  } finally {
    held.resolve()
  }
})

test("Gacha has the first coin's detail before the visitor scrolls to its card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/?lang=en")
  const card = page.locator(".pool a.prize[data-serial]").first()
  const path = await card.getAttribute("data-locale-path")
  const fetched = () =>
    page.evaluate(
      (path) =>
        performance.getEntriesByType("resource").some((entry) => {
          const url = new URL(entry.name)
          const { responseEnd } = entry as PerformanceResourceTiming
          return url.pathname === path && url.searchParams.has("_rsc") && responseEnd > 0
        }),
      path,
    )
  await expect.poll(fetched, { timeout: 10_000 }).toBe(true)
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await expect(card, "less than half of the card shows").not.toBeInViewport({ ratio: 0.5 })
})

test("Gacha asks for its pack loop only after the first coins' details arrive", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "WebKit does not report the requests of a video")
  await page.setViewportSize({ width: 390, height: 844 })
  const asked: string[] = []
  const loop = (url: URL) => url.pathname === "/gacha/idle-loop-4x5.mp4"
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (loop(url)) asked.push("loop")
  })
  const held = Promise.withResolvers<void>()
  const detail = (url: URL) => url.pathname.startsWith("/coins/") && isPayload(url)
  await page.route(detail, async (route) => {
    await held.promise
    asked.push("detail released")
    await route.continue()
  })
  const first = page.waitForRequest((request) => detail(new URL(request.url())))
  await page.goto("/?lang=en")
  await first
  expect(asked).toEqual([])
  held.resolve()
  const video = page.locator("#m-stage video")
  await expect
    .poll(() => video.evaluate((node: HTMLVideoElement) => !node.paused && node.currentTime > 0))
    .toBe(true)
  expect(asked.indexOf("loop")).toBeGreaterThan(asked.lastIndexOf("detail released"))
})

test("Gacha still plays its pack loop when a coin's detail never answers", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const held = Promise.withResolvers<void>()
  let answered = false
  await page.route(
    (url) => url.pathname.startsWith("/coins/") && isPayload(url),
    async (route) => {
      await held.promise
      answered = true
      await route.abort().catch(() => {})
    },
  )
  try {
    await page.goto("/?lang=en")
    await expect
      .poll(() =>
        page
          .locator("#m-stage video")
          .evaluate((node: HTMLVideoElement) => !node.paused && node.currentTime > 0),
      )
      .toBe(true)
    expect(answered).toBe(false)
  } finally {
    held.resolve()
  }
})

test("a confirmed Market card press is visible until detail arrives and clears on Back", async ({
  page,
}) => {
  const held = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname.startsWith("/coins/") && isPayload(url),
    async (route) => {
      await held.promise
      await route.continue().catch(() => {})
    },
  )
  try {
    await page.goto("/market?lang=en")
    await expect(page.locator("#market-sort-filter")).toBeEnabled()
    const cards = page.locator(".market-catalog a.prize")
    const first = cards.first()
    const second = cards.nth(1)
    // Read the actual border box in the first animation frame following a confirmed press.
    // A held RSC keeps the same link on screen in both implementations.
    const confirmedWidth = first.evaluate((card) => {
      const width = card.getBoundingClientRect().width
      return new Promise<number>((resolve) => {
        card.addEventListener(
          "click",
          () => {
            requestAnimationFrame(() => resolve(card.getBoundingClientRect().width / width))
          },
          { once: true },
        )
      })
    })
    await first.focus()
    await first.press("Enter")
    expect(await confirmedWidth).toBeCloseTo(0.98, 3)
    await expect(first).toBeFocused()
    await second.click()
    await expect
      .poll(() =>
        second.evaluate((card) => {
          const transform = getComputedStyle(card).transform
          return transform !== "none" && new DOMMatrixReadOnly(transform).a < 0.999
        }),
      )
      .toBe(true)
    const destination = await second.getAttribute("href")
    held.resolve()
    await page.waitForURL((url) => url.pathname + url.search === destination)
    await expect(page.locator("#coin-page h1")).toBeVisible()
    await page.goBack()
    await expect(first).toBeVisible()
    await expect
      .poll(() => second.evaluate((card) => getComputedStyle(card).transform))
      .toBe("none")
  } finally {
    held.resolve()
  }
})

test("reduced motion confirms a Grail card with its border and preserves keyboard focus", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const release = await holdPayloads(page)
  try {
    await page.goto("/market?lang=en")
    await expect(page.locator("#market-sort-filter")).toBeEnabled()
    const card = page.locator(".market-catalog a.prize[data-tier=grail]").first()
    const initialBorder = await card.evaluate((el) => getComputedStyle(el).borderTopColor)
    await card.focus()
    await card.press("Space")
    await expect(card).toHaveCSS("border-top-color", initialBorder)
    await card.press("Enter")
    await expect(card).not.toHaveCSS("border-top-color", initialBorder)
    await expect(card).toHaveCSS("transform", "none")
    await expect(card).toHaveCSS("outline-color", initialBorder)
    await expect(card).toHaveCSS("outline-width", "2px")
    await expect(card).toHaveCSS("outline-offset", "5px")
    release()
    await expect(page.locator("#coin-page")).toBeVisible()
    await page.goBack()
    await expect(card).toHaveCSS("border-top-color", initialBorder)
  } finally {
    release()
  }
})

test("a failed document fallback releases the pressed card on the surviving WebKit Market", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "webkit", "WebKit retains the current Market after this fallback fails")
  const held = Promise.withResolvers<void>()
  const fallback = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === "/coins/51",
    async (route) => {
      await held.promise
      if (route.request().isNavigationRequest()) fallback.resolve()
      await route.abort("failed").catch(() => {})
    },
  )
  try {
    await page.goto("/market?lang=en")
    await expect(page.locator("#market-sort-filter")).toBeEnabled()
    const card = page.locator(".market-catalog a[data-serial='51']")
    await card.press("Enter")
    await expect(card).not.toHaveCSS("transform", "none")
    held.resolve()
    await fallback.promise
    await expect(page).toHaveURL(/\/market\?lang=en$/)
    await expect(card).toHaveCSS("transform", "none")
  } finally {
    held.resolve()
  }
})

for (const entry of ["document", "menu"] as const) {
  test(`Market does not start coin prefetch after leaving while its module is still loading (${entry})`, async ({
    page,
    isMobile,
  }) => {
    const manifest: Manifest = JSON.parse(readFileSync("dist/client/.vite/manifest.json", "utf8"))
    const module = "/" + manifest["src/edition/coin-grid.ts"].file
    const start = Promise.withResolvers<void>()
    const moduleRequested = Promise.withResolvers<void>()
    const detail = Promise.withResolvers<void>()
    const destination = Promise.withResolvers<void>()
    const requests: string[] = []
    await page.route(
      (url) => url.pathname === module,
      async (route) => {
        moduleRequested.resolve()
        await start.promise
        await route.continue().catch(() => {})
      },
    )
    await page.route(
      (url) => url.pathname.startsWith("/coins/"),
      async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (isPayload(url) || request.isNavigationRequest()) requests.push(url.pathname)
        if (url.pathname === "/coins/51") {
          destination.resolve()
          await detail.promise
        }
        await route.continue().catch(() => {})
      },
    )
    try {
      if (entry === "document") {
        await page.goto("/market?lang=en", { waitUntil: "domcontentloaded" })
      } else {
        await page.goto("/profile?lang=en")
        await expect(page.locator(".account .sign-in")).toBeEnabled()
        const sameDocument = await markDocument(page)
        await page.locator('#main-navigation a[data-locale-path="/market"]').click()
        await expect(page).toHaveURL(/\/market\?lang=en$/)
        expect(await sameDocument()).toBe(true)
      }
      await moduleRequested.promise
      const name = page.locator('.market-catalog [data-serial="51"] .prize-name')
      const box = (await name.boundingBox())!
      if (isMobile) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
      else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await destination.promise
      const card = page.locator('.market-catalog a[data-serial="51"]')
      await expect(card).toHaveCSS("transform", "matrix(0.98, 0, 0, 0.98, 0, 0)")
      start.resolve()
      await expect(page.locator("#market-sort-filter")).toBeEnabled()
      // The selected detail request is outstanding; the resumed Market still gets its
      // normal idle/IntersectionObserver delivery window.
      await page.waitForTimeout(650)
      expect(requests).toEqual(["/coins/51"])
      detail.resolve()
      await expect(page.locator("#coin-page h1")).toHaveText("Arethe Dolphin Nymph")
      const warmedOnReturn = page.waitForResponse((response) => {
        const url = new URL(response.url())
        return url.pathname === "/coins/52" && isPayload(url)
      })
      await page.goBack()
      await warmedOnReturn
      await expect(name).toBeVisible()
    } finally {
      start.resolve()
      detail.resolve()
    }
  })
}

for (const outcome of ["failed", "no content"] as const)
  test(`an early native Market card press clears after a ${outcome} document on WebKit`, async ({
    page,
    browserName,
    isMobile,
  }) => {
    test.skip(
      browserName !== "webkit",
      "WebKit can keep the old document without a navigation error event",
    )
    const scripts = Promise.withResolvers<void>()
    const arrived = Promise.withResolvers<void>()
    const response = Promise.withResolvers<void>()
    await page.route("**/*", async (route) => {
      const request = route.request()
      if (request.resourceType() === "script") {
        await scripts.promise
        return route.continue().catch(() => {})
      }
      if (request.isNavigationRequest() && new URL(request.url()).pathname === "/coins/51") {
        arrived.resolve()
        await response.promise
        return outcome === "failed" ? route.abort("failed") : route.fulfill({ status: 204 })
      }
      return route.continue()
    })
    try {
      await page.goto("/market?lang=en", { waitUntil: "commit" })
      const card = page.locator('.market-catalog a[data-serial="51"]')
      const name = card.locator(".prize-name")
      await expect(name).toBeVisible()
      const sameDocument = await markDocument(page)
      const b = (await name.boundingBox())!
      if (isMobile) await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2)
      else await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
      await arrived.promise
      await expect
        .poll(() =>
          page.evaluate(() => {
            const card = document.querySelector('.market-catalog a[data-serial="51"]')!
            return getComputedStyle(card).transform
          }),
        )
        .toBe("matrix(0.98, 0, 0, 0.98, 0, 0)")
      response.resolve()
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              document
                .querySelector('.market-catalog a[data-serial="51"]')
                ?.hasAttribute("data-opening"),
            ),
          { timeout: 3000 },
        )
        .toBe(false)
      expect(await sameDocument()).toBe(true)
      await expect(page).toHaveURL(/\/market\?lang=en$/)
    } finally {
      response.resolve()
      scripts.resolve()
    }
  })

type BrowserQueue = {
  held: { url: string; reject: (error: DOMException) => void }[]
  started: { url: string; priority: string | undefined }[]
}
type FixtureWindow = Window & {
  marketQueue: BrowserQueue
  __VINEXT_RSC_PREFETCH_CACHE__?: Map<string, { pending?: Promise<void> }>
}

const isCoinPayload = (url: URL) =>
  /^\/coins\/\d+$/.test(url.pathname) && url.searchParams.has("_rsc")

async function holdFourCardPrefetches(page: Page, visibleCount = 5) {
  await page.addInitScript((visibleCount) => {
    const queue: BrowserQueue = { held: [], started: [] }
    const fixture = window as unknown as FixtureWindow
    fixture.marketQueue = queue
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        // The test cards fit in either viewport. The production observer still decides what to warm.
        const style = document.createElement("style")
        style.textContent = `
          .market-catalog .prizes { grid-template-columns: repeat(${visibleCount}, minmax(0, 1fr)) !important }
          .market-catalog .prizes > li:nth-child(n+${visibleCount + 1}) { display: none !important }
          .market-catalog .prize { min-height: 72px !important; height: 72px !important; overflow: hidden }
          .market-catalog .prize .prize-img { display: none !important }
        `
        document.head.append(style)
      },
      { once: true },
    )
    const native = fixture.fetch.bind(fixture)
    fixture.fetch = function (input, init) {
      const url = new URL(input instanceof Request ? input.url : input, location.href)
      const headers = new Headers(init?.headers)
      const priority = (init as (RequestInit & { priority?: string }) | undefined)?.priority
      const coin = /^\/coins\/\d+$/.test(url.pathname)
      const menu = url.pathname === "/profile" && url.searchParams.get("lang") === "ja"
      if (
        url.origin === location.origin &&
        (coin || menu) &&
        url.searchParams.has("_rsc") &&
        headers.get("next-url") === "/market?lang=en"
      ) {
        if (coin && priority === "low" && queue.held.length < 4 && queue.started.length === 0)
          return new Promise<Response>((_, reject) => queue.held.push({ url: url.href, reject }))
        queue.started.push({ url: url.href, priority })
      }
      return native(input, init)
    }
  }, visibleCount)
  await page.goto("/market?lang=en", { waitUntil: "domcontentloaded" })
  const cards = page.locator(".market-catalog a.prize:visible")
  await expect(cards).toHaveCount(visibleCount)
  await expect
    .poll(() =>
      cards.evaluateAll((elements) =>
        elements.every((element) => {
          const bounds = element.getBoundingClientRect()
          return bounds.top >= 0 && bounds.bottom <= innerHeight
        }),
      ),
    )
    .toBe(true)
  await page.waitForFunction(
    () => (window as unknown as FixtureWindow).marketQueue.held.length === 4,
  )
  const held = await page.evaluate(() =>
    (window as unknown as FixtureWindow).marketQueue.held.map(({ url }) => new URL(url).pathname),
  )
  const remaining = (
    await cards.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-locale-path")!),
    )
  ).filter((path) => !held.includes(path))
  expect(remaining).toHaveLength(visibleCount - 4)
  return remaining.map((path) => ({
    path,
    card: page.locator(`.market-catalog a[data-locale-path="${path}"]`),
  }))
}

test.describe("Market prefetch queue", () => {
  test.beforeEach(({ browserName }) => {
    test.skip(
      browserName !== "webkit",
      "WebKit's document replacement can suspend optional prefetch",
    )
  })

  for (const entry of ["document", "card fallback"] as const) {
    for (const outcome of ["failed", "204"] as const) {
      test(`Market resumes the same queued card after a ${outcome} ${entry}`, async ({
        page,
        isMobile,
      }) => {
        const [{ path, card }, pressed] = await holdFourCardPrefetches(
          page,
          entry === "document" ? 5 : 6,
        )
        const sameDocument = await markDocument(page)
        const boundary = Promise.withResolvers<boolean>()
        await page.exposeBinding("checkDepartureQueue", (_, catalogDeparting: boolean) => {
          boundary.resolve(catalogDeparting)
        })
        await page.evaluate(() => {
          window.addEventListener(
            "beforeunload",
            () => {
              const fixture = window as unknown as FixtureWindow & {
                checkDepartureQueue: (catalogDeparting: boolean) => Promise<void>
              }
              const catalogDeparting =
                document.querySelector(".market-catalog")?.hasAttribute("data-departing") ?? false
              const channel = new MessageChannel()
              channel.port1.onmessage = () => {
                channel.port1.close()
                channel.port2.close()
                void fixture.checkDepartureQueue(catalogDeparting)
              }
              fixture.marketQueue.held[0].reject(
                new DOMException("Fixture frees one slot", "AbortError"),
              )
              // The next task sees the promise reactions and microtasks from releasing the slot.
              channel.port2.postMessage(null)
            },
            { once: true },
          )
        })
        const starts = (target = path) =>
          page.evaluate(
            (path) =>
              (window as unknown as FixtureWindow).marketQueue.started.filter(
                ({ url }) => new URL(url).pathname === path,
              ),
            target,
          )
        const warmed = page.waitForResponse(
          (response) => {
            const url = new URL(response.url())
            return url.pathname === path && isCoinPayload(url) && response.status() === 200
          },
          { timeout: 12_000 },
        )
        void warmed.catch(() => {})
        let failedRsc = 0
        let documentAttempts = 0
        let checkpoint: boolean | undefined
        let begunBeforeResponse: Awaited<ReturnType<typeof starts>> | undefined
        await page.route(
          (url) =>
            url.pathname === (pressed?.path ?? "/") &&
            url.searchParams.get("lang") === (pressed ? "en" : "ja"),
          async (route) => {
            const request = route.request()
            if (!request.isNavigationRequest()) {
              if (!pressed || !isCoinPayload(new URL(request.url()))) return route.continue()
              failedRsc++
              return route.abort("failed")
            }
            documentAttempts++
            try {
              checkpoint = await Promise.race([
                boundary.promise,
                new Promise<undefined>((resolve) => setTimeout(resolve, 3_000)),
              ])
              if (checkpoint !== undefined) begunBeforeResponse = await starts()
            } finally {
              if (outcome === "failed") await route.abort("failed")
              else await route.fulfill({ status: 204 })
            }
          },
        )
        if (pressed) {
          const click = isMobile ? pressed.card.tap() : pressed.card.click()
          await click.catch(() => {})
        } else {
          await page.goto("/?lang=ja", { waitUntil: "commit", timeout: 6_000 }).catch(() => {})
        }
        await expect.poll(() => begunBeforeResponse, { timeout: 5_000 }).toBeDefined()
        expect(documentAttempts).toBe(1)
        if (pressed) {
          expect(failedRsc).toBeGreaterThan(0)
          const [claimed] = await starts(pressed.path)
          expect(claimed?.priority, "the press promotes an already queued request").toBe("low")
        }
        expect(checkpoint, "catalog exit marker reflects the actual entry").toBe(Boolean(pressed))
        expect(begunBeforeResponse, "queued fetch attempts before the document response").toEqual(
          [],
        )
        await expect(page).toHaveURL(/\/market\?lang=en$/)
        expect(await sameDocument()).toBe(true)
        const response = await warmed
        expect(response.headers()["content-type"]).toContain("text/x-component")
        expect(await response.finished()).toBeNull()
        const expected = [{ url: response.url(), priority: "low" }]
        expect(await starts()).toEqual(expected)
        if (isMobile) await card.tap()
        else await card.click()
        await expect(page.locator("#coin-page h1")).toBeVisible()
        expect(await starts()).toEqual(expected)
      })
    }
  }

  for (const outcome of ["failed", "204"] as const)
    test(`Market resumes the same queued menu prefetch after a ${outcome} card fallback`, async ({
      page,
      isMobile,
    }) => {
      const [{ path, card }] = await holdFourCardPrefetches(page)
      const sameDocument = await markDocument(page)
      const releaseCardRsc = Promise.withResolvers<void>()
      const releaseDocument = Promise.withResolvers<void>()
      await page.route(
        (url) => url.pathname === path && url.searchParams.get("lang") === "en",
        async (route) => {
          const request = route.request()
          if (request.isNavigationRequest()) {
            await releaseDocument.promise
            return outcome === "failed" ? route.abort("failed") : route.fulfill({ status: 204 })
          }
          if (!isCoinPayload(new URL(request.url()))) return route.continue()
          await releaseCardRsc.promise
          return route.abort("failed")
        },
      )
      const cardRsc = page.waitForRequest((request) => {
        const url = new URL(request.url())
        return url.pathname === path && isCoinPayload(url)
      })
      const fallback = page.waitForRequest(
        (request) => request.isNavigationRequest() && new URL(request.url()).pathname === path,
      )
      void fallback.catch(() => {})
      const pressCard = isMobile ? card.tap() : card.click()
      void pressCard.catch(() => {})

      const displayChanged = () =>
        page.evaluate(() => document.dispatchEvent(new Event("luster-display")))
      const starts = () =>
        page.evaluate(() =>
          (window as unknown as FixtureWindow).marketQueue.started.filter(({ url }) => {
            const target = new URL(url)
            return target.pathname === "/profile" && target.searchParams.get("lang") === "ja"
          }),
        )
      try {
        await cardRsc
        // Give the normal display listener an uncached menu URL while the card's RSC
        // is held. Setup during beforeunload may be rejected before it enters the queue.
        await link(page, "/profile").evaluate(
          (anchor: HTMLAnchorElement) => (anchor.href = "/profile?lang=ja"),
        )
        await displayChanged()
        const pending = await page.waitForFunction(() => {
          const fixture = window as unknown as FixtureWindow
          for (const [key, entry] of fixture.__VINEXT_RSC_PREFETCH_CACHE__ ?? []) {
            const url = new URL(key.split("\0")[0], location.href)
            if (
              entry.pending &&
              url.pathname === "/profile" &&
              url.searchParams.get("lang") === "ja" &&
              url.searchParams.has("_rsc")
            )
              return url.href
          }
        })
        const queuedUrl = await pending.jsonValue()
        expect(await starts(), "four held card prefetches keep the menu request queued").toEqual([])

        releaseCardRsc.resolve()
        await fallback
        expect(await sameDocument()).toBe(true)
        expect(
          await page.evaluate(() =>
            document.querySelector(".market-catalog")?.hasAttribute("data-departing"),
          ),
          "card fallback is leaving the Market document",
        ).toBe(true)
        await displayChanged()
        const warmed = page.waitForResponse((response) => response.url() === queuedUrl, {
          timeout: 12_000,
        })
        void warmed.catch(() => {})
        await page.evaluate(async () => {
          const { held } = (window as unknown as FixtureWindow).marketQueue
          for (const slot of held)
            slot.reject(new DOMException("Fixture frees a slot", "AbortError"))
          // A new task runs after the slot release and queue drain microtasks.
          const channel = new MessageChannel()
          await new Promise<void>((resolve) => {
            channel.port1.onmessage = () => {
              channel.port1.close()
              channel.port2.close()
              resolve()
            }
            channel.port2.postMessage(null)
          })
        })
        expect(
          await starts(),
          "menu fetch attempts immediately before the document response",
        ).toEqual([])
        releaseDocument.resolve()

        const response = await warmed
        expect(response.status()).toBe(200)
        expect(response.headers()["content-type"]).toContain("text/x-component")
        expect(await response.finished()).toBeNull()
        await expect(page).toHaveURL(/\/market\?lang=en$/)
        expect(await sameDocument()).toBe(true)
        expect(await starts()).toEqual([{ url: queuedUrl, priority: "low" }])
      } finally {
        releaseCardRsc.resolve()
        releaseDocument.resolve()
        await pressCard.catch(() => {})
      }
    })

  test("pressing the queued Market card takes a slot without waiting for its four neighbors", async ({
    page,
    isMobile,
  }) => {
    const [{ path, card }] = await holdFourCardPrefetches(page)
    const sameDocument = await markDocument(page)
    if (isMobile) await card.tap()
    else await card.click()
    await expect(page.locator("#coin-page h1")).toBeVisible()
    await expect(page).toHaveURL(new RegExp(path + "\\?lang=en$"))
    expect(await sameDocument()).toBe(true)
    const starts = await page.evaluate((path) => {
      const queue = (window as unknown as FixtureWindow).marketQueue
      return queue.started
        .filter(({ url }) => new URL(url).pathname === path)
        .map(({ priority }) => priority)
    }, path)
    expect(starts).toEqual(["low"])
  })
})
