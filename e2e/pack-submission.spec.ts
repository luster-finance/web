import { expect, type Locator, type Page } from "@playwright/test"

import { test } from "./test"

const review = process.env.DESIGN_REVIEW_URL
test.skip(!review, "Requires the isolated design-review Worker")
const action = (page: Page) => page.locator("#m-action")
const draw = (page: Page) => action(page).locator("button")
const pack = (page: Page) => page.getByRole("dialog", { name: "Open your pack" })
const packButton = (page: Page) => pack(page).getByRole("button", { name: "Open the pack" })
const close = (page: Page) => pack(page).getByRole("button", { name: "Close", exact: true })
const skip = (page: Page) => pack(page).getByRole("button", { name: "Skip", exact: true })
const toast = (page: Page) => page.locator(".operation-toast")
const result = (page: Page) => page.getByRole("region", { name: "Draw result" })
const waitMessage = "You can close this and come back later."

// Tests that jump the page's clock let it run in between, and a slow runner needs seconds for a few steps. So the coin
// or the refund comes long after the last step that must be before it, and only the jump that waits for it gets there.
const later = 60
const passes = later * 1_000

type Input = "pointer" | "keyboard" | "assistive"
const press = (button: Locator, input: Input) => {
  if (input === "pointer") return button.click()
  if (input === "keyboard") return button.press("Enter")
  // A screen reader or a switch activates the button without a pointer or a key.
  return button.evaluate((node: HTMLElement) => node.click())
}

async function sign(page: Page, params: Record<string, string>, input: Input = "pointer") {
  const query = new URLSearchParams({ review: "funded", lang: "en", ...params })
  await page.goto(new URL("/?" + query, review).href)
  await expect(action(page)).toHaveAttribute("data-signatures", "0")
  await press(draw(page), input)
  const approve = page.getByRole("button", { name: "Approve once", exact: true })
  await expect(approve).toBeVisible()
  await expect(draw(page)).toHaveText("Draw now")
  await expect(draw(page)).not.toHaveAttribute("aria-disabled")
  await expect(pack(page)).toHaveCount(0)
  await draw(page).dispatchEvent("click")
  await expect(action(page)).toHaveAttribute("data-signatures", "1")
  await press(approve, input)
}

async function begin(page: Page, params: Record<string, string>, input: Input = "pointer") {
  await sign(page, params, input)
  await expect(pack(page)).toBeVisible({ timeout: 3000 })
  await expect(pack(page)).toHaveAttribute("data-phase", "idle")
  await expect(draw(page)).toHaveText("Draw now")
  await expect(packButton(page)).toBeFocused()
}

async function tear(page: Page) {
  await packButton(page).press("Enter")
  await expect(pack(page)).toHaveAttribute("data-phase", "wait")
  await expect(pack(page).locator(".coin-pos img")).toHaveCount(0)
  await expect(pack(page)).not.toHaveAttribute("data-tier")
  await expect(result(page)).toHaveCount(0)
}

test("the pack flight leaves the tear hints visible", async ({ page }) => {
  await begin(page, { purchase: "ready", wait: "10", sendMs: "20" })
  const details = pack(page).locator(".hint, .guide, .rim")
  await expect(details).toHaveCount(3)
  const isPainted = () =>
    details.evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node)
        return style.display !== "none" && Number(style.opacity) > 0
      }),
    )
  await expect.poll(isPainted, { timeout: 2500 }).toEqual([true, true, true])
})

