import { expect, test } from "@playwright/test"

import { serve } from "./draw-chain"

test.use({ channel: "chrome" })
test.skip(({ browserName }) => browserName !== "chromium")

test("the first drag plays without needing another gesture to resume audio", async ({ page }) => {
  const { chain, signed } = await serve(page)
  // The row of recent pulls never stops moving, and the sound is prepared all the same.
  const pull = { kind: "settle", ok: true, serials: [62], signature: "pull-62", blockTime: 1 }
  await page.route("**/api/v3/events?*", (route) =>
    route.fulfill({ json: { items: [pull], pages: 1 } }),
  )
  const recordings: string[] = []
  page.on("request", (request) => {
    if (/recorded[^/]*\.m4a/.test(request.url())) recordings.push(request.url())
  })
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
    let contexts = 0
    let createdInClick = false
    let clickResumes = 0
    let sounds = 0
    let otherResumes = 0
    const Audio = window.AudioContext
    window.AudioContext = class extends Audio {
      constructor() {
        super()
        audioState = () => this.state
        contexts++
        createdInClick ||= duringPurchaseClick()
      }

      override resume() {
        if (duringPurchaseClick()) {
          clickResumes++
          return super.resume()
        }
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
        createdInClick,
        clickResumes,
        state: audioState?.(),
        sounds,
        otherResumes,
      }),
    })
  })
  const audio = () =>
    page.evaluate(() =>
      (
        window as typeof window & {
          testPurchaseAudio: () => {
            contexts: number
            createdInClick: boolean
            clickResumes: number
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
  await expect(page.locator(".ticker")).toHaveAttribute("data-mode", "run")
  const prepared = {
    contexts: 1,
    createdInClick: false,
    state: "suspended",
    sounds: 0,
    otherResumes: 0,
  }
  await expect.poll(audio).toEqual({ ...prepared, clickResumes: 0 })
  expect(recordings).toHaveLength(0)
  const draw = page.locator("#m-action button")
  await draw.click()
  await expect(draw).toHaveText("Drawing your coin…")
  expect(signed).toHaveLength(1)
  expect(await audio()).toEqual({ ...prepared, state: "running", clickResumes: 1 })
  expect(recordings).toHaveLength(0)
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

test("a purchase before audio can prepare signs once and opens on another gesture", async ({
  page,
}) => {
  const { chain, signed } = await serve(page)
  await page.addInitScript(() => {
    window.requestIdleCallback = () => 0
    const Native = window.AudioContext
    window.AudioContext = class extends Native {
      constructor() {
        super()
        const html = document.documentElement
        html.dataset.testContexts = String(Number(html.dataset.testContexts ?? "0") + 1)
      }
    }
  })
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
  await page.locator("#m-action button").click()
  await expect(page.locator("#m-action button")).toHaveText("Drawing your coin…")
  expect(signed).toHaveLength(1)
  expect(await page.locator("html").getAttribute("data-test-contexts")).toBeNull()
  await chain.settle()
  await page.getByRole("button", { name: "Open", exact: true }).click()
  await expect(page.locator(".result-card")).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("data-test-contexts", "1")
  expect(signed).toHaveLength(1)
})

test("a press before the preparation gets its sound while the coin is drawn", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await page.addInitScript(() => {
    const idle = window.requestIdleCallback.bind(window)
    let open = false
    const waiting: (() => void)[] = []
    window.requestIdleCallback = (task) => {
      if (open) return idle(task)
      waiting.push(() => idle(task))
      return 0
    }
    const Native = window.AudioContext
    window.AudioContext = class extends Native {
      constructor() {
        super()
        const { dataset } = document.documentElement
        dataset.testCreated = document.querySelector("dialog.pack-opening") ? "pack" : "wait"
        const show = () => (dataset.testState = this.state)
        this.addEventListener("statechange", show)
        show()
      }
    }
    Object.assign(window, {
      testIdle: () => {
        open = true
        for (const task of waiting) task()
      },
    })
  })
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
  await page.locator("#m-action button").click()
  await expect(page.locator("#m-action button")).toHaveText("Drawing your coin…")
  await expect(page.locator("html")).not.toHaveAttribute("data-test-created")
  await page.evaluate(() => (window as typeof window & { testIdle: () => void }).testIdle())
  await expect(page.locator("html")).toHaveAttribute("data-test-created", "wait")
  await expect(page.locator("html")).toHaveAttribute("data-test-state", "running")
  await chain.settle()
  await page.getByRole("button", { name: "Open", exact: true }).click()
  await expect(page.locator(".result-card")).toBeVisible()
  expect(signed).toHaveLength(1)
})

for (const from of ["/market", "/coins/10", "/profile"])
  test(`a draw link on ${from} finds the sound prepared`, async ({ page }) => {
    await serve(page)
    await page.addInitScript(() => {
      const Native = window.AudioContext
      const made = { contexts: 0, inClick: 0, resumedInClick: 0 }
      const inClick = () => (Reflect.get(window, "event") as Event | undefined)?.type === "click"
      window.AudioContext = class extends Native {
        constructor() {
          super()
          made.contexts++
          if (inClick()) made.inClick++
        }
        override resume() {
          if (inClick() || document.documentElement.dataset.testDispatch) made.resumedInClick++
          return super.resume()
        }
      }
      // The link's click reaches the sound through a synchronous event of its own.
      document.addEventListener(
        "luster-draw-intent",
        () => {
          document.documentElement.dataset.testDispatch = "1"
          queueMicrotask(() => delete document.documentElement.dataset.testDispatch)
        },
        { capture: true },
      )
      Object.assign(window, { testAudio: () => made })
    })
    const audio = () =>
      page.evaluate(() =>
        (window as typeof window & { testAudio: () => Record<string, number> }).testAudio(),
      )
    await page.goto(from + "?lang=en&signer=injected")
    await page.waitForTimeout(1_000)
    expect((await audio()).contexts).toBe(0)
    await page.locator(".account button").click()
    await expect(page.locator(".account-trigger")).toBeVisible()
    await expect.poll(async () => (await audio()).contexts).toBe(1)
    await page.locator("#content a[data-free-draw]").first().click()
    await expect(page.locator("#m-action button")).toHaveText("Drawing your coin…")
    expect(await audio()).toEqual({ contexts: 1, inClick: 0, resumedInClick: 1 })
  })
