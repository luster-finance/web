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

for (const [name, path, grid, stop] of [
  ["Market", "/market", ".market-catalog", false],
  ["Gacha", "/", ".pool", false],
  ["Market", "/market", ".market-catalog", true],
] as const) {
  const behavior = stop
    ? "releases the first coin press when the browser stops before startup"
    : "keeps the first coin press through startup until its detail arrives"
  test(`${name} ${behavior}`, async ({ page, context, isMobile }, info) => {
    const manifest = JSON.parse(readFileSync("dist/client/.vite/manifest.json", "utf8")) as Record<
      string,
      { file: string }
    >
    const entry = "/" + manifest["virtual:vinext-app-browser-entry"].file
    const source = path + "?lang=en"
    const target = "/coins/51?lang=en"
    const selector = `${grid} a.prize[data-serial="51"]`
    const startup = Promise.withResolvers<void>()
    const startupRequested = Promise.withResolvers<void>()
    const detail = Promise.withResolvers<void>()
    const detailRequested = Promise.withResolvers<void>()
    const frames: Frame[] = []
    const clicks: { trusted: boolean; ready: boolean }[] = []
    const failures: string[] = []
    let replaced = false
    page.on("console", (message) => {
      const text = message.text()
      if (text.startsWith(framePrefix)) frames.push(JSON.parse(text.slice(framePrefix.length)))
      if (text.startsWith(clickPrefix)) clicks.push(JSON.parse(text.slice(clickPrefix.length)))
      if (text === "card startup replaced") replaced = true
    })
    page.on("requestfailed", (request) => {
      if (request.isNavigationRequest()) failures.push(request.url())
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
      ({ selector, grid, framePrefix, clickPrefix }) => {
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
            const frame = (time: number) => {
              if (!card.isConnected || document.visibilityState !== "visible") return
              const rect = card.getBoundingClientRect()
              const sample: Frame = {
                time,
                scale: scale(card),
                otherScale: scale(other),
                visible: rect.bottom > 0 && rect.top < innerHeight && card.checkVisibility(),
                ready: ready(),
              }
              console.debug(framePrefix + JSON.stringify(sample))
              requestAnimationFrame(frame)
            }
            requestAnimationFrame(frame)
          },
          { capture: true },
        )
      },
      { selector, grid, framePrefix, clickPrefix },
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
      if (stop) {
        const browser = await context.newCDPSession(page)
        await browser.send("Page.stopLoading")
        await expect.poll(() => failures).toContain(new URL(target, page.url()).href)
        await expect(page).toHaveURL(source)
        await expect(link).toBeVisible()
        await expect(link).toHaveCSS("transform", "none")
        expect(await sameDocument()).toBe(true)
        expect(replaced).toBe(false)
        return
      }
      startup.resolve()
      await expect.poll(() => replaced && frames.some((frame) => frame.ready)).toBe(true)
      // An accidental release eases the card back for 200 ms. Keep drawing the old list
      // beyond that transition while the real document response is still held.
      const readyAt = frames.find((frame) => frame.ready)!.time
      await expect.poll(() => (frames.at(-1)?.time ?? 0) - readyAt).toBeGreaterThan(250)
      expect(failures).toEqual([])
      expect(page.url()).toBe(new URL(source, page.url()).href)
      detail.resolve()
      await input
      await expect(page).toHaveURL(target)
      await expect(page.locator('#coin-page[data-serial="51"] h1')).toHaveText(
        "Arethe Dolphin Nymph",
      )
      const pending = frames.slice(pressedAt)
      expect(
        pending.filter(({ visible, scale }) => !visible || Math.abs(scale - 0.98) > 0.0005),
        "the selected card stays at 0.98 while the detail document is pending",
      ).toEqual([])
      expect(
        pending.filter(({ otherScale }) => Math.abs(otherScale - 1) > 0.0005),
        "only the selected card shrinks",
      ).toEqual([])
      await page.goBack()
      await expect(page).toHaveURL(source)
      await expect(link).toBeVisible()
      await expect(link).toHaveCSS("transform", "none")
    } finally {
      startup.resolve()
      detail.resolve()
      await input?.catch(() => {})
      await info.attach("old document card samples", {
        body: JSON.stringify({ clicks, replaced, failures, frames }),
        contentType: "application/json",
      })
    }
  })
}