test("the first flight frame matches the raised pack", async ({ page }) => {
  await page.addInitScript(() => {
    const animate = Reflect.get(Element.prototype, "animate") as Element["animate"]
    Element.prototype.animate = function (frames, options) {
      const motion = animate.call(this, frames, options)
      if (this.matches(".pack-opening .drop")) {
        motion.pause()
        motion.currentTime = 0
      }
      return motion
    }
  })
  await sign(page, { purchase: "ready", wait: "10", sendMs: "20" })
  await expect
    .poll(() =>
      pack(page).evaluate((dialog) => dialog.querySelector(".drop")!.getAnimations().length),
    )
    .toBe(1)
  const { edges, angles, shadows } = await pack(page).evaluate((dialog) => {
    const image = document.querySelector("#m-stage img")!.getBoundingClientRect()
    const raised = {
      top: image.top + (175 / 1067) * image.height,
      left: image.left + (182 / 800) * image.width,
      width: (436 / 800) * image.width,
      height: (701 / 1067) * image.height,
    }
    const first = dialog.querySelector(".tilt")!.getBoundingClientRect()
    const shadow = dialog.querySelector(".shadow")!
    const shadowMotion = shadow.getAnimations()[0]
    // WebKit lets a running animation move on before its style is read.
    shadowMotion?.pause()
    const shadows = [0, 140, 280].map((time) => {
      if (shadowMotion) shadowMotion.currentTime = time
      return Number(getComputedStyle(shadow).opacity)
    })
    const sway = new DOMMatrix(getComputedStyle(dialog.querySelector(".sway")!).transform)
    return {
      edges: (["top", "left", "width", "height"] as const).map((key) =>
        Math.abs(first[key] - raised[key]),
      ),
      angles: [Math.abs(sway.m13), Math.abs(sway.m23)],
      shadows,
    }
  })
  expect(Math.max(...edges)).toBeLessThanOrEqual(1)
  expect(Math.max(...angles)).toBeLessThan(0.001)
  expect(shadows[0]).toBe(0)
  expect(shadows[1]).toBeGreaterThan(0)
  expect(shadows[1]).toBeLessThan(1)
  expect(shadows[2]).toBe(1)
})

test("the raised pack shows its whole top edge without moving the page", async ({ page }) => {
  const query = new URLSearchParams({ review: "funded", lang: "en", purchase: "ready", wait: "10" })
  await page.goto(new URL("/?" + query, review).href)
  await expect(action(page)).toHaveAttribute("data-signatures", "0")
  const stage = page.locator("#m-stage")
  const boxes = () =>
    Promise.all(
      [stage, action(page)].map((node) => node.evaluate((e) => (e as HTMLElement).offsetTop)),
    )
  const before = [await boxes(), (await stage.boundingBox())!.height]
  await draw(page).click()
  await expect(stage).toHaveAttribute("data-purchase-lift")
  const image = stage.locator("img")
  await expect(image).toHaveCSS("scale", "1.03")
  const cut = await image.evaluate((node) => {
    const box = node.getBoundingClientRect()
    // Where the teeth begin in pack.webp.
    const top = box.top + (175 / 1067) * box.height
    const limits: number[] = []
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const { overflowY, clipPath } = getComputedStyle(parent)
      const { top } = parent.getBoundingClientRect()
      if (
        parent !== document.documentElement &&
        parent !== document.body &&
        overflowY !== "visible"
      )
        limits.push(top)
      const inset = /^inset\((-?[\d.]+)px/.exec(clipPath)
      if (inset) limits.push(top + Number(inset[1]))
    }
    return Math.max(...limits) - top
  })
  expect(cut).toBeLessThanOrEqual(0)
  expect([await boxes(), (await stage.boundingBox())!.height]).toEqual(before)
})

