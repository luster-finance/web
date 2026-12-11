import { expect, test, type Page, type Route } from "@playwright/test"

import { recordedDraw } from "../src/gacha/recorded-draw"

const media = /\/gacha\/lus-98\/opening-(?:4x5|9x16)\.mp4$/
type Winner = { name: string; serial: number; receipt: string }
const first: Winner = { name: "Korvia Owl", serial: 10, receipt: recordedDraw.receipt }
const second = {
  name: "Wrenford Dragon Rider",
  serial: 62,
  receipt: "5ByKsfsdfVR3ecWU3XDy3GrJ8r3UkwZqeJKgcZn9Kezq",
}
const designReview = process.env.DESIGN_REVIEW_URL

async function visit(page: Page, state = "opening") {
  if (!designReview) throw new Error("Set DESIGN_REVIEW_URL to the isolated Worker")
  await page.goto(new URL(`/?review=${state}&lang=en`, designReview).href, {
    waitUntil: "domcontentloaded",
  })
}

async function expectResult(page: Page, winner = first, timeout = 10_000) {
  const result = page.getByRole("region", { name: "Draw result" })
  await expect(result.getByRole("heading", { name: winner.name, exact: true })).toBeVisible({
    timeout,
  })
  await expect(page.locator("dialog[open]")).toHaveCount(1)
  await result.getByText("Proof", { exact: true }).click()
  await expect(result).toContainText(`Selection replayed from ORAO: #${winner.serial}`)
  const receipt = result.getByText("Receipt", { exact: true }).locator("+ dd a")
  await expect(receipt).toBeVisible()
  await expect(receipt).toHaveAttribute("href", new RegExp(`/${winner.receipt}(?:\\?|$)`))
  return result
}

async function expectMediaFailure(page: Page, fail: (route: Route) => Promise<void>) {
  const failed = Promise.withResolvers<void>()
  await page.route(media, async (route) => {
    await fail(route)
    failed.resolve()
  })
  // The navigation can finish before the design-review draw has hydrated and requested video.
  await Promise.all([visit(page), failed.promise])
  await expectResult(page, first, 2500)
}

