import { readFileSync } from "node:fs"

import { expect } from "@playwright/test"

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
    const press = async ({ x, y }: { x: number; y: number }) => {
      // The native request can outlive these inputs. Let Chromium deliver the release independently.
      if (isMobile) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
        void cdp
          .send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
          .catch(() => {})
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
      await press(original.first)
      await test.step("hold the first document request", () => held.promise)
      startup.resolve()
      await test.step("finish startup in the original document", () => ready.promise)
      const canceled = page.waitForEvent("requestfailed", {
        predicate: (request) => request.isNavigationRequest() && request.url().endsWith(first),
      })
      void canceled.catch(() => {})
      await press(original.second)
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