for (const input of ["pointer", "keyboard", "assistive"] as const)
  test(`focus the page moves by itself shows a frame except after a pointer (${input})`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const frames: Record<string, string> = {}
      Object.assign(window, { frames_: frames })
      document.addEventListener("focusin", ({ target }) => {
        if (!(target instanceof HTMLElement)) return
        const name = target.closest("#m-action") ? "Draw now" : target.textContent!.trim()
        const label = target.getAttribute("aria-label") ?? name
        frames[label] = getComputedStyle(target).outlineStyle
      })
    })
    const frame = (label: string) =>
      page.evaluate(
        (label) => (window as unknown as { frames_: Record<string, string> }).frames_[label],
        label,
      )
    const expected = input === "pointer" ? "none" : "solid"
    await page.clock.install()
    await begin(page, { wait: String(later), sendMs: "20" }, input)
    await press(packButton(page), input)
    await expect(pack(page)).toHaveAttribute("data-phase", "wait")
    await skip(page).evaluate((button) => button.focus())
    await page.clock.fastForward(10_000)
    await expect(close(page)).toBeFocused()
    expect(await frame("Close")).toBe(expected)
    await press(close(page), input)
    await expect(pack(page)).toHaveCount(0)
    await expect(draw(page)).toBeFocused()
    expect(await frame("Draw now")).toBe(expected)
    await page.clock.fastForward(passes)
    await press(toast(page).getByRole("button", { name: "See it" }), input)
    await expect(result(page)).toBeVisible()
    expect(await frame("Skip")).toBe(expected)
  })

const packFocusOpacity = (page: Page) =>
  packButton(page).evaluate((button) => Number(getComputedStyle(button, "::after").opacity))

test("the draw opens from the keyboard when the send is acknowledged and stays tearable when the coin is ready", async ({
  page,
}) => {
  await begin(page, { wait: "0.1", sendMs: "20" }, "keyboard")
  await expect(packButton(page)).toBeFocused()
  await expect.poll(() => packFocusOpacity(page)).toBe(1)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(result(page)).toHaveCount(0)
  await page.keyboard.press("Enter")
  await expect(result(page)).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-signatures", "1")
})

test("falls back to the 600 ms gate and tears while the RPC answer is still pending", async ({
  page,
}) => {
  await begin(page, { wait: "2", sendMs: "3000" })
  await expect(action(page)).toHaveAttribute("data-purchase-step", "confirming")
  await tear(page)
  await expect(pack(page).getByRole("status")).toBeEmpty()
  await expect(result(page)).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-signatures", "1")
})

async function blockOpening(page: Page) {
  let blocked = 0
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch()
    const code = await response.text()
    if (code.includes("Open your pack") && code.includes("openingId")) {
      blocked++
      return route.abort()
    }
    await route.fulfill({ response })
  })
  return () => blocked
}

test("a failed opening module goes directly to the saved result card", async ({ page }) => {
  const blocked = await blockOpening(page)
  await page.goto(new URL("/?lang=en&review=opening", review).href)
  await expect(result(page)).toBeVisible()
  await expect(pack(page)).toHaveCount(0)
  await expect(result(page).getByText("Proof", { exact: true })).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-signatures", "0")
  expect(blocked()).toBeGreaterThan(0)
})

test("a result arriving after the opening module fails is shown once", async ({ page }) => {
  const blocked = await blockOpening(page)
  await sign(page, { wait: "3", sendMs: "20" })
  await expect.poll(blocked).toBeGreaterThan(0)
  await expect(action(page)).toHaveAttribute("data-purchase-step", /confirming|drawing/)
  await draw(page).click()
  await draw(page).click()
  await expect(result(page)).toBeVisible()
  await expect(result(page)).toHaveCount(1)
  await expect(action(page)).toHaveAttribute("data-review-seen", "")
  await expect(action(page)).toHaveAttribute("data-signatures", "1")
})

test("an RPC refusal is announced and returns focus when the opening module fails to load", async ({
  page,
}) => {
  const blocked = await blockOpening(page)
  await sign(page, { refused: "ready", sendMs: "3000" })
  await expect.poll(blocked).toBeGreaterThan(0)
  await expect(toast(page)).toContainText("You weren’t charged for the draw")
  await expect(draw(page)).toBeFocused()
  await expect(pack(page)).toHaveCount(0)
  await expect(action(page)).toHaveAttribute("data-signatures", "1")
})

