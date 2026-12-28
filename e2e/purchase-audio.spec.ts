import { expect } from "@playwright/test"

import { serve } from "./draw-chain"
import { test } from "./test"

// Playwright's Chromium cannot decode the recording.
test.use({
  channel: [
    async ({ browserName }, use) => use(browserName === "chromium" ? "chrome" : undefined),
    { scope: "worker" },
  ],
})

for (const browser of [
  "switches the output",
  "cannot, but prepared it",
  "cannot, and is pressed first",
] as const)
  test(`the first drag plays without another gesture when the browser ${browser}`, async ({
    page,
    browserName,
  }) => {
    test.skip(browser === "switches the output" && browserName !== "chromium")
    const { chain, signed } = await serve(page)
    // The row of recent pulls never stops moving, and the sound is prepared all the same.
    const pull = { kind: "settle", ok: true, serials: [62], signature: "pull-62", blockTime: 1 }
    await page.route("**/api/v3/events?*", (route) =>
      route.fulfill({ json: { items: [pull], pages: 1 } }),
    )
    await page.addInitScript((mode) => {
      if (mode !== "switches the output")
        Reflect.deleteProperty(AudioContext.prototype, "setSinkId")
      if (mode === "cannot, and is pressed first")
        Object.assign(window, { requestIdleCallback: () => 0, cancelIdleCallback: () => {} })
      const duringPurchaseClick = () => {
        const event = Reflect.get(window, "event") as Event | undefined
        return (
          event?.type === "click" &&
          event.target instanceof Element &&
          !!event.target.closest("#m-action button")
        )
      }
      let audioState: (() => AudioContextState) | undefined
      let output: (() => unknown) | undefined
      const contexts: { click: boolean; device: boolean }[] = []
      let sounds = 0
      let otherResumes = 0
      const Audio = window.AudioContext
      window.AudioContext = class extends Audio {
        constructor(options?: AudioContextOptions) {
          super(options)
          audioState = () => this.state
          let moved = Reflect.get(this, "sinkId") ? undefined : ""
          output = () => moved
          contexts.push({ click: duringPurchaseClick(), device: moved === "" })
          // The CI runners have no audio device to move to.
          if (mode === "switches the output")
            Object.assign(this, {
              setSinkId: async (id: string) => {
                await new Promise((resolve) => setTimeout(resolve, 300))
                moved = id
              },
            })
        }

        override resume() {
          if (duringPurchaseClick()) return super.resume()
          otherResumes++
          return Promise.reject(new Error("Only the purchase click can resume audio in this test"))
        }

        override createBufferSource() {
          const source = super.createBufferSource()
          const start = source.start.bind(source)
          source.start = (...args) => {
            start(...args)
            if (source.buffer) sounds++
          }
          return source
        }
      }
      Object.assign(window, {
        testPurchaseAudio: () => ({
          contexts,
          state: audioState?.(),
          output: output?.(),
          sounds,
          otherResumes,
        }),
      })
    }, browser)
    const audio = () =>
      page.evaluate(() =>
        (
          window as typeof window & {
            testPurchaseAudio: () => {
              contexts: { click: boolean; device: boolean }[]
              state?: string
              output: unknown
              sounds: number
              otherResumes: number
            }
          }
        ).testPurchaseAudio(),
      )
    await page.goto("/?lang=en&signer=injected")
    await page.locator(".account button").click()
    await expect(page.locator(".account-trigger")).toBeVisible()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await expect(page.locator(".ticker")).toHaveAttribute("data-mode", "run")
    const prepared = browser === "cannot, but prepared it"
    if (prepared) await expect.poll(async () => (await audio()).contexts).toHaveLength(1)
    else {
      await page.waitForTimeout(1_000)
      expect((await audio()).contexts).toHaveLength(0)
    }
    const draw = page.locator("#m-action button")
    await draw.click()
    await expect(page.locator("#m-action")).toHaveAttribute("data-purchase-step", "drawing")
    expect(signed).toHaveLength(1)
    await expect.poll(audio).toEqual({
      contexts: [{ click: !prepared, device: browser !== "switches the output" }],
      state: "running",
      output: "",
      sounds: 0,
      otherResumes: 0,
    })
    await chain.settle()
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    await expect(pack).toHaveAttribute("data-phase", "idle")
    const scene = (await pack.locator(".scene").boundingBox())!
    const x = scene.x + 8
    const y = scene.y + scene.height * 0.1
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + scene.width * 0.45, y, { steps: 12 })
    await expect.poll(async () => (await audio()).sounds).toBeGreaterThan(0)
    await page.mouse.move(x + scene.width * 0.92, y, { steps: 12 })
    await page.mouse.up()
    await expect(page.locator(".result-card")).toBeVisible()
    expect((await audio()).otherResumes).toBe(0)
    // End the page's background reads while its routes are still active.
    await page.goto("about:blank")
  })

test("other pages never prepare the sound", async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    Reflect.deleteProperty(AudioContext.prototype, "setSinkId")
    const Audio = window.AudioContext
    window.AudioContext = class extends Audio {
      constructor() {
        super()
        document.documentElement.dataset.testAudio = location.pathname
      }
    }
  })
  for (const path of ["/market", "/coins/10", "/profile"]) {
    await page.goto(path + "?lang=en&signer=injected")
    await page.locator(".account button").click()
    await page.waitForTimeout(1_500)
    await expect(page.locator("html")).not.toHaveAttribute("data-test-audio")
  }
})
