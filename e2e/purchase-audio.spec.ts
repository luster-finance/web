import { expect, test } from "@playwright/test"

import { serve } from "./draw-chain"

test.use({ channel: "chrome" })
test.skip(({ browserName }) => browserName !== "chromium")

test("the first drag plays without needing another gesture to resume audio", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await page.addInitScript(() => {
    const duringPurchaseClick = () => {
      const event = Reflect.get(window, "event") as Event | undefined
      return (
        event?.type === "click" &&
        event.target instanceof Element &&
        !!event.target.closest("#m-action button")
      )
    }
    let audioState: (() => AudioContextState) | undefined
    let click = false
    let sounds = 0
    let otherResumes = 0
    const Audio = window.AudioContext
    window.AudioContext = class extends Audio {
      constructor() {
        super()
        audioState = () => this.state
        click = duringPurchaseClick()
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
      testPurchaseAudio: () => ({ click, state: audioState?.(), sounds, otherResumes }),
    })
  })
  const audio = () =>
    page.evaluate(() =>
      (
        window as typeof window & {
          testPurchaseAudio: () => {
            click: boolean
            state?: string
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
  const draw = page.locator("#m-action button")
  await draw.click()
  await expect(draw).toHaveText("Drawing your coin…")
  expect(signed).toHaveLength(1)
  expect(await audio()).toEqual({ click: true, state: "running", sounds: 0, otherResumes: 0 })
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
})