test("an expiry during the close animation still announces the failure and returns focus", async ({
  page,
}) => {
  await page.clock.install()
  await begin(page, { ending: "expired", wait: String(later), sendMs: "20" })
  await tear(page)
  await page.clock.fastForward(10_000)
  await expect(close(page)).toBeVisible()
  await pack(page).evaluate((dialog) => {
    const animate = dialog.animate.bind(dialog)
    dialog.animate = (frames, options) => {
      const motion = animate(frames, options)
      motion.pause()
      return motion
    }
  })
  await close(page).click()
  await expect(pack(page)).toHaveAttribute("data-phase", "error")
  await page.clock.fastForward(passes)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(pack(page)).toBeVisible()
  await expect(toast(page)).toHaveCount(0)
  await pack(page).evaluate((dialog) => {
    for (const motion of dialog.getAnimations()) if (motion.playState === "paused") motion.finish()
  })
  await expect(pack(page)).toHaveCount(0)
  await expect(toast(page)).toContainText("The purchase didn’t go through.")
  await expect(draw(page)).toBeFocused()
})

test("checking after two refusals replies without lifting the pack or opening the wallet", async ({
  page,
}) => {
  await sign(page, { refused: "twice", sendMs: "20" })
  await expect(toast(page)).toContainText("You can draw again.")
  await draw(page).click()
  await page.getByRole("button", { name: "Approve once", exact: true }).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "unreadable")
  await expect(toast(page)).not.toContainText("You can draw again.")
  await toast(page).getByRole("button", { name: "Close", exact: true }).click()
  await expect(page.locator("#m-stage")).not.toHaveAttribute("data-purchase-lift")
  // The check takes about 300 ms and can be over before the click returns. So the page records what it shows.
  const seen = await page.evaluateHandle(() => {
    const seen = { steps: [] as string[], lifted: false }
    const action = document.querySelector<HTMLElement>("#m-action")!
    new MutationObserver(() => seen.steps.push(action.dataset.purchaseStep!)).observe(action, {
      attributeFilter: ["data-purchase-step"],
    })
    new MutationObserver(() => (seen.lifted = true)).observe(document.querySelector("#m-stage")!, {
      attributeFilter: ["data-purchase-lift"],
    })
    return seen
  })
  await draw(page).click()
  await expect(toast(page)).toContainText("You can draw again.")
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  const { steps, lifted } = await seen.jsonValue()
  expect(steps).toContain("checking")
  expect(lifted).toBe(false)
  await expect(action(page)).toHaveAttribute("data-signatures", "2")
})

for (const reducedMotion of ["no-preference", "reduce"] as const)
  test(`waits with ${reducedMotion}, can close and see the same coin later`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion })
    await page.clock.install()
    await begin(page, { wait: String(later), sendMs: "20" })
    await tear(page)
    await expect(pack(page).getByRole("status")).toBeEmpty()
    if (reducedMotion === "reduce")
      await expect(pack(page).locator(".orb")).toHaveCSS("opacity", "0")
    await page.clock.fastForward(10_000)
    await expect(pack(page).getByRole("status")).toHaveText(waitMessage)
    await expect(close(page)).toBeVisible()
    await expect(skip(page)).toHaveCount(0)
    if (reducedMotion === "reduce")
      await expect(pack(page).locator(".scene")).toHaveCSS("opacity", "0.85")
    await close(page).click()
    await expect(pack(page)).toHaveCount(0)
    await expect(draw(page)).toBeFocused()
    await draw(page).click()
    await expect(pack(page)).toHaveAttribute("data-phase", "wait")
    await expect(close(page)).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(pack(page)).toHaveCount(0)
    await page.clock.fastForward(passes)
    await expect(toast(page)).toContainText("Your coin is here")
    await expect(pack(page)).toHaveCount(0)
    await toast(page).getByRole("button", { name: "See it" }).click()
    await expect(result(page)).toBeVisible()
    await expect(action(page)).toHaveAttribute("data-signatures", "1")
  })

