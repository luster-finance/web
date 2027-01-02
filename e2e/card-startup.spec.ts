import { readFileSync } from "node:fs"

import { type CDPSession, expect } from "@playwright/test"

import { markDocument } from "./same-document"
import { test } from "./test"

test.use({ screenshot: "off" })
test.skip(({ browserName }) => browserName !== "chromium", "Chromium startup history and stop")

type Frame = {
  time: number
  scale: number
  otherScale: number
  visible: boolean
  ready: boolean
}

const framePrefix = "card startup frame "
const clickPrefix = "card startup click "
const departureKey = "luster-test-card-at-pagehide"

function browserEntryPath() {
  const manifest = JSON.parse(readFileSync("dist/client/.vite/manifest.json", "utf8")) as Record<
    string,
    { file: string }
  >
  return "/" + manifest["virtual:vinext-app-browser-entry"].file
}

for (const [name, path, grid, stop] of [
  ["Market", "/market", ".market-catalog", null],
  ["Gacha", "/", ".pool", null],
  ["Market", "/market", ".market-catalog", "before"],
  ["Gacha", "/", ".pool", "before"],
  ["Market", "/market", ".market-catalog", "after"],
  ["Gacha", "/", ".pool", "after"],
] as const) {
  const behavior = stop
    ? `releases the first coin press when the browser stops ${stop} startup`
    : "keeps the first coin press through startup until its detail arrives"
  test(`${name} ${behavior}`, async ({ page, context, isMobile }, info) => {
    const entry = browserEntryPath()
    const source = path + "?lang=en"
    const target = "/coins/51?lang=en"
    const selector = `${grid} a.prize[data-serial="51"]`
    const startup = Promise.withResolvers<void>()
    const startupRequested = Promise.withResolvers<void>()
    const detail = Promise.withResolvers<void>()
    const detailRequested = Promise.withResolvers<void>()
    const frames: Frame[] = []
    const clicks: { trusted: boolean; ready: boolean }[] = []
    const failures: { url: string; reason?: string }[] = []
    const detailResponses: number[] = []
    let departure: Frame | null = null
    let replaced = false
    let replacedAtStop: boolean | undefined
    page.on("console", (message) => {
      const text = message.text()
      if (text.startsWith(framePrefix)) frames.push(JSON.parse(text.slice(framePrefix.length)))
      if (text.startsWith(clickPrefix)) clicks.push(JSON.parse(text.slice(clickPrefix.length)))
      if (text === "card startup replaced") replaced = true
    })
    page.on("requestfailed", (request) => {
      if (request.isNavigationRequest())
        failures.push({ url: request.url(), reason: request.failure()?.errorText })
    })
    page.on("response", (response) => {
      if (response.request().isNavigationRequest() && response.url().endsWith(target))
        detailResponses.push(response.status())
    })
    await page.route(
      (url) => url.pathname === entry,
      async (route) => {
        startupRequested.resolve()
        await startup.promise
        await route.continue()
      },
    )
    await page.route(
      (url) => url.pathname + url.search === target,
      async (route) => {
        if (route.request().isNavigationRequest()) {
          detailRequested.resolve()
          await detail.promise
        }
        await route.continue()
      },
    )
    await page.addInitScript(
      ({ selector, grid, framePrefix, clickPrefix, departureKey }) => {
        const ready = () => !!document.querySelector("#main-navigation[data-routed]")
        const scale = (element: Element) => {
          let result = 1
          for (let node: Element | null = element; node; node = node.parentElement) {
            const transform = getComputedStyle(node).transform
            result *= new DOMMatrixReadOnly(transform === "none" ? undefined : transform).a
          }
          return result
        }
        let clicked = false
        window.navigation.addEventListener("currententrychange", (event) => {
          if (clicked && event.navigationType === "replace") console.debug("card startup replaced")
        })
        window.addEventListener(
          "click",
          (event) => {
            const card = event.target instanceof Element && event.target.closest(selector)
            if (!card || clicked) return
            clicked = true
            console.debug(
              clickPrefix + JSON.stringify({ trusted: event.isTrusted, ready: ready() }),
            )
            const other = document.querySelector(
              `${grid} a.prize[data-serial]:not([data-serial="51"])`,
            )!
            const sample = (time: number): Frame => {
              const rect = card.getBoundingClientRect()
              return {
                time,
                scale: scale(card),
                otherScale: scale(other),
                visible:
                  card.isConnected &&
                  rect.bottom > 0 &&
                  rect.top < innerHeight &&
                  card.checkVisibility(),
                ready: ready(),
              }
            }
            const frame = (time: number) => {
              if (document.visibilityState !== "visible") return
              console.debug(framePrefix + JSON.stringify(sample(time)))
              requestAnimationFrame(frame)
            }
            window.addEventListener(
              "pagehide",
              () => {
                sessionStorage.setItem(departureKey, JSON.stringify(sample(performance.now())))
              },
              { capture: true, once: true },
            )
            requestAnimationFrame(frame)
          },
          { capture: true },
        )
      },
      { selector, grid, framePrefix, clickPrefix, departureKey },
    )
    const link = page.locator(selector)
    const label = link.locator(".prize-name")
    let input: Promise<void> | undefined
    try {
      expect((await page.goto(source, { waitUntil: "commit" }))?.status()).toBe(200)
      await startupRequested.promise
      await label.scrollIntoViewIfNeeded()
      const sameDocument = await markDocument(page)
      const point = await label.boundingBox()
      expect(point).not.toBeNull()
      const x = point!.x + point!.width / 2
      const y = point!.y + point!.height / 2
      input = isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
      await detailRequested.promise
      expect(clicks).toEqual([{ trusted: true, ready: false }])
      await expect
        .poll(() => frames.some((frame) => frame.visible && frame.scale === 0.98))
        .toBe(true)
      const pressedAt = frames.findIndex((frame) => frame.visible && frame.scale === 0.98)
      if (stop !== "before") {
        startup.resolve()
        await expect.poll(() => frames.some((frame) => frame.ready)).toBe(true)
        // Keep the real document response held beyond the 200 ms release transition.
        const readyAt = frames.find((frame) => frame.ready)!.time
        await expect.poll(() => (frames.at(-1)?.time ?? 0) - readyAt).toBeGreaterThan(250)
        expect(page.url()).toBe(new URL(source, page.url()).href)
      }
      if (stop) {
        expect(failures).toEqual([])
        expect(detailResponses).toEqual([])
        expect(frames.at(-1)?.scale, "the detail is pending when the browser stops").toBe(0.98)
        replacedAtStop = replaced
        const browser = await context.newCDPSession(page)
        await browser.send("Page.stopLoading")
        await expect
          .poll(() => failures)
          .toEqual([{ url: new URL(target, page.url()).href, reason: "net::ERR_ABORTED" }])
        await expect(page).toHaveURL(source)
        await expect(link).toBeVisible()
        expect(await sameDocument()).toBe(true)
        expect(detailResponses).toEqual([])
        await expect(link, "the canceled detail restores the card to 1").toHaveCSS(
          "transform",
          "none",
          { timeout: 2000 },
        )
        if (stop === "after") {
          detail.resolve()
          await label.click()
          await expect(page).toHaveURL(target)
          await expect(page.locator('#coin-page[data-serial="51"] h1')).toHaveText(
            "Arethe Dolphin Nymph",
          )
          await page.goBack({ waitUntil: "commit" })
          await expect(page).toHaveURL(source)
          await expect(link).toHaveCSS("transform", "none")
        }
        return
      }
      expect(failures).toEqual([])
      detail.resolve()
      await input
      await expect(page).toHaveURL(target)
      await expect(page.locator('#coin-page[data-serial="51"] h1')).toHaveText(
        "Arethe Dolphin Nymph",
      )
      await expect.poll(() => detailResponses).toEqual([200])
      expect(await sameDocument()).toBe(false)
      departure = await page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null"),
        departureKey,
      )
      expect(departure).toMatchObject({ visible: true, scale: 0.98, otherScale: 1 })
      const pending = frames.slice(pressedAt)
      expect(
        pending.filter(({ visible, scale }) => !visible || Math.abs(scale - 0.98) > 0.0005),
        "the selected card stays at 0.98 while the detail document is pending",
      ).toEqual([])
      expect(
        pending.filter(({ otherScale }) => Math.abs(otherScale - 1) > 0.0005),
        "only the selected card shrinks",
      ).toEqual([])
      await page.goBack({ waitUntil: "commit" })
      await expect(page).toHaveURL(source)
      await expect(link).toBeVisible()
      await expect(link).toHaveCSS("transform", "none")
    } finally {
      startup.resolve()
      detail.resolve()
      await input?.catch(() => {})
      await info.attach("old document card samples", {
        body: JSON.stringify({
          clicks,
          replaced,
          replacedAtStop,
          failures,
          detailResponses,
          departure,
          frames,
        }),
        contentType: "application/json",
      })
    }
  })
}