test.describe("confirmed pack opening", () => {
  test.skip(!designReview, "Run against a build made with --mode design-review")

  test.beforeEach(async ({ page, isMobile }) => {
    await page.setViewportSize(
      isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    )
  })

  for (const [state, winner] of [
    ["opening", first],
    ["opening-alt", second],
  ] as const) {
    test(`plays inline from the poster and opens the confirmed ${winner.name} receipt`, async ({
      page,
      isMobile,
    }) => {
      await page.addInitScript(() => {
        HTMLVideoElement.prototype.pause = function () {
          this.dataset.stoppedAt = String(this.currentTime)
          return HTMLMediaElement.prototype.pause.call(this)
        }
        const observer = new MutationObserver(() => {
          const movie = document.querySelector<HTMLVideoElement>(".opening-video")
          if (movie && document.querySelector("dialog[open] .result-card")) {
            movie.dataset.resultAt = String(movie.currentTime)
            const flight = document.querySelector(".opening-coin")
            if (flight) {
              const dialog = flight.closest("dialog")!
              const backdrop: number[] = []
              const center = (image: Element) => {
                const { x, y, width, height } = image.getBoundingClientRect()
                return [x + width / 2, y + height / 2]
              }
              const box = movie.getBoundingClientRect()
              movie.dataset.light = JSON.stringify([
                box.x + box.width * (543.2 / 1080),
                box.y + box.height * (413 / 1350),
              ])
              movie.dataset.launch = JSON.stringify(center(flight))
              const sample = () => {
                if (!flight.isConnected) return
                movie.dataset.lastCoin = JSON.stringify(center(flight))
                const color = getComputedStyle(dialog, "::backdrop").backgroundColor
                const alpha = Number(color.match(/,\s*([\d.]+)\)$/)?.[1] ?? 1)
                if (alpha !== backdrop.at(-1)) {
                  backdrop.push(alpha)
                  movie.dataset.backdrop = JSON.stringify(backdrop)
                }
                requestAnimationFrame(sample)
              }
              requestAnimationFrame(sample)
            }
            observer.disconnect()
          }
        })
        observer.observe(document, { childList: true, subtree: true })
      })
      await visit(page, state)
      const movie = page.locator("#m-stage .opening-video")
      await expect(movie).toBeVisible({ timeout: 5000 })
      const video = await movie.elementHandle()
      await expect(movie).toHaveAttribute("src", isMobile ? /opening-9x16/ : /opening-4x5/)
      await expect(movie).toHaveAttribute("poster", /\/gacha\/.+\.webp$/)
      await expect(movie).toHaveJSProperty("muted", true)
      await expect(movie).toHaveJSProperty("playsInline", true)
      await expect(movie).toHaveJSProperty("controls", false)
      await expect
        .poll(() => movie.evaluate((node: HTMLVideoElement) => node.currentTime))
        .toBeGreaterThan(0)
      await expect(movie).toHaveCount(0, { timeout: 10000 })
      await expect.poll(() => video?.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true)
      const timing = await video!.evaluate((node) => ({
        result: Number(node.dataset.resultAt),
        stopped: Number(node.dataset.stoppedAt),
        light: node.dataset.light,
        launch: node.dataset.launch,
        lastCoin: node.dataset.lastCoin,
        backdrop: node.dataset.backdrop,
      }))
      expect(timing.result).toBeGreaterThanOrEqual(3.9)
      expect(timing.result).toBeLessThan(4.25)
      expect(timing.stopped).toBeGreaterThanOrEqual(4.6)
      expect(timing.stopped).toBeLessThan(4.72)
      if (!isMobile) {
        const box = (await page.locator(".result-img img").boundingBox())!
        const target = [box.x + box.width / 2, box.y + box.height / 2]
        const [light, launch, last] = [timing.light, timing.launch, timing.lastCoin].map(
          (point) => JSON.parse(point!) as [number, number],
        )
        expect(Math.hypot(launch[0] - light[0], launch[1] - light[1])).toBeLessThan(10)
        expect(Math.hypot(last[0] - target[0], last[1] - target[1])).toBeLessThan(10)
        const shade = JSON.parse(timing.backdrop!) as number[]
        expect(shade[0]).toBeLessThan(0.1)
        expect(shade.some((alpha) => alpha > 0.1 && alpha < 0.35)).toBe(true)
        expect(shade.at(-1)).toBeGreaterThan(0.36)
        expect(shade).toEqual([...shade].sort((a, b) => a - b))
        expect(
          await page
            .locator("dialog[open]")
            .evaluate((dialog) => getComputedStyle(dialog, "::backdrop").backgroundColor),
        ).toBe("rgba(22, 20, 15, 0.45)")
      }
      await expectResult(page, winner)
    })
  }

  for (const skip of [false, true]) {
    test(`Enter returns focus to the current draw button after ${skip ? "skipping" : "playback"}`, async ({
      page,
    }) => {
      await visit(page, "funded")
      const draw = page.locator("#m-action").getByRole("button", { name: "Draw now" })
      await expect(draw).toBeEnabled()
      await draw.focus()
      await page.keyboard.press("Enter")
      const approve = page.getByRole("button", { name: "Approve", exact: true })
      await expect(approve).toBeVisible()
      await page.keyboard.press("Tab")
      await expect(approve).toBeFocused()
      await page.keyboard.press("Enter")
      const show = page.getByRole("button", { name: "Show result", exact: true })
      await expect(show).toBeFocused({ timeout: 4000 })
      if (skip) await page.keyboard.press("Enter")
      const close = page.getByRole("button", { name: "Close", exact: true })
      await expect(close).toBeFocused({ timeout: 8000 })
      await expect(page.locator(".opening-video")).toHaveCount(0)
      await page.keyboard.press("Enter")
      await expect(page.getByRole("dialog", { name: "Your coin" })).toHaveCount(0)
      await expect(draw).toBeFocused({ timeout: 2000 })
    })
  }

  test("a session wallet switch closes the result without focusing Draw now", async ({ page }) => {
    await page.addInitScript(() => {
      document.addEventListener("focusin", (event) => {
        if (event.target instanceof HTMLElement && event.target.matches("#m-action button"))
          document.body.dataset.drawReceivedFocus = "true"
      })
    })
    await visit(page, "result")
    await expect(page.getByRole("dialog", { name: "Your coin" })).toBeVisible()
    await page.evaluate(() => document.dispatchEvent(new Event("design-review:switch-wallet")))
    await expect(page.getByRole("dialog", { name: "Your coin" })).toHaveCount(0)
    await expect(page.getByRole("link", { name: "Your profile" })).toContainText("cGf")
    await expect(page.locator("#m-action button")).toBeEnabled()
    await expect(page.locator("body")).not.toHaveAttribute("data-draw-received-focus", "true")
  })

  test("a stalled first load can be skipped with the keyboard or touch", async ({
    page,
    isMobile,
  }) => {
    let releaseLoad: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      releaseLoad = resolve
    })
    await page.route(media, async (route) => {
      await held
      await route.abort().catch(() => {})
    })
    try {
      await visit(page)
      const skip = page.getByRole("button", { name: "Show result", exact: true })
      await expect(skip).toBeVisible()
      await expect(page.locator(".opening-video")).toHaveJSProperty("readyState", 0)
      if (isMobile) await skip.tap()
      else await skip.press("Enter")
      await expectResult(page, first, 2000)
      await page.getByRole("button", { name: "Close" }).click()
    } finally {
      releaseLoad()
    }
    await expect(page.locator("dialog[open]")).toHaveCount(0)
  })

  test("slow media starts on the poster and plays once its response arrives", async ({ page }) => {
    let releaseLoad: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      releaseLoad = resolve
    })
    await page.route(media, async (route) => {
      await held
      await route.continue().catch(() => {})
    })
    const movie = page.locator(".opening-video")
    try {
      await visit(page)
      await expect(movie).toBeVisible()
      await expect(movie).toHaveJSProperty("readyState", 0)
      await expect(movie).toHaveJSProperty("currentTime", 0)
      await expect(page.getByRole("region", { name: "Draw result" })).toHaveCount(0)
    } finally {
      releaseLoad()
    }
    await expect
      .poll(() => movie.evaluate((node: HTMLVideoElement) => node.currentTime))
      .toBeGreaterThan(0)
    await expectResult(page)
  })

  test("a stalled first load advances automatically", async ({ page }) => {
    let releaseLoad: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      releaseLoad = resolve
    })
    await page.route(media, async (route) => {
      await held
      await route.abort().catch(() => {})
    })
    try {
      await visit(page)
      await expect(page.getByRole("button", { name: "Show result", exact: true })).toBeVisible()
      await expectResult(page, first, 6500)
    } finally {
      releaseLoad()
    }
  })

  test("skip during playback opens the result only once", async ({ page, isMobile }) => {
    await visit(page)
    const movie = page.locator(".opening-video")
    const video = await movie.elementHandle()
    await expect
      .poll(() => movie.evaluate((node: HTMLVideoElement) => node.currentTime))
      .toBeGreaterThan(0.25)
    const skip = page.getByRole("button", { name: "Show result", exact: true })
    if (isMobile) await skip.tap()
    else await skip.press("Space")
    const result = await expectResult(page, first, 2000)
    await video?.evaluate((node) => {
      node.dispatchEvent(new Event("ended"))
      node.dispatchEvent(new Event("error"))
    })
    await expect(result.locator("details.proof")).toHaveAttribute("open", "")
    await page.getByRole("button", { name: "Close" }).click()
    await video?.evaluate((node) => node.dispatchEvent(new Event("ended")))
    await expect(page.locator("dialog[open]")).toHaveCount(0)
  })

  test("unavailable video reaches Proof", async ({ page }) => {
    await expectMediaFailure(page, (route) => route.abort())
  })

  test("resizing during playback settles on the confirmed result", async ({ page }) => {
    await visit(page)
    await expect(page.getByRole("button", { name: "Show result" })).toBeVisible()
    const viewport = page.viewportSize()!
    await page.setViewportSize({ width: viewport.width - 24, height: viewport.height - 32 })
    await expectResult(page, first, 2000)
  })

  test("an undecodable response reaches Proof", async ({ page }) => {
    await expectMediaFailure(page, (route) =>
      route.fulfill({ contentType: "video/mp4", body: "unplayable video bytes" }),
    )
  })

  test("browser denial of play() reaches Proof", async ({ page }) => {
    await page.addInitScript(() => {
      HTMLVideoElement.prototype.play = function () {
        if (this.classList.contains("opening-video")) {
          performance.mark("opening-play-denied")
          return Promise.reject(new DOMException("Playback denied", "NotAllowedError"))
        }
        return HTMLMediaElement.prototype.play.call(this)
      }
    })
    await visit(page)
    await page.waitForFunction(() => performance.getEntriesByName("opening-play-denied").length > 0)
    await expectResult(page, first, 2500)
  })

  test("reduced motion opens the result without requesting opening media", async ({ page }) => {
    const requests: string[] = []
    page.on("request", (request) => {
      if (media.test(request.url())) requests.push(request.url())
    })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await visit(page)
    await expectResult(page, first, 4000)
    expect(requests).toEqual([])
  })

  test("a pending draw resumes once after reload and (after leaving) returns without replay", async ({
    page,
  }) => {
    const writeMethods: string[] = []
    page.on("request", (request) => {
      if (!request.url().includes("/api/design-rpc") || request.method() !== "POST") return
      const body: unknown = request.postDataJSON()
      if (
        body &&
        typeof body === "object" &&
        "method" in body &&
        /sign|send/i.test(String(body.method))
      )
        writeMethods.push(String(body.method))
    })
    await visit(page, "pending-reload")
    await page.locator("#m-action").getByRole("button", { name: "Draw now" }).click()
    await page.getByRole("button", { name: "Approve", exact: true }).click()
    await expect(page.locator("#m-action button")).toHaveText("Sealing your draw in the queue…")
    await page.reload()
    await expect(page.getByRole("button", { name: "Show result" })).toBeVisible()
    await page.getByRole("button", { name: "Show result" }).click()
    const result = await expectResult(page)
    await result.getByRole("link", { name: "Your coins" }).click()
    await expect(page).toHaveURL(/\/profile(?:\?|$)/)
    await page.goBack()
    await expect(page.locator("#m-stage img")).toBeVisible()
    await expect(page.locator("dialog[open]")).toHaveCount(0)
    await expect(page.locator("#m-action button")).not.toBeFocused()
    expect(writeMethods).toEqual([])
  })

  test("leaving during playback does not show a result on the next page or replay on return", async ({
    page,
  }) => {
    if (!designReview) throw new Error("Set DESIGN_REVIEW_URL to the isolated Worker")
    await visit(page, "funded")
    await page.locator("#m-action").getByRole("button", { name: "Draw now" }).click()
    await page.getByRole("button", { name: "Approve", exact: true }).click()
    const pack = await page.locator("#m-stage").boundingBox()
    await expect(page.getByRole("button", { name: "Show result", exact: true })).toBeVisible()
    expect(await page.locator("#m-stage").boundingBox()).toEqual(pack)
    await expect(page.locator("#m-action button")).toBeDisabled()
    await page.goto(new URL("/profile?lang=en", designReview).href)
    await expect(page.locator("dialog[open]")).toHaveCount(0)
    await page.goBack()
    await expect(page.locator("#m-stage img")).toBeVisible()
    await expect(page.locator("dialog[open]")).toHaveCount(0)
  })
})