test("resizing the page as the closed light resumes keeps its start and lands it on the coin", async ({
  page,
}) => {
  await page.clock.install()
  await begin(page, { wait: String(later), sendMs: "20" })
  await tear(page)
  await page.clock.fastForward(10_000)
  await close(page).click()
  await expect(pack(page)).toHaveCount(0)
  await page.clock.fastForward(passes)
  await toast(page).getByRole("button", { name: "See it" }).click()
  // Where the light starts, where it lands, and where the coin is, from the top of the opening.
  const path = () =>
    pack(page).evaluate((dialog) => {
      const orb = dialog.querySelector<HTMLElement>(".orb")!
      const coin = dialog.querySelector<HTMLElement>(".coin-pos")!
      const rise = dialog.dataset.tier
        ? orb.getAnimations().find(({ effect }) => {
            const frames = effect instanceof KeyframeEffect ? effect.getKeyframes() : []
            return frames.some(({ transform }) => transform && transform !== "none")
          })
        : undefined
      if (!rise) return null
      rise.pause()
      const topAt = (time: number) => {
        rise.currentTime = time
        return new DOMMatrix(getComputedStyle(orb).transform).m42
      }
      const end = Number(rise.effect!.getComputedTiming().endTime)
      const landing = topAt(end) + orb.offsetHeight / 2
      return { start: topAt(0), landing, coin: coin.offsetTop, miss: landing - coin.offsetTop }
    })
  await expect.poll(path, { intervals: [50] }).not.toBeNull()
  const before = (await path())!
  expect(Math.abs(before.miss)).toBeLessThanOrEqual(1)
  const { width, height } = page.viewportSize()!
  await page.setViewportSize({ width, height: height - 160 })
  await expect.poll(async () => (await path())?.coin).toBeLessThan(before.coin - 20)
  // WebKit can lay the page out before it reports the new size to the page.
  await expect.poll(async () => Math.abs((await path())?.miss ?? Infinity)).toBeLessThanOrEqual(1)
  await expect
    .poll(async () => Math.abs(((await path())?.start ?? Infinity) - before.start))
    .toBeLessThanOrEqual(1)
})

for (const [ending, title, body] of [
  ["send", "You weren’t charged for the draw", "A network fee may have been charged."],
  ["expired", "You weren’t charged for the draw", "The purchase didn’t go through."],
  ["refunded", "Returning 0.00012 SOL", "The draw didn’t finish in time."],
] as const)
  for (const opened of [true, false])
    test(`${ending} returns safely with the pack ${opened ? "torn" : "intact"}`, async ({
      page,
    }) => {
      await page.clock.install()
      const params: Record<string, string> =
        ending === "send"
          ? { refused: "ready", sendMs: "9000" }
          : { ending, wait: "9", refund: String(later), sendMs: "30" }
      await begin(page, params)
      if (opened) await tear(page)
      await page.clock.fastForward(9_000)
      await expect(pack(page)).toHaveCount(0)
      await expect(draw(page)).toBeFocused()
      await expect(toast(page)).toContainText(title)
      await expect(toast(page)).toContainText(body)
      await expect(result(page)).toHaveCount(0)
      if (ending === "refunded") {
        await draw(page).click()
        await expect(action(page)).toHaveAttribute("data-signatures", "1")
        await page.clock.fastForward(passes)
        await expect(toast(page)).toContainText("0.00012 SOL returned")
      }
    })

// If this breaks, a buyer whose draw failed is stuck on the pack: nothing closes it but a reload.
for (const [held, height, phase, order] of [
  ["seal", 0.1, "drag", "after"],
  ["pack", 0.8, "idle", "after"],
  ["pack", 0.8, "idle", "before"],
] as const)
  test(`Escape while the ${held} is held ${order} a failure still ends in the notice`, async ({
    page,
  }) => {
    await page.clock.install()
    await begin(page, { refused: "ready", sendMs: String(passes) })
    const box = (await packButton(page).boundingBox())!
    await page.mouse.move(box.x + box.width / 4, box.y + box.height * height)
    await page.mouse.down()
    await expect(pack(page)).toHaveAttribute("data-phase", phase)
    if (order === "before") {
      await page.keyboard.press("Escape")
      await expect(pack(page)).toHaveAttribute("data-phase", "wait")
    }
    await page.clock.fastForward(passes)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    if (order === "after") {
      await expect(pack(page)).toHaveAttribute("data-phase", phase)
      await page.keyboard.press("Escape")
    }
    await expect(pack(page)).toHaveCount(0)
    await expect(toast(page)).toContainText("You weren’t charged for the draw")
    await page.mouse.up()
    await expect(toast(page)).toHaveCount(1)
    await expect(action(page)).toHaveAttribute("data-signatures", "1")
    await expect(draw(page)).toBeFocused()
  })