async function press(cdp: CDPSession, isMobile: boolean, { x, y }: { x: number; y: number }) {
  // The native request can outlive these inputs. Let Chromium deliver the release independently.
  if (isMobile) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
    void cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }).catch(() => {})
  } else {
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    })
    void cdp
      .send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        clickCount: 1,
      })
      .catch(() => {})
  }
}

for (const [destinationName, target, link, heading] of [
  [
    "a second card",
    "/coins/52",
    '.market-catalog a[data-serial="52"] .prize-name',
    '#coin-page[data-serial="52"] h1',
  ],
  ["the Gacha menu", "/", '#main-navigation a[data-locale-path="/"]', ".pool a.prize"],
] as const) {
  test(`Market restores its startup history and scroll after opening ${destinationName}`, async ({
    page,
    context,
    isMobile,
  }) => {
    const source = "/market?lang=en"
    const first = "/coins/51?lang=en"
    const firstLabel = '.market-catalog a[data-serial="51"] .prize-name'
    const startup = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const ready = Promise.withResolvers<void>()
    const entry = browserEntryPath()
    page.on("console", (message) => {
      if (message.text() === "card history ready") ready.resolve()
    })
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (document.querySelector("#main-navigation[data-routed]")) {
          console.debug("card history ready")
          observer.disconnect()
        }
      })
      observer.observe(document, { subtree: true, childList: true, attributes: true })
    })
    await context.route(
      (url) => url.pathname === entry,
      async (route) => {
        await startup.promise
        await route.continue()
      },
    )
    await context.route(
      (url) => url.pathname + url.search === first,
      async (route) => {
        if (route.request().isNavigationRequest()) {
          held.resolve()
          await release.promise
        }
        await route.continue().catch(() => {})
      },
    )
    const cdp = await context.newCDPSession(page)
    try {
      await page.goto(source, { waitUntil: "commit" })
      await page.locator(firstLabel).waitFor()
      expect(await page.locator("#main-navigation").getAttribute("data-routed")).toBeNull()
      const sameDocument = await markDocument(page)
      const original = await page.evaluate(
        ({ firstLabel, link }) => {
          scrollTo({ top: 140, behavior: "instant" })
          const point = (selector: string) => {
            const rect = document.querySelector(selector)!.getBoundingClientRect()
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
          }
          return {
            entry: navigation.currentEntry?.key,
            y: scrollY,
            first: point(firstLabel),
            second: point(link),
          }
        },
        { firstLabel, link },
      )
      expect(original.entry).toBeDefined()
      expect(original.y).toBeGreaterThan(0)
      await press(cdp, isMobile, original.first)
      await test.step("hold the first document request", () => held.promise)
      startup.resolve()
      await test.step("finish startup in the original document", () => ready.promise)
      const canceled = page.waitForEvent("requestfailed", {
        predicate: (request) => request.isNavigationRequest() && request.url().endsWith(first),
      })
      void canceled.catch(() => {})
      await press(cdp, isMobile, original.second)
      await page.waitForURL(target + "?lang=en", { waitUntil: "commit", timeout: 4500 })
      await test.step("cancel the first document request", async () => {
        await cdp.send("Page.stopLoading")
        release.resolve()
        expect((await canceled).failure()?.errorText).toBe("net::ERR_ABORTED")
      })
      await expect(page).toHaveURL(target + "?lang=en")
      await expect(page.locator(heading).first()).toBeVisible()
      expect(await sameDocument()).toBe(true)
      const expectRestored = async () => {
        await expect(page).toHaveURL(source)
        await expect(page.locator(firstLabel)).toBeVisible()
        await expect
          .poll(() =>
            page.evaluate(() => ({
              key: navigation.currentEntry?.key,
              index: history.state?.__vinext_historyIndex,
              savedY: history.state?.__vinext_scrollY,
            })),
          )
          .toEqual({ key: original.entry, index: 0, savedY: original.y })
        await expect.poll(() => page.evaluate(() => scrollY)).toBe(original.y)
      }
      await page.goBack({ waitUntil: "commit" })
      await expectRestored()
      await page.goForward({ waitUntil: "commit" })
      await expect(page).toHaveURL(target + "?lang=en")
      await expect(page.locator(heading).first()).toBeVisible()
      await page.goBack({ waitUntil: "commit" })
      await expectRestored()
    } finally {
      startup.resolve()
      release.resolve()
    }
  })
}