test("the opening controls fade throughout the intact pack’s return", async ({ page }) => {
  await begin(page, { refused: "ready", sendMs: "5000" })
  await pack(page).evaluate((dialog) => {
    const returning = dialog.querySelector<HTMLElement>(".drop")!
    const animate = returning.animate.bind(returning)
    returning.animate = (frames, options) => {
      const motion = animate(frames, options)
      motion.pause()
      return motion
    }
  })
  await expect(pack(page)).toHaveAttribute("data-phase", "error")
  const controls = await pack(page).evaluate((dialog) => {
    const returnMotion = dialog
      .querySelector<HTMLElement>(".drop")!
      .getAnimations()
      .find((motion) => motion.playState === "paused")!
    const duration = returnMotion.effect!.getComputedTiming().duration
    if (typeof duration !== "number") throw new Error("Missing return duration")
    const fade = (selector: string) => {
      const control = dialog.querySelector<HTMLElement>(selector)!
      return (
        control.getAnimations().some((motion) => {
          const effect = motion.effect as KeyframeEffect
          return (
            effect.getComputedTiming().duration === duration &&
            effect.getKeyframes().at(-1)?.opacity === "0"
          )
        }) || getComputedStyle(control).opacity === "0"
      )
    }
    const fading = { sound: fade(".sound"), skip: fade(".pack-skip") }
    returnMotion.finish()
    return fading
  })
  expect(controls).toEqual({ sound: true, skip: true })
  await expect(pack(page)).toHaveCount(0)
  await expect(toast(page)).toContainText("You weren’t charged for the draw")
})

test("skipping after a tear keeps the ten-second close deadline", async ({ page }) => {
  await page.clock.install()
  await begin(page, { wait: "40", sendMs: "20" })
  await tear(page)
  await page.clock.fastForward(8_000)
  await skip(page).click()
  await page.clock.fastForward(2_200)
  await expect(close(page)).toBeVisible({ timeout: 1_000 })
  await expect(pack(page).getByRole("status")).toHaveText(waitMessage)
})

test("a skipped wait shows its light again after it was closed and opened", async ({ page }) => {
  await page.clock.install()
  await begin(page, { wait: "40", sendMs: "20" })
  await skip(page).click()
  await expect(pack(page)).toHaveAttribute("data-phase", "wait")
  await expect(pack(page).locator(".orb")).toHaveCSS("opacity", "1")
  await page.clock.fastForward(10_000)
  await close(page).click()
  await expect(pack(page)).toHaveCount(0)
  await draw(page).click()
  await expect(pack(page)).toHaveAttribute("data-phase", "wait")
  await expect(pack(page).locator(".orb")).toHaveCSS("opacity", "1")
  await expect(action(page)).toHaveAttribute("data-signatures", "1")
})

test("reduced motion hides the dotted tear guide while waiting", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await begin(page, { wait: "40", sendMs: "20" })
  await tear(page)
  await expect(pack(page).locator(".scene")).toBeVisible()
  await expect(pack(page).locator(".guide")).toHaveCSS("display", "none")
})

test("turning on reduced motion during the light wait immediately offers Close and guidance", async ({
  page,
}) => {
  await begin(page, { wait: "40", sendMs: "20" })
  await skip(page).click()
  await expect(pack(page)).toHaveAttribute("data-phase", "wait")
  // The browser tells the page about the setting with a frame, and WebKit on Linux can go without one for seconds. So
  // "immediately" is read when the page is told.
  await page.evaluate(() => {
    const told = Promise.withResolvers<boolean>()
    Object.assign(window, { offered: told.promise })
    matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", () => {
      const close = document.querySelector<HTMLElement>("dialog.pack-opening [aria-label=Close]")
      told.resolve(!!close && !close.hidden)
    })
  })
  await page.emulateMedia({ reducedMotion: "reduce" })
  expect(await page.evaluate(() => Reflect.get(window, "offered") as Promise<boolean>)).toBe(true)
  await expect(close(page)).toBeVisible()
  await expect(pack(page).getByRole("status")).toHaveText(waitMessage)
})

test("turning on reduced motion just after Skip offers Close as soon as the wait starts", async ({
  page,
}) => {
  await page.clock.install()
  await begin(page, { wait: "40", sendMs: "20" })
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)
  await skip(page).dispatchEvent("click")
  await page.clock.runFor(100)
  await expect(pack(page)).toHaveAttribute("data-phase", "skip")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.runFor(250)
  await expect(pack(page)).toHaveAttribute("data-phase", "wait")
  await expect(close(page)).toBeVisible()
  await expect(pack(page).getByRole("status")).toHaveText(waitMessage)
  await expect(action(page)).toHaveAttribute("data-signatures", "1")
})

test("a backdrop tap during the handoff cannot dismiss the unseen result card", async ({
  page,
}) => {
  await begin(page, { wait: "0.1", sendMs: "20" })
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const handoff = document.querySelector<HTMLElement>("dialog[data-pack-handoff]")
      if (!handoff) return
      observer.disconnect()
      handoff.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
      handoff.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      handoff.dataset.tappedDuringHandoff = ""
    })
    observer.observe(document.body, { subtree: true, attributes: true, childList: true })
  })
  await skip(page).click()
  const handoff = page.locator("dialog[data-tapped-during-handoff]")
  await expect(handoff).toBeVisible()
  await expect(handoff.getByRole("heading").first()).toBeFocused()
  await expect(action(page)).toHaveAttribute("data-review-seen", "")
  await expect(action(page)).toHaveAttribute("data-signatures", "1")
})

/** A purchase on a Gacha that the buyer reached from Market, so Back has a page to go to. */
async function beginFromMarket(page: Page, params: Record<string, string>) {
  await page.goto(new URL("/market?lang=en", review).href)
  await begin(page, { purchase: "ready", sendMs: "20", ...params })
}
/** One Back that must stay on the page. If it leaves, the page is gone and this fails. */
const backOnPage = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true })
        history.back()
      }),
  )
const onOwnEntry = (page: Page) =>
  expect.poll(() => page.evaluate(() => history.state?.lusterPack ?? null)).toBeNull()
const onGacha = (page: Page) => expect(page).toHaveURL((url) => url.pathname === "/")

// If this breaks, one stray Back while a pack is open drops the buyer on another page without the coin they paid for.
for (const stage of ["sealed", "half torn", "waiting", "revealing"] as const)
  test(`Back with the pack ${stage} keeps it open up to its coin`, async ({ page }) => {
    await beginFromMarket(page, { wait: stage === "revealing" ? "2" : "5" })
    const id = await pack(page).getAttribute("data-opening-id")
    if (stage === "half torn") {
      const scene = (await pack(page).locator(".scene").boundingBox())!
      const y = scene.y + scene.height * 0.1
      await page.mouse.move(scene.x + 8, y)
      await page.mouse.down()
      await page.mouse.move(scene.x + scene.width * 0.5, y, { steps: 8 })
      await expect(pack(page)).toHaveAttribute("data-phase", "drag")
    } else if (stage === "waiting") await tear(page)
    else if (stage === "revealing") {
      await expect(action(page)).toHaveAttribute("data-review-delivered", "")
      await packButton(page).press("Enter")
      await expect(pack(page)).toHaveAttribute("data-phase", "reveal")
    }

    await backOnPage(page)
    await onOwnEntry(page)
    await onGacha(page)
    if (stage === "half torn") {
      await expect(pack(page)).toBeVisible()
      await page.mouse.up()
    }
    if (stage === "sealed" || stage === "half torn") {
      await expect(pack(page)).toHaveAttribute("data-phase", "idle")
      await expect(pack(page)).toHaveAttribute("data-opening-id", id!)
      await packButton(page).press("Enter")
    }
    await expect(result(page)).toBeVisible()
    await expect(action(page)).toHaveAttribute("data-review-seen", "")
    await expect(action(page)).toHaveAttribute("data-signatures", "1")
  })