for (const changeLanguage of [true, false]) {
  const choice = changeLanguage
    ? "selecting Japanese"
    : "closing the language menu without a choice"
  test(`Market restores its startup history after ${choice}`, async ({
    page,
    context,
    isMobile,
  }, info) => {
    const entry = browserEntryPath()
    const first = "/coins/51?lang=en"
    const source = "/market?lang=en"
    const locale = changeLanguage ? "ja" : "en"
    const controls = {
      card: '.market-catalog a[data-serial="51"] .prize-name',
      menu: ".menu-trigger",
      language: '#site-menu-panel button[aria-controls="site-menu-languages"]',
      japanese: '#site-menu-languages button[lang="ja"]',
      gacha: '#main-navigation a[data-locale-path="/"]',
    }
    type Control = keyof typeof controls
    type Metadata = { index: number | null; tree: string | null; savedY: number | null }
    type Sample = {
      url: string
      lang: string
      heading: string | null
      ready: boolean
      y: number
      key: string | undefined
      publicState: Metadata
      pending: (Metadata & { sameEntry: boolean }) | null
      points: Partial<Record<Control, { x: number; y: number }>>
      panelOpen: boolean
      scale: string | null
    }
    const startup = Promise.withResolvers<void>()
    const startupRequested = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const clicked: { control: Control; ready: boolean; trusted: boolean }[] = []
    const documentResult: (number | string)[] = []
    const checkpoints: { label: string; sample?: Sample; documentResult: (number | string)[] }[] =
      []
    let latest: Sample | undefined
    const prefix = "card language startup "
    page.on("console", (message) => {
      if (!message.text().startsWith(prefix)) return
      const observation = JSON.parse(message.text().slice(prefix.length))
      if (observation.sample) latest = observation.sample
      else clicked.push(observation.click)
    })
    await page.addInitScript(
      ({ controls, prefix }) => {
        const ready = () => !!document.querySelector("#main-navigation[data-routed]")
        const metadata = (state: History["state"]) => ({
          index: state?.__vinext_historyIndex ?? null,
          tree: state?.__vinext_treeSnapshotId ?? null,
          savedY: state?.__vinext_scrollY ?? null,
        })
        const emit = (observation: object) => console.debug(prefix + JSON.stringify(observation))
        const targets = Object.entries(controls)
        window.addEventListener(
          "click",
          (event) => {
            if (!(event.target instanceof Element)) return
            const target = event.target
            const match = targets.find(([, selector]) => target.closest(selector))
            if (match)
              emit({ click: { control: match[0], ready: ready(), trusted: event.isTrusted } })
          },
          { capture: true, passive: true },
        )
        // A native navigation is still pending. Read the old document from inside it so a
        // Playwright locator does not wait for the new document before it can click the menu.
        let previous = ""
        setInterval(() => {
          const card = document.querySelector(controls.card)?.closest("a")
          const catalog = card?.closest(".market-catalog") as
            | (Element & {
                cardHistory?: { state: History["state"]; entry: NavigationHistoryEntry }
              })
            | null
          const pending = catalog?.cardHistory
          const heading = document.querySelector<HTMLElement>("#content h1")
          const points = Object.fromEntries(
            targets.flatMap(([control, selector]) => {
              const element = document.querySelector(selector)
              if (!element || element.closest("[inert], :disabled, [aria-disabled=true]")) return []
              const rect = element.getBoundingClientRect()
              const x = rect.x + rect.width / 2
              const y = rect.y + rect.height / 2
              const hit = document.elementFromPoint(x, y)
              return hit && element.contains(hit) ? [[control, { x, y }]] : []
            }),
          )
          const sample = {
            url: location.pathname + location.search,
            lang: document.documentElement.lang,
            heading: heading?.checkVisibility() ? heading.textContent?.trim() : null,
            ready: ready(),
            y: scrollY,
            key: navigation.currentEntry?.key,
            publicState: metadata(history.state),
            pending: pending
              ? { ...metadata(pending.state), sameEntry: pending.entry === navigation.currentEntry }
              : null,
            points,
            panelOpen: !!document.querySelector("#site-menu-panel[data-open]"),
            scale: card ? getComputedStyle(card).transform : null,
          }
          const current = JSON.stringify(sample)
          if (current === previous) return
          previous = current
          emit({ sample })
        }, 50)
      },
      { controls, prefix },
    )
    await page.route(
      (url) => url.pathname === entry,
      async (route) => {
        startupRequested.resolve()
        await startup.promise
        await route.continue()
      },
    )
    const isFirstDocument = (request: import("@playwright/test").Request) =>
      request.resourceType() === "document" &&
      request.isNavigationRequest() &&
      request.method() === "GET" &&
      request.url().endsWith(first)
    await page.route(
      (url) => url.pathname + url.search === first,
      async (route) => {
        if (isFirstDocument(route.request())) {
          held.resolve()
          await release.promise
        }
        await route.continue().catch(() => {})
      },
    )
    page.on("response", (response) => {
      if (isFirstDocument(response.request())) documentResult.push(response.status())
    })
    page.on("requestfailed", (request) => {
      if (isFirstDocument(request)) documentResult.push(request.failure()!.errorText)
    })

    const cdp = await context.newCDPSession(page)
    const observe = async (label: string, matches: (sample: Sample) => boolean) => {
      await expect.poll(() => !!latest && matches(latest), { message: label }).toBe(true)
      const sample = latest!
      checkpoints.push({ label, sample, documentResult: [...documentResult] })
      return sample
    }
    const tap = async (control: Control, ready: boolean) => {
      const sample = await observe(`${control} accepts input`, (sample) => !!sample.points[control])
      const prior = clicked.length
      await press(cdp, isMobile, sample.points[control]!)
      await expect.poll(() => clicked.slice(prior)).toEqual([{ control, ready, trusted: true }])
    }

    try {
      expect((await page.goto(source, { waitUntil: "commit" }))?.status()).toBe(200)
      await startupRequested.promise
      await page.locator(controls.card).waitFor()
      const sameDocument = await markDocument(page)
      await page.evaluate(() => scrollTo({ top: 140, behavior: "instant" }))
      const original = await observe(
        "English Market before startup",
        (s) => s.url === source && s.lang === "en" && s.y === 140 && !s.ready,
      )
      expect(original.key).toBeTruthy()
      await tap("card", false)
      await test.step("hold the native GET for coin 51", () => held.promise)
      startup.resolve()
      await observe("startup completes while the detail is held", (s) => s.ready)
      await tap("menu", true)
      await observe("the site menu opens", (s) => s.panelOpen)
      await tap("language", true)
      const beforeChoice = await observe(
        "Japanese can be selected while the detail is held",
        (s) => s.panelOpen && !!s.points.japanese && s.y === 140 && s.key === original.key,
      )
      expect(documentResult).toEqual([])
      expect(beforeChoice.scale).toBe("matrix(0.98, 0, 0, 0.98, 0, 0)")
      expect(beforeChoice.pending).toMatchObject({ index: 0, sameEntry: true })
      const initialTree = beforeChoice.pending?.tree
      expect(initialTree).toBeTruthy()

      await tap(changeLanguage ? "japanese" : "menu", true)
      const market = `/market?lang=${locale}`
      const gacha = `/?lang=${locale}`
      const marketHeading = changeLanguage ? "マーケット" : "Market"
      const atMarket = (s: Sample) =>
        s.url === market && s.lang === locale && s.heading === marketHeading
      const atGacha = (s: Sample) =>
        s.url === gacha && s.lang === locale && s.heading === "Luster Coin Pack"
      const afterChoice = await observe(
        "the Market is visible after closing the menu",
        (s) => atMarket(s) && !s.panelOpen,
      )
      expect(documentResult).toEqual([])
      expect(afterChoice.key).toBe(original.key)
      if (changeLanguage) {
        expect(
          afterChoice.publicState,
          "language replacement preserves the deferred history",
        ).toMatchObject({
          index: 0,
          tree: initialTree,
        })
      } else {
        expect(afterChoice.pending).toMatchObject({ index: 0, tree: initialTree, sameEntry: true })
      }

      await tap("gacha", true)
      await observe("Gacha is visible while the first detail is held", atGacha)
      expect(documentResult).toEqual([])
      const expectRestored = async (label: string) => {
        const sample = await observe(
          label,
          (s) => atMarket(s) && s.ready && s.y === 140 && s.scale === "none",
        )
        expect(sample.key).toBe(original.key)
        expect(sample.publicState).toMatchObject({ index: 0, savedY: 140 })
        if (changeLanguage) expect(sample.publicState.tree).toBe(initialTree)
        expect(await sameDocument()).toBe(true)
      }
      await page.goBack({ waitUntil: "commit" }).catch((error: unknown) => {
        // Back can report the aborted coin document while it traverses the same-document entries.
        if (!(error instanceof Error && error.message.includes("net::ERR_ABORTED"))) throw error
      })
      await expectRestored("first Back restores the Market")
      await expect.poll(() => documentResult).toEqual(["net::ERR_ABORTED"])
      await page.goForward({ waitUntil: "commit" })
      const forward = await observe("Forward restores Gacha", atGacha)
      expect(forward.publicState.index).toBe(1)
      await page.goBack({ waitUntil: "commit" })
      await expectRestored("second Back restores the Market")
      await tap("menu", true)
      await observe("the restored Market can open the site menu", (s) => atMarket(s) && s.panelOpen)
    } finally {
      startup.resolve()
      release.resolve()
      await info.attach("card language history", {
        body: JSON.stringify({ clicked, documentResult, checkpoints, latest }),
        contentType: "application/json",
      })
    }
  })
}