// If this breaks, a fresh press on the pack cannot protect the rest of the opening from a stray Back.
for (const input of ["pointer", "keyboard"] as const)
  test(`Back keeps the same pack again after a fresh ${input} press on it`, async ({ page }) => {
    await page.clock.install()
    await beginFromMarket(page, { wait: String(later) })
    const id = await pack(page).getAttribute("data-opening-id")
    await backOnPage(page)
    await expect(pack(page)).toHaveAttribute("data-opening-id", id!)
    await press(packButton(page), input)
    await expect(pack(page)).toHaveAttribute("data-phase", "wait")
    await expect(action(page)).not.toHaveAttribute("data-review-delivered")
    await backOnPage(page)
    await onOwnEntry(page)
    await expect(pack(page)).toBeVisible()
    await expect(pack(page)).toHaveAttribute("data-opening-id", id!)
    await page.clock.fastForward(passes)
    await expect(result(page)).toBeVisible()
    await expect(action(page)).toHaveAttribute("data-signatures", "1")
  })

// If this breaks, a buyer who has finished or closed the pack has to press Back twice to leave Gacha.
for (const end of ["the result", "Skip", "Escape", "Close", "a failure"] as const)
  test(`after ${end} one Back leaves Gacha, and Forward returns to it`, async ({ page }) => {
    if (end === "Close" || end === "a failure") await page.clock.install()
    await beginFromMarket(
      page,
      end === "a failure"
        ? { refused: "ready", sendMs: "9000" }
        : { wait: end === "Close" ? "300" : "1" },
    )
    if (end === "Close") {
      await skip(page).click()
      await expect(pack(page)).toHaveAttribute("data-phase", "wait")
      await page.clock.fastForward(10_100)
      await close(page).click()
    } else if (end === "a failure") {
      await page.clock.fastForward(9_100)
      await expect(toast(page)).toContainText("You weren’t charged for the draw")
    } else {
      if (end === "Escape") await page.keyboard.press("Escape")
      else if (end === "Skip") await skip(page).click()
      else await packButton(page).press("Enter")
      await expect(result(page)).toBeVisible()
      await page.getByRole("button", { name: "Close", exact: true }).click()
      await expect(result(page)).toHaveCount(0)
    }
    await expect(pack(page)).toHaveCount(0)
    await onOwnEntry(page)
    await page.goBack()
    await expect(page).toHaveURL((url) => url.pathname === "/market")
    await page.goForward()
    await onGacha(page)
    await page.goBack()
    await expect(page).toHaveURL((url) => url.pathname === "/market")
  })

// If this breaks, Forward can bring back an extra stop after the purchase has already finished.
for (const backFirst of [false, true])
  test(`one Back leaves Gacha even after Forward to a finished pack (${backFirst ? "Back before the result" : "result first"})`, async ({
    page,
  }) => {
    await beginFromMarket(page, { wait: "2" })
    if (backFirst) await backOnPage(page)
    await expect(pack(page)).toBeVisible()
    await skip(page).click()
    await expect(result(page)).toBeVisible()
    await page.getByRole("button", { name: "Close", exact: true }).click()
    await onOwnEntry(page)
    await page.reload()
    await expect(pack(page)).toHaveCount(0)
    await page.goForward()
    await onOwnEntry(page)
    await page.goBack()
    await expect(page).toHaveURL((url) => url.pathname === "/market")
  })
