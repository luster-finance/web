import { expect, type Page } from "@playwright/test"

import { fanfares, soundTail } from "../src/edition/pack-opening/fanfare"
import { test } from "./test"

const review = process.env.DESIGN_REVIEW_URL
const modal = (page: Page) => page.getByRole("dialog", { name: "Open your pack" })
const opening = (page: Page) => page.locator("dialog.pack-opening[open]")
const result = (page: Page) => page.getByRole("region", { name: "Draw result" })
const resultDialog = (page: Page) => page.getByRole("dialog").filter({ has: result(page) })
const audioButton = (page: Page) => modal(page).getByRole("button", { name: "Pack opening sound" })
const packButton = (page: Page) =>
  modal(page).getByRole("button", { name: "Open the pack", exact: true })
const recording = /\/recorded(?:[.-][^/]+)?\.m4a(?:\?.*)?$/
const revealSound = /\/(common|scarce|rare|grail)(?:[.-][^/]+)?\.m4a(?:\?.*)?$/
type Source = { duration: number; start: number; offset?: number; end?: number; cut?: number }
/** Only the sound of the reveal is longer than a second. */
const reveals = (sources: Source[]) => sources.filter(({ duration }) => duration > 1)

async function watchAudio(page: Page, off = false) {
  const errors: string[] = []
  const assets: string[] = []
  const shows: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    // The browser itself reports HTTP errors. The app must not log or throw one.
    if (
      message.type() === "error" &&
      ![recording, revealSound].some((file) => file.test(message.location().url))
    )
      errors.push(message.text())
  })
  page.on("request", (request) => {
    if (recording.test(request.url())) assets.push(request.url())
    const [, tier] = revealSound.exec(request.url()) ?? []
    if (tier) shows.push(tier)
  })
  await page.addInitScript((muted) => {
    if (muted) localStorage.setItem("luster-pack-audio", "off")
    const audio = {
      /** Open ones. The app closes and replaces a context that does not start without a device. */
      contexts: 0,
      buffers: 0,
      sources: [] as Source[],
    }
    Object.assign(window, { testPackAudio: audio })
    const Context = window.AudioContext
    const downstream = new WeakMap<AudioNode, AudioNode>()
    const connect = Reflect.get(
      AudioNode.prototype,
      "connect",
    ) as typeof AudioNode.prototype.connect
    AudioNode.prototype.connect = function (this: AudioNode, ...args: Parameters<typeof connect>) {
      if (args[0] instanceof AudioNode) downstream.set(this, args[0])
      return Reflect.apply(connect, this, args)
    } as typeof connect
    const disconnect = Reflect.get(
      AudioNode.prototype,
      "disconnect",
    ) as typeof AudioNode.prototype.disconnect
    const routes = new Map<AudioBufferSourceNode, (typeof audio.sources)[number]>()
    AudioNode.prototype.disconnect = function (
      this: AudioNode,
      ...args: Parameters<typeof disconnect>
    ) {
      for (const [source, entry] of routes) {
        let node: AudioNode | undefined = source
        while (node && node !== this) node = downstream.get(node)
        if (node && entry.cut === undefined) entry.cut = this.context.currentTime
      }
      return Reflect.apply(disconnect, this, args)
    } as typeof disconnect
    window.AudioContext = class extends Context {
      constructor(options?: AudioContextOptions) {
        super(options)
        audio.contexts++
      }

      override close() {
        audio.contexts--
        return super.close()
      }

      override createBuffer(channels: number, length: number, sampleRate: number) {
        const buffer = super.createBuffer(channels, length, sampleRate)
        audio.buffers++
        return buffer
      }

      override createBufferSource() {
        const node = super.createBufferSource()
        const start = node.start.bind(node)
        const stop = node.stop.bind(node)
        node.start = (...args) => {
          start(...args)
          const entry = {
            duration: node.buffer!.duration,
            start: args[0] ?? this.currentTime,
            offset: args[1],
          }
          routes.set(node, entry)
          audio.sources.push(entry)
        }
        node.stop = (...args) => {
          stop(...args)
          routes.get(node)!.end = args[0]
        }
        return node
      }
    }
  }, off)
  // The CI runners have no audio device, so Chrome's move to one fails there. This one takes as long as on a Mac.
  // WebKit keeps its own: it has setSinkId on Linux, and not on Apple's systems.
  if (page.context().browser()?.browserType().name() === "chromium")
    await page.addInitScript(() =>
      Object.assign(AudioContext.prototype, {
        setSinkId: () => new Promise<void>((resolve) => setTimeout(resolve, 300)),
      }),
    )
  const read = () =>
    page.evaluate(
      () =>
        (
          window as typeof window & {
            testPackAudio: {
              contexts: number
              buffers: number
              sources: Source[]
            }
          }
        ).testPackAudio,
    )
  return { errors, assets, shows, read }
}

async function recordingReady(page: Page, audio: Awaited<ReturnType<typeof watchAudio>>) {
  // These fixture packs open without a prior purchase click. A sound toggle supplies trusted activation.
  await audioButton(page).click()
  await expect(audioButton(page)).toHaveAttribute("aria-pressed", "false")
  const request = page.waitForResponse((response) => recording.test(response.url()))
  await audioButton(page).click()
  const response = await request
  expect(response.ok()).toBe(true)
  expect((await response.body()).byteLength).toBeLessThanOrEqual(100_000)
  // Decoding happens before the recording has been split into playable buffers.
  await expect.poll(async () => (await audio.read()).buffers).toBeGreaterThan(0)
  await expect(opening(page)).toHaveAttribute("data-phase", "idle")
}

const rareArt = /\/(?:images\/coins\/laureate-320|inventory\/images\/laureate)\.webp(?:\?.*)?$/
const winners = {
  grail: { image: "nymph" },
  rare: { image: "laureate" },
  scarce: { image: "owl" },
  common: { image: "pillars" },
} as const
type Winner = keyof typeof winners

async function visit(page: Page, state = "pack-grail", lang = "en") {
  await page.goto(new URL(`/?review=${state}&lang=${lang}`, review).href, {
    waitUntil: "domcontentloaded",
  })
  await expect(opening(page)).toBeVisible()
  return (await opening(page).getAttribute("data-opening-id"))!
}

/**
 * Opens the Rare pack before its result and holds the art. The page waits 4 s for art from the moment the result
 * arrives, so `deliver` sends the result only once a test is ready for it, and ends when the page asks for the art.
 */
async function visitBeforeResult(page: Page, purchase = "drawing") {
  const requested = Promise.withResolvers<void>()
  const art = Promise.withResolvers<void>()
  await page.route(rareArt, async (route) => {
    if (new URL(route.request().url()).pathname.startsWith("/inventory/")) requested.resolve()
    await art.promise
    await route.continue()
  })
  return {
    id: await visit(page, `pack-rare&result=held&purchase=${purchase}`),
    deliver: async () => {
      await page.evaluate(() =>
        document.dispatchEvent(new CustomEvent("purchase-preview", { detail: { deliver: true } })),
      )
      await requested.promise
    },
    releaseArt: () => art.resolve(),
  }
}

async function pauseClockBeforeNavigation(page: Page) {
  const time = Date.now()
  await page.clock.install({ time })
  await page.clock.pauseAt(time + 60_000)
}

async function proof(page: Page, id: string, tier: Winner, hasArt = true) {
  const { image } = winners[tier]
  const card = result(page)
  await expect(resultDialog(page).getByRole("heading")).toBeFocused()
  await expect(card).toHaveAttribute("data-tier", tier)
  if (hasArt)
    await expect(card.getByRole("img")).toHaveAttribute("src", new RegExp(`/${image}\\.webp$`))
  else await expect(card.getByRole("img")).toHaveCount(0)
  await card.getByText("Proof", { exact: true }).click()
  await expect(card).toContainText("Draw calculation verified with Luster’s proof")
  await expect(card.getByText("Receipt", { exact: true }).locator("+ dd a")).toHaveAttribute(
    "href",
    new RegExp(`/${id}(?:\\?|$)`),
  )
}

async function tapPack(page: Page, isMobile: boolean) {
  const pack = packButton(page)
  const rect = (await pack.boundingBox())!
  const position = { x: rect.width / 2, y: rect.height * 0.75 }
  if (isMobile) await pack.tap({ position })
  else await pack.click({ position })
}

async function swipe(
  page: Page,
  ratio: number,
  touch: boolean,
  onHold?: (x: number) => Promise<void>,
  startAt = 0.1,
  touchEnd: "touchEnd" | "touchCancel" = "touchEnd",
  fast = false,
) {
  const rect = (await opening(page).locator(".scene").boundingBox())!
  const x = rect.x + 8
  const y = rect.y + rect.height * startAt
  const to = x + rect.width * ratio
  if (touch) {
    const client = await page.context().newCDPSession(page)
    try {
      await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
      const steps = fast ? 1 : 14
      for (let i = 1; i <= steps; i++) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x + ((to - x) * i) / steps, y }],
        })
        if (!fast) await page.waitForTimeout(24)
      }
      await onHold?.(to)
      await client.send("Input.dispatchTouchEvent", { type: touchEnd, touchPoints: [] })
    } finally {
      await client.detach()
    }
  } else {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(to, y, { steps: fast ? 1 : 14 })
    if (!fast) await page.waitForTimeout(100)
    await onHold?.(to)
    await page.mouse.up()
  }
}

test.describe("submitted pack opening", () => {
  test.skip(!review, "Run against the isolated Worker built with --mode design-review")

  test.beforeEach(async ({ page, isMobile }) => {
    await page.setViewportSize(
      isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    )
  })

  for (const via of ["tap", "keyboard", "swipe", "flick", "full drag"] as const) {
    test(`recorded tear finishes once via ${via}`, async ({ page, browserName, isMobile }) => {
      const audio = await watchAudio(page)
      const id = await visit(page, "pack-common")
      await recordingReady(page, audio)
      if (via === "tap") await tapPack(page, isMobile)
      else if (via === "keyboard") await packButton(page).press("Enter")
      else {
        const touch = isMobile && browserName === "chromium"
        const fraction = via === "flick" ? 0.72 : via === "full drag" ? 1 : 0.92
        await swipe(page, fraction, touch, undefined, 0.1, "touchEnd", via === "flick")
      }
      await proof(page, id, "common")
      const { sources, contexts } = await audio.read()
      const closing = sources.filter(({ duration }) => duration >= 0.16 && duration <= 1)
      expect(contexts).toBe(1)
      expect(sources.length).toBeGreaterThan(closing.length)
      expect(closing).toHaveLength(1)
      const rip = closing[0]!
      const end = rip.end ?? rip.start + rip.duration
      expect(end).toBeGreaterThan(rip.start)
      expect(rip.cut ?? Infinity).toBeGreaterThanOrEqual(end)
      expect(audio.errors).toEqual([])
    })
  }

  test("one drag plays when it is the first touch of a pack that came without a purchase", async ({
    page,
  }) => {
    const audio = await watchAudio(page)
    const id = await visit(page, "pack-common")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const scene = (await opening(page).locator(".scene").boundingBox())!
    const x = scene.x + 8
    const y = scene.y + scene.height * 0.1
    const move = (fraction: number) => page.mouse.move(x + scene.width * fraction, y, { steps: 8 })
    await page.mouse.move(x, y)
    await page.mouse.down()
    await move(0.2)
    await expect.poll(async () => (await audio.read()).buffers).toBeGreaterThan(0)
    expect(audio.assets).toHaveLength(1)
    await move(0.6)
    await expect.poll(async () => (await audio.read()).sources.length).toBeGreaterThan(0)
    await move(0.92)
    await page.mouse.up()
    await proof(page, id, "common")
    expect((await audio.read()).contexts).toBe(1)
    expect(audio.errors).toEqual([])
  })

  test("holding and backtracking are quiet, and return seals and silences the tear", async ({
    page,
  }) => {
    const audio = await watchAudio(page)
    await visit(page, "pack-common")
    await recordingReady(page, audio)
    const scene = (await opening(page).locator(".scene").boundingBox())!
    const x = scene.x + 8
    const y = scene.y + scene.height * 0.1
    const move = (fraction: number) => page.mouse.move(x + scene.width * fraction, y, { steps: 8 })
    await page.mouse.move(x, y)
    await page.mouse.down()
    await move(0.45)
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }),
    )
    await expect.poll(async () => (await audio.read()).sources.length).toBeGreaterThan(0)
    const held = (await audio.read()).sources.length
    await page.waitForTimeout(100)
    await move(0.15)
    await move(0.35)
    expect((await audio.read()).sources).toHaveLength(held)
    await page.mouse.up()
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const returned = (await audio.read()).sources
    expect(returned).toHaveLength(held)
    expect(returned.every(({ cut }) => cut !== undefined)).toBe(true)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await move(0.35)
    await expect.poll(async () => (await audio.read()).sources.length).toBeGreaterThan(held)
    await page.mouse.up()
  })

  test("grabbing during return tears from the regrab position without a burst", async ({
    page,
  }) => {
    const audio = await watchAudio(page)
    await visit(page, "pack-common")
    await recordingReady(page, audio)
    const pack = opening(page)
    const sceneLocator = pack.locator(".scene")
    const scene = (await sceneLocator.boundingBox())!
    const width = await sceneLocator.evaluate((element) => (element as HTMLElement).offsetWidth)
    const x = scene.x + 8
    const y = scene.y + scene.height * 0.1
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + width * 0.45, y, { steps: 12 })
    await expect.poll(async () => (await audio.read()).sources.length).toBeGreaterThan(0)
    const now = Date.now()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 60_000)
    await page.mouse.up()
    await expect(pack).toHaveAttribute("data-phase", "returning")
    await page.clock.runFor(96)
    const before = (await audio.read()).sources.length
    await page.mouse.move(x, y)
    await expect(pack).toHaveAttribute("data-phase", "returning")
    await page.mouse.down()
    await page.clock.runFor(32)
    expect((await audio.read()).sources).toHaveLength(before)

    await page.mouse.move(x + width * 0.2, y, { steps: 8 })
    await page.clock.runFor(32)
    await expect
      .poll(async () => (await audio.read()).sources.length, { timeout: 1500 })
      .toBeGreaterThan(before)
    await page.mouse.up()
  })

  for (const setting of ["off", "reduced motion"] as const) {
    test(`pack with ${setting} never starts audio or requests the recording`, async ({ page }) => {
      const audio = await watchAudio(page, setting === "off")
      if (setting === "reduced motion") await page.emulateMedia({ reducedMotion: "reduce" })
      const id = await visit(page, "pack-common")
      await packButton(page).press("Enter")
      await proof(page, id, "common")
      expect([...audio.assets, ...audio.shows]).toEqual([])
      expect(await audio.read()).toEqual({ contexts: 0, buffers: 0, sources: [] })
    })
  }

  for (const failure of ["late", "404", "decode"] as const) {
    test(`an unavailable recording (${failure}) leaves opening usable and its tear silent`, async ({
      page,
    }) => {
      const audio = await watchAudio(page, true)
      const late = Promise.withResolvers<void>()
      await page.route(recording, async (route) => {
        if (failure === "late") {
          await late.promise
          return route.continue().catch(() => {})
        }
        return route.fulfill({ status: failure === "404" ? 404 : 200, body: "unavailable" })
      })
      const id = await visit(page, "pack-common")
      expect(audio.assets).toHaveLength(0)
      await audioButton(page).click()
      await expect.poll(() => audio.assets.length).toBe(1)
      await packButton(page).press("Enter")
      await proof(page, id, "common")
      late.resolve()
      const { sources } = await audio.read()
      // Without the sound of the tear, the reveal still has its own.
      expect(sources).toHaveLength(failure === "late" ? 0 : 1)
      expect(reveals(sources)).toHaveLength(sources.length)
      expect(audio.errors).toEqual([])
    })
  }

  for (const tier of Object.keys(winners) as Winner[]) {
    test(`the ${tier} reveal plays its own sound once, in time with the coin`, async ({ page }) => {
      const audio = await watchAudio(page)
      const id = await visit(page, `pack-${tier}`)
      await recordingReady(page, audio)
      await expect.poll(() => audio.shows).toEqual([tier])
      const landed = page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const dialog = document.querySelector<HTMLElement>("dialog.pack-opening")!
            const look = () => {
              if (dialog.dataset.phase === "reveal") {
                const coin = dialog.querySelector(".coin-pos")!
                resolve(new DOMMatrix(getComputedStyle(coin).transform).a)
              } else requestAnimationFrame(look)
            }
            look()
          }),
      )
      await packButton(page).press("Enter")
      // The coin stands still at its largest for 90 ms, so the first frame after the hit shows it there.
      expect(await landed).toBeGreaterThan(1)
      await expect(opening(page).locator(".tier-name")).toHaveText(
        `${tier[0]!.toUpperCase()}${tier.slice(1)}`,
      )
      await proof(page, id, tier)
      expect(reveals((await audio.read()).sources)).toHaveLength(1)
      expect(audio.shows).toEqual([tier])
      expect(audio.errors).toEqual([])
    })
  }

  for (const moment of ["climb", "fanfare"] as const) {
    test(`Skip during the ${moment} silences the Grail and shows its result`, async ({ page }) => {
      const audio = await watchAudio(page)
      const id = await visit(page, "pack-grail")
      await recordingReady(page, audio)
      await expect.poll(() => audio.shows).toEqual(["grail"])
      await packButton(page).press("Enter")
      if (moment === "climb")
        await expect.poll(async () => reveals((await audio.read()).sources).length).toBe(1)
      else await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
      const skipped = Date.now()
      await modal(page).getByRole("button", { name: "Skip" }).click()
      await expect(resultDialog(page)).toBeVisible()
      expect(Date.now() - skipped).toBeLessThan(5000)
      await expect
        .poll(async () => reveals((await audio.read()).sources)[0]!.cut)
        .toBeGreaterThan(0)
      await proof(page, id, "grail")
      expect(reveals((await audio.read()).sources)).toHaveLength(1)
      expect(audio.errors).toEqual([])
    })
  }

  test("the sound can be turned off during a reveal, and joins it again further on", async ({
    page,
  }) => {
    const audio = await watchAudio(page)
    const id = await visit(page, "pack-grail")
    await recordingReady(page, audio)
    await expect.poll(() => audio.shows).toEqual(["grail"])
    await packButton(page).press("Enter")
    await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
    await audioButton(page).click()
    await expect.poll(async () => reveals((await audio.read()).sources)[0]!.cut).toBeGreaterThan(0)
    await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
    await audioButton(page).click()
    await expect.poll(async () => reveals((await audio.read()).sources).length).toBe(2)
    const [first, second] = reveals((await audio.read()).sources)
    expect(second!.offset!).toBeGreaterThan(first!.offset! + 3)
    await proof(page, id, "grail")
    expect(audio.shows).toEqual(["grail"])
    expect(audio.errors).toEqual([])
  })

  for (const failure of ["late", "404", "decode"] as const) {
    test(`a reveal whose sound is ${failure} keeps its picture and its result`, async ({
      page,
    }) => {
      const audio = await watchAudio(page)
      const late = Promise.withResolvers<void>()
      await page.route(revealSound, async (route) => {
        if (failure === "late") {
          await late.promise
          return route.continue().catch(() => {})
        }
        return route.fulfill({ status: failure === "404" ? 404 : 200, body: "unavailable" })
      })
      const id = await visit(page, "pack-grail")
      await recordingReady(page, audio)
      await expect.poll(() => audio.shows).toEqual(["grail"])
      await packButton(page).press("Enter")
      await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
      expect(reveals((await audio.read()).sources)).toHaveLength(0)
      late.resolve()
      if (failure === "late") {
        await expect.poll(async () => reveals((await audio.read()).sources).length).toBe(1)
        expect(reveals((await audio.read()).sources)[0]!.offset!).toBeGreaterThan(3)
      }
      await proof(page, id, "grail")
      if (failure !== "late") expect(reveals((await audio.read()).sources)).toHaveLength(0)
      expect(audio.errors).toEqual([])
    })
  }

  for (const output of ["late", "missing"] as const) {
    test(`a reveal whose audio output is ${output} keeps its picture and its result`, async ({
      page,
      browserName,
      isMobile,
    }) => {
      test.skip(browserName !== "chromium", "Only Chrome starts without an output and moves to one")
      const audio = await watchAudio(page)
      await page.addInitScript(() => {
        const output = Promise.withResolvers<void>()
        Object.assign(window, { reachOutput: output.resolve })
        Object.assign(AudioContext.prototype, { setSinkId: () => output.promise })
      })
      const id = await visit(page, "pack-grail")
      await expect(opening(page)).toHaveAttribute("data-phase", "idle")
      await tapPack(page, isMobile)
      await expect(opening(page)).toHaveAttribute("data-phase", "core")
      expect(await audio.read()).toMatchObject({ contexts: 1, sources: [] })
      if (output === "late") {
        await page.evaluate(() => (window as unknown as { reachOutput: () => void }).reachOutput())
        await expect.poll(async () => reveals((await audio.read()).sources).length).toBe(1)
        expect(reveals((await audio.read()).sources)[0]!.offset!).toBeGreaterThan(0)
      }
      await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
      await proof(page, id, "grail")
      const { contexts, sources } = await audio.read()
      // The tear is over by the time the output comes, so only the reveal sounds.
      expect(sources).toHaveLength(output === "late" ? 1 : 0)
      expect(contexts).toBe(output === "late" ? 1 : 0)
      expect(audio.errors).toEqual([])
    })
  }

  test("the review of the four reveals starts with sound, switches tier and repeats", async ({
    page,
    isMobile,
  }) => {
    const audio = await watchAudio(page)
    await page.goto(new URL("/?review=fanfare&tier=rare&lang=en", review).href)
    const start = page.getByRole("button", { name: "はじめる" })
    // The page behind has buttons of the same names.
    const bar = page.getByRole("group", { name: "見る等級" })
    const choice = (name: string) => bar.getByRole("button", { name, exact: true })
    await expect(choice("Rare")).toHaveAttribute("aria-pressed", "true")
    expect((await audio.read()).contexts).toBe(0)
    await start.click()
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    expect((await audio.read()).contexts).toBe(1)
    const choices = (await bar.boundingBox())!
    const pack = (await opening(page).locator(".scene").boundingBox())!
    const width = page.viewportSize()!.width
    expect(choices.x).toBeGreaterThanOrEqual(0)
    expect(choices.x + choices.width).toBeLessThanOrEqual(width)
    expect(choices.y + choices.height).toBeLessThanOrEqual(pack.y)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await choice("Common").click()
    await expect(page).toHaveURL(/tier=common/)
    await expect(opening(page)).toHaveCount(1)
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await tapPack(page, isMobile)
    await expect(result(page)).toHaveAttribute("data-tier", "common")
    await expect(resultDialog(page).getByRole("heading")).toBeFocused()
    await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
    await choice("もう一度").click()
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await expect(page.locator("dialog.pack-opening, .pack-result-handoff")).toHaveCount(1)
    await expect(result(page)).toHaveCount(0)
    expect((await audio.read()).contexts).toBe(1)
    expect(audio.errors).toEqual([])
  })

  for (const tier of Object.keys(winners) as Winner[]) {
    test(`opens the ${tier} coin and preserves its receipt through Proof`, async ({
      page,
      isMobile,
    }) => {
      const id = await visit(page, `pack-${tier}`)
      await tapPack(page, isMobile)
      await proof(page, id, tier)
      await page.getByRole("button", { name: "Close", exact: true }).click()
      await expect(page.locator("#m-action button")).toBeFocused()
    })
  }

  test("tracks the pointer, returns from 40%, then opens on 92%", async ({
    page,
    browserName,
    isMobile,
  }) => {
    test.skip(
      browserName !== "chromium" && isMobile,
      "Physical touch is covered via Chromium input and the owner device",
    )
    const id = await visit(page, "pack-rare")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const open = packButton(page)
    const hint = opening(page).getByText("Swipe right to open")
    const expectTearAt = async (x: number) => {
      await expect
        .poll(
          async () => {
            const glow = (await opening(page).locator(".fglow").boundingBox())!
            return Math.abs(glow.x + glow.width / 2 - x)
          },
          { timeout: 1500 },
        )
        .toBeLessThan(20)
    }
    await swipe(page, 0.4, isMobile, async (x) => {
      await expect(open).toBeHidden({ timeout: 1000 })
      await expect(hint).toBeHidden({ timeout: 1000 })
      await expectTearAt(x)
    })
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await expect(opening(page).locator(".rest")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)")
    await expect(open).toBeVisible()
    await expect(hint).toBeVisible()
    await expect(result(page)).toHaveCount(0)
    await swipe(page, 0.92, isMobile, expectTearAt)
    await proof(page, id, "rare")
  })

  test("a swipe focuses the result title without outlining it and keeps keyboard focus visible", async ({
    page,
    isMobile,
    browserName,
  }) => {
    test.skip(browserName !== "chromium" && isMobile)
    await visit(page, "pack-rare")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await swipe(page, 0.92, isMobile)
    const heading = resultDialog(page).getByRole("heading")
    await expect(heading).toBeFocused()
    await expect(heading).toHaveCSS("outline-style", "none", { timeout: 1000 })
    await page.keyboard.press("Tab")
    await expect(resultDialog(page).getByRole("button", { name: "Close" })).toBeFocused()
    await page.keyboard.press("Tab")
    const summary = result(page).getByText("Proof", { exact: true })
    await expect(summary).toBeFocused()
    await expect(summary).toHaveCSS("outline-style", "solid")
  })

  for (const key of ["Enter", "Space"] as const) {
    test(`${key} opens the same draw and held keys do not dismiss it`, async ({ page }) => {
      const id = await visit(page, "pack-scarce")
      await expect(packButton(page)).toBeFocused()
      await page.keyboard.down(key)
      await page.keyboard.down(key)
      await page.keyboard.up(key)
      await proof(page, id, "scarce")
    })
  }

  for (const detail of [0, 1]) {
    test(`a click with detail ${detail} and no pointer events opens the pack`, async ({ page }) => {
      const id = await visit(page, "pack-common")
      await expect(opening(page)).toHaveAttribute("data-phase", "idle")
      await packButton(page).dispatchEvent("click", { detail, bubbles: true, cancelable: true })
      await proof(page, id, "common")
    })
  }

  test("letting go of the seal restores pack focus without a pointer focus ring", async ({
    page,
    isMobile,
    browserName,
  }) => {
    const id = await visit(page, "pack-common")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await expect(packButton(page)).toBeFocused()
    await opening(page).evaluate((dialog) => {
      const pack = dialog.querySelector(".pack-control")!
      dialog.addEventListener(
        "pointerup",
        () =>
          queueMicrotask(() => {
            pack.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }))
          }),
        { once: true },
      )
    })
    await swipe(page, 0.3, isMobile && browserName === "chromium")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const pack = packButton(page)
    await expect(pack).toBeFocused()
    await expect
      .poll(() => pack.evaluate((button) => getComputedStyle(button, "::after").opacity))
      .toBe("0")
    await expect(result(page)).toHaveCount(0)
    await page.keyboard.press("Tab")
    await expect(audioButton(page)).toBeFocused()
    await page.keyboard.press("Shift+Tab")
    await expect(pack).toBeFocused()
    await page.keyboard.press("Enter")
    await proof(page, id, "common")
  })

  for (const input of ["keyboard", "pointer"] as const) {
    test(`purchase puts focus on the pack with the ${input} focus treatment`, async ({
      page,
      isMobile,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" })
      await page.goto(new URL("/?review=funded&wait=1&lang=en", review).href)
      const draw = page.locator("#m-action button")
      const approve = page.getByRole("button", { name: "Approve once", exact: true })
      // A key press does not wait for the button like a click does.
      await expect(draw).toBeEnabled()
      if (input === "keyboard") {
        await draw.press("Enter")
        await approve.focus()
        await page.keyboard.down("Enter")
      } else if (isMobile) {
        await draw.tap()
        await approve.tap()
      } else {
        await draw.click()
        await approve.click()
      }

      const pack = packButton(page)
      await expect(pack).toBeFocused()
      await expect(opening(page)).toHaveAttribute("data-phase", "idle")
      await expect(modal(page).getByRole("button", { name: "Open", exact: true })).toHaveCount(0)
      await expect(modal(page)).not.toHaveAttribute("aria-describedby")
      await expect(modal(page).getByText("Swipe right to open")).toHaveAttribute(
        "aria-hidden",
        "true",
      )
      const outline = () => pack.evaluate((button) => getComputedStyle(button, "::after").opacity)
      await expect.poll(outline).toBe(input === "keyboard" ? "1" : "0")

      if (input === "keyboard") {
        await page.keyboard.down("Enter")
        await page.keyboard.up("Enter")
        await expect(opening(page)).toHaveAttribute("data-phase", "idle")
        await page.keyboard.press("Tab")
        await expect(audioButton(page)).toBeFocused()
        await page.keyboard.press("Shift+Tab")
        await expect(pack).toBeFocused()
        await page.keyboard.press("Space")
        await expect(result(page)).toBeVisible()
      }
    })
  }

  test("tap on the upper half of the pack opens it", async ({ page, isMobile }) => {
    const id = await visit(page, "pack-common")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const hit = opening(page).locator(".hit")
    if (isMobile) await hit.tap({ force: true })
    else await hit.click({ force: true })
    await proof(page, id, "common")
  })

  test("swipes starting on the lower half leave the pack intact even when they end on it", async ({
    page,
    browserName,
    isMobile,
  }) => {
    const id = await visit(page, "pack-common")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    for (const fraction of [0.4, 0.94]) {
      await swipe(
        page,
        fraction,
        isMobile && browserName === "chromium",
        async () => {
          await expect(opening(page)).toHaveAttribute("data-phase", "idle", { timeout: 1000 })
          await expect(packButton(page)).toBeVisible()
        },
        0.75,
      )
      await expect(opening(page)).toHaveAttribute("data-opening-id", id)
      await expect(opening(page)).toHaveAttribute("data-phase", "idle", { timeout: 1000 })
    }
    await expect(opening(page).locator(".rest")).toHaveCSS(
      "transform",
      "matrix(1, 0, 0, 1, 0, 0)",
      {
        timeout: 1000,
      },
    )
    await expect(result(page)).toHaveCount(0)
  })

  for (const [way, tier, handoff] of [
    ["after the reveal", "common", "move"],
    ["after Skip during the reveal", "common", "move"],
    ["with reduced motion", "common", "fade"],
    ["with reduced motion chosen during the wait", "common", "fade"],
    // Its reveal is the longest, so the change comes in time on a slow runner.
    ["with reduced motion chosen during the reveal", "grail", "fade"],
  ] as const)
    test(`the coin stays painted until the result ${way}`, async ({ page }) => {
      // Elements and styles say that a picture shows while it is still blank, so the test looks at what was painted. The
      // coin is one plain colour, and what asks for its picture only after the press gets it too late.
      await page.goto("about:blank")
      const coin = await page.evaluate(() => {
        const canvas = document.createElement("canvas")
        canvas.width = canvas.height = 2400
        const context = canvas.getContext("2d")!
        context.fillStyle = "#f0f"
        context.fillRect(0, 0, 2400, 2400)
        return canvas.toDataURL("image/png").split(",")[1]!
      })
      let pressed = false
      await page.route(`**/inventory/images/${winners[tier].image}.webp`, async (route) => {
        // With reduced motion the coin shows for a moment only. Late, it would show in the result alone.
        if (pressed && way !== "with reduced motion")
          await new Promise((resolve) => setTimeout(resolve, 600))
        await route.fulfill({
          contentType: "image/png",
          headers: { "cache-control": "public, max-age=0, must-revalidate" },
          body: Buffer.from(coin, "base64"),
        })
      })
      if (way === "with reduced motion") await page.emulateMedia({ reducedMotion: "reduce" })
      const held = way === "with reduced motion chosen during the wait"
      const id = await visit(page, `pack-${tier}${held ? "&result=held" : ""}`)
      await expect(opening(page)).toHaveAttribute("data-phase", "idle")
      await page.waitForLoadState("networkidle")
      const from = (await opening(page).locator(".coin-pos").boundingBox())!
      await opening(page).evaluate((dialog, skips) => {
        // A mark in the corner of each painted frame: blue during the opening, green on the way to the result.
        const mark = (parent: Element, color: string) => {
          const node = document.createElement("i")
          node.style.cssText = `position:fixed;top:0;left:0;width:24px;height:24px;z-index:99;background:${color}`
          parent.append(node)
          return node
        }
        mark(dialog, "#00f")
        const handoffs: (string | undefined)[] = []
        Object.assign(window, { handoffs })
        let moving: HTMLElement | undefined
        new MutationObserver(() => {
          const sheet = document.querySelector<HTMLElement>("dialog[data-pack-handoff]")
          if (sheet && !moving) {
            handoffs.push(sheet.dataset.packHandoff)
            moving = mark(sheet, "#0f0")
          } else if (!sheet) moving?.remove()
          if (skips && dialog.dataset.phase === "reveal")
            dialog.querySelector<HTMLElement>(".pack-skip")!.click()
        }).observe(document.body, {
          subtree: true,
          childList: true,
          attributeFilter: ["data-phase", "data-pack-handoff"],
        })
        // A slow runner may paint no frame of a short move, so these take four times as long.
        const animate = Reflect.get(Element.prototype, "animate") as Element["animate"]
        Element.prototype.animate = function (frames, options) {
          const slow =
            typeof options === "object" &&
            this.matches(".coin-pos, .pack-result-handoff, .pack-result-handoff *, .sheet-body")
          if (!slow) return animate.call(this, frames, options)
          const { delay = 0, duration } = options
          return animate.call(this, frames, {
            ...options,
            delay: delay * 4,
            duration: Number(duration) * 4,
          })
        }
      }, way === "after Skip during the reveal")
      const jpegs: string[] = []
      await page.screencast.start({
        size: page.viewportSize()!,
        onFrame: ({ data }) => {
          jpegs.push(data.toString("base64"))
        },
      })
      pressed = true
      await packButton(page).press("Enter")
      if (held) {
        await expect(opening(page)).toHaveAttribute("data-phase", "wait")
        // With a result that cannot be read, this change closes the opening instead. A second failed read would tell,
        // 2.5 seconds after the first.
        await page.waitForTimeout(3000)
        await expect(page.locator("#m-action")).toHaveAttribute("data-purchase-step", "drawing")
        await page.emulateMedia({ reducedMotion: "reduce" })
        await expect(opening(page)).toHaveAttribute("data-rm", "1")
        await page.evaluate(() =>
          document.dispatchEvent(
            new CustomEvent("purchase-preview", { detail: { deliver: true } }),
          ),
        )
      } else if (way === "with reduced motion chosen during the reveal") {
        await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
        await page.emulateMedia({ reducedMotion: "reduce" })
      }
      await expect(resultDialog(page).getByRole("heading")).toBeFocused()
      await expect(page.locator("dialog.pack-opening, .pack-result-handoff")).toHaveCount(0)
      const to = (await result(page).getByRole("img").boundingBox())!
      await page.waitForTimeout(200)
      await page.screencast.stop()

      // The coin covers the middle of this box all the way from the one place to the other.
      const left = Math.max(from.x, to.x)
      const top = Math.max(from.y, to.y)
      const box = {
        x: left,
        y: top,
        width: Math.min(from.x + from.width, to.x + to.width) - left,
        height: Math.min(from.y + from.height, to.y + to.height) - top,
      }
      expect(Math.min(box.width, box.height), "the two places overlap").toBeGreaterThan(40)
      const frames = await page.evaluate(
        async ({ jpegs, box, viewport }) => {
          const canvas = document.createElement("canvas")
          canvas.width = canvas.height = 24
          const context = canvas.getContext("2d", { willReadFrequently: true })!
          const frames: { at: "opening" | "handoff" | "result"; share: number }[] = []
          for (const jpeg of jpegs) {
            const image = new Image()
            image.src = "data:image/jpeg;base64," + jpeg
            await image.decode()
            const scale = image.width / viewport.width
            const read = (x: number, y: number, width: number, height: number) => {
              const area = [x, y, width, height].map((value) => value * scale)
              context.drawImage(image, area[0]!, area[1]!, area[2]!, area[3]!, 0, 0, 24, 24)
              return context.getImageData(0, 0, 24, 24).data
            }
            const [red, green, blue] = read(8, 8, 8, 8)
            const at =
              blue! > red! + 100 && blue! > green! + 100
                ? "opening"
                : green! > red! + 100 && green! > blue! + 100
                  ? "handoff"
                  : "result"
            const { x, y, width, height } = box
            const data = read(x + width / 4, y + height / 4, width / 2, height / 2)
            let coloured = 0
            for (let i = 0; i < data.length; i += 4)
              if (Math.min(data[i]!, data[i + 2]!) > data[i + 1]! + 60) coloured++
            frames.push({ at, share: coloured / (data.length / 4) })
          }
          return frames
        },
        { jpegs, box, viewport: page.viewportSize()! },
      )
      const first = frames.findIndex(({ share }) => share > 0.9)
      expect(frames[first]?.at, "where the coin was painted first").toBe("opening")
      expect(frames.filter(({ at }) => at === "handoff").length).toBeGreaterThan(0)
      const blank = frames.slice(first).filter(({ share }) => share < 0.5)
      expect(blank, `without the coin, of ${frames.length - first} painted frames`).toEqual([])
      expect(await page.evaluate(() => Reflect.get(window, "handoffs") as string[])).toEqual([
        handoff,
      ])
      await proof(page, id, tier)
    })

  test("Escape during the coin handoff keeps the same result open", async ({
    page,
    browserName,
  }) => {
    const id = await visit(page, "pack-common")
    await page.evaluate(() => {
      let opened = 0
      let painted = 0
      let last = 0
      const frame = (now: number) => {
        painted += Math.min(now - last, 50)
        last = now
        requestAnimationFrame(frame)
      }
      document.addEventListener(
        "click",
        () => {
          opened = last = performance.now()
          requestAnimationFrame(frame)
        },
        { capture: true, once: true },
      )
      const observer = new MutationObserver(() => {
        const handoff = document.querySelector("dialog[data-pack-handoff]")
        if (!handoff) return
        observer.disconnect()
        document.body.dataset.handoffEscape = JSON.stringify({
          painted,
          elapsed: performance.now() - opened,
        })
        handoff.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        )
      })
      observer.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-pack-handoff"],
      })
    })
    await packButton(page).press("Enter")
    await proof(page, id, "common")
    const sent = await page.locator("body").getAttribute("data-handoff-escape")
    expect(sent, "the handoff got Escape").not.toBeNull()
    const { painted, elapsed } = JSON.parse(sent!) as { painted: number; elapsed: number }
    // Headless WebKit on Linux can stop painting for seconds, which delays every step of the opening. There only the
    // time spent painting counts, at most 50 ms a frame. Chromium paints steadily, so an app that blocks the page fails.
    expect(
      browserName === "webkit" ? painted : elapsed,
      "ms from Open to the handoff",
    ).toBeLessThan(6000)
    await page.keyboard.press("Escape")
    await expect(result(page)).toHaveCount(0)
  })

  test("a wallet switch closes a direct review result without stealing draw focus", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      document.addEventListener("focusin", (event) => {
        if (event.target instanceof HTMLElement && event.target.matches("#m-action button"))
          document.body.dataset.drawReceivedFocus = "true"
      })
    })
    await page.goto(new URL("/?review=result&lang=en", review).href)
    await expect(resultDialog(page)).toBeVisible()
    const switched = await resultDialog(page).evaluate((dialog) => {
      const avatar = document.querySelector(".account-avatar")
      document.dispatchEvent(new Event("design-review:switch-wallet"))
      return { avatarReplaced: avatar?.isConnected === false, resultClosed: !dialog.isConnected }
    })
    expect(switched.avatarReplaced, "The fixture wallet change reached the account header").toBe(
      true,
    )
    expect(switched.resultClosed, "The previous wallet's result closed during the switch").toBe(
      true,
    )
    await expect(page.locator("#m-action button")).toBeEnabled()
    await expect(page.locator("body")).not.toHaveAttribute("data-draw-received-focus", "true")
    await page.getByRole("button", { name: "Account" }).click()
    await expect(page.getByRole("menu", { name: "Menu" })).toContainText("cGf")
  })

  test("opens a modal, traps focus, and locks the document scroll", async ({ page, isMobile }) => {
    await visit(page)
    await expect(packButton(page)).toBeFocused()
    await expect(opening(page)).toHaveJSProperty("open", true)
    await expect(page.locator("html")).toHaveCSS("overflow", "hidden")
    await page.keyboard.press("Tab")
    await expect(modal(page).getByRole("button", { name: "Pack opening sound" })).toBeFocused()
    await page.keyboard.press("Shift+Tab")
    await expect(packButton(page)).toBeFocused()
    await page.keyboard.press("Shift+Tab")
    await expect(modal(page).getByRole("button", { name: "Skip" })).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(packButton(page)).toBeFocused()
    const viewport = await opening(page).evaluate((dialog) => {
      const { x, y, width, height } = dialog.getBoundingClientRect()
      return {
        bounds: { x, y, width, height },
        size: { width: innerWidth, height: innerHeight },
        modal: dialog.matches(":modal"),
        hits: (
          [
            [0, innerHeight / 2],
            [innerWidth - 1, innerHeight / 2],
            [innerWidth / 2, innerHeight - 1],
          ] as const
        ).map(([x, y]) => dialog.contains(document.elementFromPoint(x, y))),
        scroll: [scrollX, scrollY],
        scrollHeight: document.documentElement.scrollHeight,
      }
    })
    expect(viewport).toMatchObject({
      bounds: { x: 0, y: 0, ...viewport.size },
      modal: true,
      hits: [true, true, true],
    })
    expect(viewport.scrollHeight).toBeGreaterThan(viewport.size.height)
    if (isMobile) await page.keyboard.press("PageDown")
    else {
      await page.mouse.move(viewport.size.width / 2, viewport.size.height / 2)
      await page.mouse.wheel(0, 500)
    }
    await expect
      .poll(() =>
        page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => resolve([scrollX, scrollY]))),
        ),
      )
      .toEqual(viewport.scroll)
  })

  test("keeps the page and handoff aligned with a classic scrollbar", async ({
    page,
    isMobile,
    browserName,
  }) => {
    test.skip(
      process.platform !== "linux" || isMobile || browserName !== "chromium",
      "Linux desktop Chromium uses classic scrollbars",
    )
    await page.goto(new URL("/?review=funded&lang=en", review).href)
    const background = () =>
      page.locator(".site-header .bar").evaluate((bar) => bar.getBoundingClientRect().toJSON())
    const draw = page.locator("#m-action button")
    await expect(draw).toBeEnabled()
    const before = await background()
    expect(
      await page.evaluate(
        () => innerWidth - document.documentElement.getBoundingClientRect().width,
      ),
    ).toBeGreaterThan(0)
    await draw.click()
    await page.getByRole("button", { name: "Approve once", exact: true }).click()
    await expect(opening(page)).toBeVisible()
    const id = (await opening(page).getAttribute("data-opening-id"))!
    const during = await background()
    const endpoint = page.evaluate(
      () =>
        new Promise<DOMRect>((resolve) => {
          const observer = new MutationObserver(() => {
            const flight = document.querySelector<HTMLImageElement>(".pack-result-handoff img")
            if (!flight) return
            observer.disconnect()
            void Promise.all(flight.getAnimations().map((animation) => animation.finished)).then(
              () => {
                resolve(flight.getBoundingClientRect().toJSON())
              },
            )
          })
          observer.observe(document.body, { childList: true, subtree: true })
        }),
    )
    // The pack takes no input until it has arrived.
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await packButton(page).press("Enter")
    const flight = await endpoint
    await expect(resultDialog(page).getByRole("heading")).toBeFocused()
    const target = await result(page)
      .getByRole("img")
      .evaluate((img) => img.getBoundingClientRect().toJSON())
    const atResult = await background()
    await proof(page, id, "scarce")
    await page.keyboard.press("Escape")
    await expect(draw).toBeFocused()
    const after = await background()

    expect.soft(during).toEqual(before)
    expect.soft(atResult).toEqual(before)
    expect.soft(after).toEqual(before)
    for (const edge of ["left", "top", "right", "bottom"] as const)
      expect
        .soft(Math.abs(flight[edge] - target[edge]), `${edge} edge of the flying image`)
        .toBeLessThan(0.05)
  })

  test("uses the real card only after the slow winning image decodes", async ({ page }) => {
    const { id, deliver, releaseArt } = await visitBeforeResult(page)
    try {
      await packButton(page).press("Enter")
      await expect(opening(page)).toHaveAttribute("data-phase", "wait")
      await deliver()
      await expect(opening(page)).toHaveAttribute("data-phase", "wait")
      await expect(opening(page).getByRole("status")).toBeEmpty()
      await expect(result(page)).toHaveCount(0)
      await expect(opening(page).locator(".coin-pos img")).toHaveCount(0)
    } finally {
      releaseArt()
    }
    await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
    await expect(opening(page).locator(".coin-pos")).toHaveCSS("opacity", "1")
    await proof(page, id, "rare")
  })

  test("a result during the descent carries the light into the original Rare fanfare", async ({
    page,
  }) => {
    const audio = await watchAudio(page)
    const { id, deliver, releaseArt } = await visitBeforeResult(page)
    await recordingReady(page, audio)
    const light = opening(page).locator(".orb")
    await packButton(page).press("Enter")
    await expect(opening(page)).toHaveAttribute("data-phase", "wait")
    await expect
      .poll(() =>
        light.evaluate((orb) =>
          orb.getAnimations().some((animation) => animation.effect?.getTiming().duration === 900),
        ),
      )
      .toBe(true)
    const start = await light.evaluate((orb) => {
      const lowering = orb
        .getAnimations()
        .find((item) => item.effect?.getTiming().duration === 900)!
      const swarm = orb.querySelector<HTMLElement>(".orb-swell")!
      lowering.pause()
      lowering.currentTime = 450
      const pulse = swarm.getAnimations()[0]!
      pulse.pause()
      pulse.currentTime = 1200
      const before = {
        y: new DOMMatrix(getComputedStyle(orb).transform).f,
        size: new DOMMatrix(getComputedStyle(swarm).transform).a,
      }
      const records: { y?: number; size?: number; at?: number; start?: number } = {}
      Object.assign(window, { revealHandoff: records })
      // A busy runner fires timers late, so the reveal is timed by when the timer that starts it was due.
      let due: number | undefined
      const setTimer = window.setTimeout.bind(window)
      window.setTimeout = ((run: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
        const at = performance.now() + delay
        return setTimer(() => {
          due = at
          run(...args)
        }, delay)
      }) as typeof window.setTimeout
      const dialog = orb.closest("dialog")!
      const firstTransform = (motion: Animation) =>
        (motion.effect as KeyframeEffect).getKeyframes()[0]?.transform
      const observer = new MutationObserver(() => {
        if (dialog.dataset.tier === "rare" && records.start === undefined) {
          const movement = orb.getAnimations().find((motion) => firstTransform(motion))
          const growth = swarm.getAnimations().find((motion) => firstTransform(motion))
          if (movement && growth && typeof growth.startTime === "number") {
            records.y = new DOMMatrix(String(firstTransform(movement))).f
            records.size = new DOMMatrix(String(firstTransform(growth))).a
            records.start = growth.startTime
          }
        }
        if (dialog.dataset.phase === "reveal") {
          records.at = due
          observer.disconnect()
        }
      })
      observer.observe(dialog, { attributeFilter: ["data-phase", "data-tier"] })
      return before
    })
    expect(reveals((await audio.read()).sources)).toHaveLength(0)
    await deliver()
    await expect(opening(page)).toHaveAttribute("data-phase", "wait")
    releaseArt()
    await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
    const handoff = await page.evaluate(
      () =>
        Reflect.get(window, "revealHandoff") as {
          y: number
          size: number
          start: number
          at: number
        },
    )
    expect(handoff.y).toBeCloseTo(start.y, 1)
    expect(handoff.size).toBeCloseTo(start.size, 2)
    expect(Math.abs(handoff.at - handoff.start - fanfares.rare.hits[0])).toBeLessThan(20)
    await expect.poll(async () => reveals((await audio.read()).sources).length).toBe(1)
    const [sound] = reveals((await audio.read()).sources)
    // The file is 50 ms longer than the table, and WebKit can also count the AAC frame that comes before the sound.
    const length = (fanfares.rare.end + soundTail) / 1_000
    expect(sound!.duration).toBeGreaterThan(length - 0.01)
    expect(sound!.duration).toBeLessThan(length + 0.1)
    await proof(page, id, "rare")
  })

  test("Skip keeps winning art that decodes within the existing budget", async ({ page }) => {
    const requested = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await page.route("**/laureate.webp", async (route) => {
      requested.resolve()
      await release.promise
      await route.continue()
    })
    const id = await visit(page, "pack-rare")
    try {
      await requested.promise
      await modal(page).getByRole("button", { name: "Skip" }).click()
      await page.waitForTimeout(750)
    } finally {
      release.resolve()
    }
    await proof(page, id, "rare")
  })

  test("opening after the idle art budget still shows art that finished loading", async ({
    page,
  }) => {
    const requested = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await page.route("**/laureate.webp", async (route) => {
      requested.resolve()
      await release.promise
      await route.continue()
    })
    const id = await visit(page, "pack-rare")
    try {
      await requested.promise
      await page.waitForTimeout(4200)
      const response = page.waitForResponse((response) => response.url().endsWith("/laureate.webp"))
      release.resolve()
      await (await response).finished()
      await packButton(page).press("Enter")
    } finally {
      release.resolve()
    }
    await proof(page, id, "rare")
  })

  for (const action of ["Skip", "Escape", "Open"]) {
    test(`${action} reaches the same Rare result and Proof when only the winning image stalls`, async ({
      page,
    }) => {
      const requested = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      await page.route("**/laureate.webp", async (route) => {
        requested.resolve()
        await release.promise
        await route.abort()
      })
      const id = await visit(page, "pack-rare")
      try {
        await requested.promise
        // The image request follows the confirmed outcome. Leave it outstanding past 12 seconds.
        const held = page.waitForTimeout(12_100)
        if (action !== "Open") await held
        if (action === "Escape") await page.keyboard.press(action)
        else if (action === "Open") await packButton(page).press("Enter")
        else await modal(page).getByRole("button", { name: action, exact: true }).click()
        await expect(resultDialog(page).getByRole("heading")).toBeFocused({ timeout: 7000 })
        await proof(page, id, "rare", false)
        await held
      } finally {
        release.resolve()
      }
    })
  }

  test("broken art falls through to the same Proof", async ({ page }) => {
    await page.route("**/laureate.webp", (route) =>
      route.fulfill({ status: 200, contentType: "image/webp", body: "broken" }),
    )
    const id = await visit(page, "pack-rare")
    await modal(page).getByRole("button", { name: "Skip" }).click()
    await proof(page, id, "rare", false)
  })

  for (const broken of ["the copy for the show", "the picture of the result"])
    test(`the result keeps its coin when only ${broken} cannot be read`, async ({ page }) => {
      await page.addInitScript((copyFails) => {
        // Both come from one address, so a failed request would break them together.
        const cloneNode = Reflect.get(Node.prototype, "cloneNode") as Node["cloneNode"]
        HTMLImageElement.prototype.cloneNode = function (deep) {
          const copy = cloneNode.call(this, deep) as HTMLImageElement
          if (this.src.endsWith("/inventory/images/laureate.webp")) {
            ;(copyFails ? copy : this).src = "data:image/webp,broken"
            Object.assign(window, { pictureBroken: true })
          }
          return copy
        }
      }, broken === "the copy for the show")
      const id = await visit(page, "pack-rare")
      await packButton(page).press("Enter")
      await proof(page, id, "rare")
      expect(await page.evaluate(() => "pictureBroken" in window)).toBe(true)
      const coin = result(page).getByRole("img")
      await expect(coin).toHaveCount(1)
      await expect(coin).not.toHaveJSProperty("naturalWidth", 0)
    })

  for (const reducedMotion of ["no-preference", "reduce"] as const)
    test(`the coin shows after a preload of its picture failed, with motion ${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion })
      // The page can read the picture ahead by itself too, before or after the preload below.
      let offline = true
      await page.route("**/inventory/images/laureate.webp", (route) =>
        offline ? route.abort() : route.continue(),
      )
      const id = await visit(page, "pack-rare&result=held")
      // The page of a coin asks for its picture like this, and the first page reads that page ahead.
      // Chrome gives the failure to the next picture of the same address, without a request.
      await page.evaluate(async () => {
        const link = document.createElement("link")
        Object.assign(link, { rel: "preload", as: "image" })
        link.imageSrcset =
          "/images/coins/laureate-320.webp 1w, /inventory/images/laureate.webp 600w"
        link.imageSizes = "600px"
        const failed = new Promise((resolve) => link.addEventListener("error", resolve))
        document.head.append(link)
        await failed
        // With reduced motion the coin of the show is there for a moment only.
        new MutationObserver(() => {
          if (document.querySelector(".coin-spin img")) Object.assign(window, { coinShown: true })
        }).observe(document.body, { subtree: true, childList: true })
      })
      offline = false
      await page.evaluate(() =>
        document.dispatchEvent(new CustomEvent("purchase-preview", { detail: { deliver: true } })),
      )
      await packButton(page).press("Enter")
      await proof(page, id, "rare")
      expect(await page.evaluate(() => "coinShown" in window)).toBe(true)
      const coin = result(page).getByRole("img")
      await expect(coin).toHaveCount(1)
      await expect(coin).not.toHaveJSProperty("naturalWidth", 0)
      await expect(coin).toHaveAttribute("alt", /illustrative photo of a fictional coin$/)
      await expect(coin).toHaveAttribute("width", "320")
      await expect(coin).toHaveAttribute("height", "320")
    })

  for (const [action, delay] of [
    ["Skip", 700],
    ["Escape", 700],
    ["Skip", 3000],
    ["Escape", 3000],
    ["Skip", 6000],
    ["Escape", 6000],
  ] as const) {
    test(`${action} keeps the same Rare draw with both art URLs held for ${delay}ms`, async ({
      page,
    }) => {
      await pauseClockBeforeNavigation(page)
      const resultArt = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const requested = new Set<string>()
      await page.route(rareArt, async (route) => {
        const path = new URL(route.request().url()).pathname
        requested.add(path)
        if (path.startsWith("/inventory/")) resultArt.resolve()
        await release.promise
        await route.continue()
      })
      const id = await visit(page, "pack-rare")
      try {
        // The result is known when the pack opens, and the detached winning image starts its decode budget then.
        await resultArt.promise
        expect([...requested].sort()).toEqual([
          "/images/coins/laureate-320.webp",
          "/inventory/images/laureate.webp",
        ])
        // Start the 700 ms case after the image has been held for 500 ms, leaving 200 ms after input.
        if (delay === 700) await page.clock.runFor(500)
        if (action === "Escape") await page.keyboard.press(action)
        else await modal(page).getByRole("button", { name: action }).click()
        await expect(opening(page)).toHaveAttribute("data-phase", "skip")
        const status = opening(page).getByRole("status")
        if (delay === 700) {
          await page.clock.runFor(200)
          await expect(status).toBeEmpty()
          release.resolve()
          await proof(page, id, "rare")
        } else {
          await page.clock.runFor(349)
          await expect(status).toBeEmpty()
          await page.clock.runFor(1)
          await expect(opening(page)).toHaveAttribute("data-phase", "wait")
          await expect(status).toBeEmpty()
          await expect(opening(page)).not.toHaveAttribute("data-tier")
          await expect(opening(page).locator(".orb")).toHaveCSS("opacity", "1")
          await expect(opening(page).locator(".orb-white")).toHaveCSS("opacity", "1")
          await expect(opening(page).locator(".wait-motes")).toBeVisible()
          if (delay === 3000) {
            await page.clock.runFor(delay - 350)
            release.resolve()
            await proof(page, id, "rare")
          } else {
            await page.clock.runFor(3999 - 350)
            await expect(status).toBeEmpty()
            await expect(result(page)).toHaveCount(0)
            await page.clock.runFor(1)
            await proof(page, id, "rare", false)
            await page.clock.runFor(delay - 4000)
            release.resolve()
            const card = result(page)
            await expect(card.getByRole("img")).toHaveAttribute("src", /\/laureate\.webp$/)
            await expect(
              card.getByText("Receipt", { exact: true }).locator("+ dd a"),
            ).toHaveAttribute("href", new RegExp(`/${id}(?:\\?|$)`))
          }
        }
      } finally {
        release.resolve()
      }
      await page.unrouteAll({ behavior: "wait" })
    })
  }

  for (const exit of ["dismissal", "wallet switch"] as const) {
    test(`Late art leaves the old result untouched after ${exit}`, async ({ page }) => {
      const release = Promise.withResolvers<void>()
      await page.route(rareArt, async (route) => {
        await release.promise
        await route.continue()
      })
      const id = await visit(page, "pack-rare")
      try {
        await page.keyboard.press("Escape")
        await proof(page, id, "rare", false)
        const old = await result(page).elementHandle()
        if (exit === "dismissal") await page.keyboard.press("Escape")
        else {
          await page.evaluate(() =>
            document.dispatchEvent(new Event("design-review:switch-wallet")),
          )
        }
        await expect(result(page)).toHaveCount(0)
        const response = page.waitForResponse((value) => value.url().endsWith("/laureate.webp"))
        release.resolve()
        await (await response).finished()
        await page.unrouteAll({ behavior: "wait" })
        await expect(result(page)).toHaveCount(0)
        await expect(opening(page)).toHaveCount(0)
        expect(await old.$$eval("img", (images) => images.length)).toBe(0)
      } finally {
        release.resolve()
      }
    })
  }

  for (const action of ["Open", "Skip"] as const)
    test(`${action} with reduce fades the pack where it is`, async ({ page, browserName }) => {
      await page.emulateMedia({ reducedMotion: "reduce" })
      await visit(page, "pack-rare")
      await expect(opening(page)).toHaveAttribute("data-phase", "idle")
      // Every frame until the pack is gone: where its visible pieces are, and how strong the pack is.
      await page.evaluate(() => {
        const pack = document.querySelector("dialog.pack-opening .scene")!
        const strength = (element: Element) => {
          let value = 1
          for (let e: Element | null = element; e?.closest(".pack-opening"); e = e.parentElement)
            value *= Number(getComputedStyle(e).opacity)
          return value
        }
        const seen = {
          lefts: {} as Record<string, number[]>,
          lights: {} as Record<string, number>,
          coins: [] as { at: number; pack: number; coin: number }[],
        }
        const dialog = pack.closest("dialog")!
        Object.assign(window, { seen })
        const look = () => {
          if (!pack.isConnected) return
          for (const piece of [".body", ".rest", ".flap"]) {
            const element = pack.querySelector(piece)!
            if (strength(element) > 0.01)
              (seen.lefts[piece] ??= []).push(element.getBoundingClientRect().left)
          }
          for (const light of [".orb", ".flash", ".pillar", ".amb", ".leak", ".halo", ".rays"])
            seen.lights[light] = Math.max(
              seen.lights[light] ?? 0,
              strength(dialog.querySelector(light)!),
            )
          seen.coins.push({
            at: performance.now(),
            pack: strength(pack.querySelector(".body")!),
            coin: strength(dialog.querySelector(".coin-pos")!),
          })
          requestAnimationFrame(look)
        }
        look()
      })
      // What the press starts on the pack, read at once: a slow runner may paint no frame of a short fade.
      const control =
        action === "Open"
          ? packButton(page)
          : modal(page).getByRole("button", { name: action, exact: true })
      const fades = await control.evaluate((button: HTMLElement) => {
        const scene = document.querySelector("dialog.pack-opening .scene")!
        button.click()
        return scene.getAnimations().map(({ effect }) => {
          const { duration } = effect!.getTiming()
          const frames = (effect as KeyframeEffect).getKeyframes()
          return { duration, opacity: frames.map(({ opacity }) => Number(opacity)) }
        })
      })
      await expect(result(page)).toBeVisible()
      const { lefts, lights, coins } = await page.evaluate(
        () =>
          (
            window as unknown as {
              seen: {
                lefts: Record<string, number[]>
                lights: Record<string, number>
                coins: { at: number; pack: number; coin: number }[]
              }
            }
          ).seen,
      )
      const travel = (piece: string) =>
        lefts[piece] ? Math.max(...lefts[piece]) - Math.min(...lefts[piece]) : null
      expect(travel(".body")).toBeLessThan(0.5)
      expect(travel(".rest")).toBeLessThan(0.5)
      expect(travel(".flap"), "the torn strip never shows").toBeNull()
      expect(fades).toEqual([{ duration: 180, opacity: [1, 0] }])
      expect(Math.max(...Object.values(lights)), JSON.stringify(lights)).toBeLessThan(0.01)
      // WebKit on a slow runner paints too few frames to time the rest.
      if (browserName === "webkit") return
      // The coin follows the pack: the frames between them show nothing for a moment at most.
      const empty = coins.filter(({ pack, coin }) => pack < 0.05 && coin < 0.05)
      const shown = coins.findIndex(({ coin }) => coin >= 0.05)
      expect(shown).toBeGreaterThan(0)
      const gap = empty.filter(({ at }) => at < coins[shown]!.at)
      expect(gap.length ? gap.at(-1)!.at - gap[0]!.at : 0).toBeLessThan(200)
    })

  test("Skip with no-preference keeps its motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" })
    await visit(page, "pack-rare")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await modal(page)
      .getByRole("button", { name: "Skip", exact: true })
      .evaluate((button: HTMLElement) => button.click())
    await expect(result(page)).toBeVisible()
  })

  test("Open with no-preference keeps its motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" })
    await visit(page, "pack-rare")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const rare = fanfares.rare
    const durations = { ".pillar": 240, ".orb": 320, ".rays": rare.end - rare.hits[0] }
    type Light = ".flash" | keyof typeof durations
    type Appearance = { opacity: number; visible: boolean; displayed: boolean }
    type Motion = {
      duration: number
      opacity: number[]
      started: boolean
      finished: boolean
      appearance?: Appearance
    }

    // A slow runner can miss the entire flash or pillar. Watch each effect when it starts.
    await opening(page).evaluate((dialog, durations) => {
      const selectors: Light[] = [".flash", ".pillar", ".orb", ".rays"]
      const targets = new Map(
        selectors.map((selector) => [dialog.querySelector(selector)!, selector]),
      )
      const motions: Record<Light, Motion[]> = {
        ".flash": [],
        ".pillar": [],
        ".orb": [],
        ".rays": [],
      }
      Object.assign(window, { openingLightMotions: motions })
      const startTime = Object.getOwnPropertyDescriptor(Animation.prototype, "startTime")!
      function readAppearance(animation: Animation, target: Element, time: number): Appearance {
        const startedAt = animation.startTime!
        // Sample the real effect and its CSS in the same turn, then restore its place on the timeline.
        try {
          animation.currentTime = time
          let opacity = 1
          let displayed = dialog.contains(target)
          for (
            let node: Element | null = target;
            node && dialog.contains(node);
            node = node.parentElement
          ) {
            const style = getComputedStyle(node)
            opacity *= Number(style.opacity)
            displayed = displayed && style.display !== "none"
          }
          return {
            opacity,
            displayed,
            visible: getComputedStyle(target).visibility === "visible",
          }
        } finally {
          startTime.set!.call(animation, startedAt)
        }
      }

      const record = (animation: Animation) => {
        const effect = animation.effect as KeyframeEffect | null
        const target = effect?.target
        const light = target && targets.get(target)
        if (!light) return
        const frames = effect.getKeyframes().filter((frame) => frame.opacity !== undefined)
        const opacity = frames.map((frame) => Number(frame.opacity))
        if (opacity.length === 0) return // The rays have a separate scale animation.

        const timing = effect.getTiming()
        const duration = Number(timing.duration)
        const motion: Motion = {
          duration,
          opacity,
          started: false,
          finished: false,
        }
        motions[light].push(motion)
        void animation.ready.then(
          () => {
            motion.started = animation.startTime !== null
            if (!motion.started || light === ".flash" || duration !== durations[light]) return

            const peak = frames[opacity.indexOf(Math.max(...opacity))]!
            // Stay inside the active interval so a seek cannot finish the animation.
            const time =
              (timing.delay ?? 0) + Math.min(duration * peak.computedOffset, duration - 0.001)
            const sample = () => {
              motion.appearance = readAppearance(animation, target, time)
            }
            // The rays are scheduled ahead of the reveal, whose phase can affect their CSS.
            if (light === ".rays" && dialog.getAttribute("data-phase") !== "reveal") {
              const observer = new MutationObserver(() => {
                if (dialog.getAttribute("data-phase") !== "reveal") return
                observer.disconnect()
                sample()
              })
              observer.observe(dialog, { attributeFilter: ["data-phase"] })
            } else sample()
          },
          () => {}, // A cancelled effect stays unfinished.
        )
        void animation.finished.then(
          () => {
            motion.finished = true
          },
          () => {},
        )
      }

      for (const element of targets.keys()) {
        const animate = element.animate.bind(element)
        element.animate = (frames, options) => {
          const animation = animate(frames, options)
          record(animation)
          return animation
        }
      }
      // The reveal prepares its effects in advance and launches them by setting startTime.
      Object.defineProperty(Animation.prototype, "startTime", {
        ...startTime,
        set(this: Animation, time: number | null) {
          startTime.set!.call(this, time)
          if (time !== null) record(this)
        },
      })
    }, durations)

    await packButton(page).evaluate((button: HTMLElement) => button.click())
    await expect(result(page)).toBeVisible()
    await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
    const motions = await page.evaluate(
      () => Reflect.get(window, "openingLightMotions") as Record<Light, Motion[]>,
    )

    expect(motions[".flash"]).toEqual([
      { duration: 120, opacity: [0, 0.85, 0], started: true, finished: true },
    ])
    for (const light of [".pillar", ".orb", ".rays"] as const) {
      const duration = durations[light]
      const motion = motions[light].find((motion) => motion.duration === duration)
      expect(motion, `${light} starts and finishes its ${duration} ms effect`).toEqual(
        expect.objectContaining({ started: true, finished: true }),
      )
      expect(Math.max(...motion!.opacity), `${light} peak opacity`).toBeGreaterThan(0.2)
      expect(Math.min(...motion!.opacity), `${light} fades in or out`).toBeLessThan(0.2)
      expect(motion!.appearance?.opacity, `${light} computed peak opacity`).toBeGreaterThan(0.2)
      expect(motion!.appearance?.visible, `${light} has visible visibility`).toBe(true)
      expect(motion!.appearance?.displayed, `${light} and its parents are displayed`).toBe(true)
    }
  })

  test("the torn strip moves across the pack", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" })
    // A slow runner may paint no frame of the 700 ms tear, so the clock stops at two moments of it.
    await pauseClockBeforeNavigation(page)
    await visit(page, "pack-rare")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const strip = () =>
      opening(page)
        .locator(".flap")
        .evaluate((node) => {
          let opacity = 1
          for (let e: Element | null = node; e; e = e.parentElement)
            opacity *= Number(getComputedStyle(e).opacity)
          return { left: node.getBoundingClientRect().left, opacity }
        })
    await packButton(page).press("Enter")
    await page.clock.runFor(200)
    const early = await strip()
    await page.clock.runFor(480)
    const late = await strip()
    expect([early.opacity, late.opacity]).toEqual([1, 1])
    expect(late.left - early.left).toBeGreaterThan(100)
  })

  test("with reduced motion, waiting for art keeps the pack without lighting the orb", async ({
    page,
  }) => {
    const release = Promise.withResolvers<void>()
    await page.route(rareArt, async (route) => {
      await release.promise
      await route.continue()
    })
    await page.emulateMedia({ reducedMotion: "reduce" })
    try {
      await pauseClockBeforeNavigation(page)
      const id = await visit(page, "pack-rare")
      await page.keyboard.press("Enter")
      await page.clock.runFor(1)
      await expect(opening(page)).toHaveAttribute("data-phase", "wait")
      await expect(opening(page).getByRole("status")).toBeEmpty()
      await expect(opening(page).locator(".orb")).toHaveCSS("opacity", "0")
      await page.clock.runFor(1_000)
      await expect(opening(page)).toHaveAttribute("data-phase", "wait")
      await expect(opening(page).getByRole("status")).toBeEmpty()
      await expect(modal(page).getByRole("button", { name: "Close", exact: true })).toHaveCount(0)
      const pack = opening(page).locator(".scene")
      expect(await pack.evaluate((node) => Number(getComputedStyle(node).opacity))).toBeGreaterThan(
        0.7,
      )
      release.resolve()
      await proof(page, id, "rare")
    } finally {
      release.resolve()
    }
  })

  test("the reveal is set up behind the waiting pack without showing, and again after a resize", async ({
    page,
    browserName,
    isMobile,
  }) => {
    const id = await visit(page, "pack-grail")
    // Everything whose colours, size or words depend on the tier.
    const hidden = async () => {
      await expect(opening(page).locator(".tier-name")).toHaveText("Grail")
      await expect(opening(page).locator(".coin-spin img")).toHaveCount(1)
      for (const part of [".coin-pos", ".halo", ".rays", ".colours", ".blast", ".dim", ".orb"])
        await expect(opening(page).locator(part)).toHaveCSS("opacity", "0")
      // The name stands behind its closed window.
      const [window, name] = await Promise.all(
        [".name-window", ".tier-name"].map((part) =>
          opening(page)
            .locator(part)
            .evaluate((node) => node.getBoundingClientRect().toJSON() as DOMRect),
        ),
      )
      expect(window!.right).toBeLessThanOrEqual(name!.left + name!.width / 2 - window!.width / 2)
    }
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await hidden()
    await swipe(page, 0.5, isMobile && browserName === "chromium", async () => {
      await expect(opening(page)).toHaveAttribute("data-phase", "drag")
      await hidden()
    })
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const { width, height } = page.viewportSize()!
    await page.setViewportSize({ width: width - 20, height: height - 40 })
    await hidden()
    await tapPack(page, isMobile)
    await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
    await proof(page, id, "grail")
  })

  test("reduced motion turned off before the tear still draws the light of the reveal", async ({
    page,
    isMobile,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    const art = page.waitForResponse(/\/(?:images\/coins|inventory\/images)\/[^/]*nymph[^/]*\.webp/)
    const id = await visit(page, "pack-grail")
    await art
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await page.waitForLoadState("networkidle")
    await page.emulateMedia({ reducedMotion: "no-preference" })
    await expect(opening(page)).toHaveAttribute("data-rm", "0")
    await tapPack(page, isMobile)
    await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
    const drawn = await opening(page)
      .locator(".ray, .colours")
      .evaluateAll((canvases) =>
        (canvases as HTMLCanvasElement[]).map((canvas) =>
          canvas
            .getContext("2d")!
            .getImageData(0, 0, canvas.width, canvas.height)
            .data.some((value) => value > 0),
        ),
      )
    expect(drawn).toEqual([true, true, true])
    await proof(page, id, "grail")
  })

  test("a new page size keeps the light of the cut before the tear, and leaves it out after", async ({
    page,
    browserName,
    isMobile,
  }) => {
    const id = await visit(page, "pack-grail")
    const { width, height } = page.viewportSize()!
    // The new height shows before the page hears of it, so wait until the opening has laid itself out again.
    const resize = async (by: number) => {
      await page.evaluate((next) => {
        document.body.dataset.heard = ""
        window.addEventListener("resize", () => {
          if (innerHeight === next) document.body.dataset.heard = String(next)
        })
      }, height - by)
      await page.setViewportSize({ width, height: height - by })
      await expect(page.locator("body")).toHaveAttribute("data-heard", String(height - by))
    }
    const light = opening(page).locator(".amb")
    const strength = () => light.evaluate((node) => Number(getComputedStyle(node).opacity))
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await swipe(page, 0.5, isMobile && browserName === "chromium", async () => {
      // The cut follows the finger, so its light is still growing for a moment after the finger stops.
      await expect.poll(strength).toBeCloseTo(0.4, 2)
      const before = await strength()
      await resize(40)
      expect(await strength()).toBeCloseTo(before, 2)
    })
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await tapPack(page, isMobile)
    await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
    await expect(light).toHaveCSS("opacity", "0")
    await resize(80)
    await expect(light).toHaveCSS("opacity", "0")
    await proof(page, id, "grail")
  })

  test("the rising light goes to where the coin lands after the page changes its size", async ({
    page,
    isMobile,
  }) => {
    const id = await visit(page, "pack-grail")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await tapPack(page, isMobile)
    await expect(opening(page)).toHaveAttribute("data-phase", "core")
    const { width, height } = page.viewportSize()!
    const landing = () =>
      opening(page)
        .locator(".coin-pos")
        .evaluate((node) => (node as HTMLElement).offsetTop)
    const before = await landing()
    await page.setViewportSize({ width, height: height - 160 })
    await expect.poll(landing).toBeLessThan(before - 20)
    await expect
      .poll(async () => {
        const box = await opening(page)
          .locator(".orb")
          .evaluate((node) => node.getBoundingClientRect().toJSON() as DOMRect)
        return Math.abs(box.y + box.height / 2 - (await landing()))
      })
      .toBeLessThan(2)
    await proof(page, id, "grail")
  })

  test("a tear that comes while the reveal is being set up still shows all of it", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const made = { atPress: -1, atTear: -1, now: 0 }
      Object.assign(window, { made })
      window.KeyframeEffect = new Proxy(window.KeyframeEffect, {
        construct(target, args, self) {
          made.now++
          return Reflect.construct(target, args, self) as object
        },
      })
      const animate = Reflect.get(Element.prototype, "animate") as typeof Element.prototype.animate
      Element.prototype.animate = function (...args) {
        if (this.matches(".flash")) made.atTear = made.now
        return Reflect.apply(animate, this, args)
      }
      // The coin is the first thing that is put in place, and the moves come after it.
      new MutationObserver((_, observer) => {
        if (!document.querySelector("dialog.pack-opening .coin-spin img")) return
        observer.disconnect()
        made.atPress = made.now
        document.querySelector<HTMLButtonElement>("dialog.pack-opening .pack-control")!.click()
      }).observe(document, { childList: true, subtree: true })
    })
    const id = await visit(page, "pack-grail")
    await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
    await expect(opening(page).locator(".coin-pos")).toHaveCSS("opacity", "1")
    await expect(opening(page).locator(".rays")).not.toHaveCSS("opacity", "0")
    await expect(opening(page).locator(".tier-name")).toHaveText("Grail")
    const made = await page.evaluate(
      () => (window as unknown as { made: Record<"atPress" | "atTear" | "now", number> }).made,
    )
    // Nothing was set up during the tear, and the rest at its end.
    expect(made).toMatchObject({ atPress: 0, atTear: 0 })
    expect(made.now).toBeGreaterThan(20)
    await proof(page, id, "grail")
  })

  for (const action of ["Skip", "Escape"] as const)
    for (const moment of ["before the tear", "after the tear", "after the hit"] as const)
      test(`${action} ${moment} leaves nothing of the reveal behind`, async ({
        page,
        isMobile,
      }) => {
        const id = await visit(page, "pack-grail")
        await expect(opening(page)).toHaveAttribute("data-phase", "idle")
        await expect(opening(page).locator(".coin-spin img")).toHaveCount(1)
        if (moment !== "before the tear") {
          await tapPack(page, isMobile)
          await expect(opening(page)).toHaveAttribute(
            "data-phase",
            moment === "after the hit" ? "reveal" : "core",
          )
        }
        // The strongest that each light gets from the press on, until the pack's page is gone.
        await page.evaluate(() => {
          const dialog = document.querySelector("dialog.pack-opening")!
          const strongest: Record<string, number> = {}
          Object.assign(window, { strongest })
          const look = () => {
            if (!dialog.isConnected) return
            for (const part of [".halo", ".rays", ".colours", ".blast", ".dim"])
              strongest[part] = Math.max(
                strongest[part] ?? 0,
                Number(getComputedStyle(dialog.querySelector(part)!).opacity),
              )
            requestAnimationFrame(look)
          }
          dialog.addEventListener("keydown", look, { capture: true, once: true })
          dialog.querySelector(".pack-skip")!.addEventListener("click", look, {
            capture: true,
            once: true,
          })
        })
        if (action === "Escape") await page.keyboard.press("Escape")
        else await modal(page).getByRole("button", { name: "Skip" }).click()
        await proof(page, id, "grail")
        await expect(page.locator("dialog.pack-opening, .pack-result-handoff")).toHaveCount(0)
        await expect(result(page).getByRole("img")).toBeVisible()
        const left = await page.evaluate(() => ({
          strongest: (window as unknown as { strongest: Record<string, number> }).strongest,
          moving: document
            .getAnimations()
            .map(({ effect }) => (effect as KeyframeEffect).target)
            .filter((target) => target?.closest(".pack-opening")).length,
        }))
        expect(left.moving).toBe(0)
        if (moment === "before the tear")
          expect(left.strongest).toEqual({
            ".halo": 0,
            ".rays": 0,
            ".colours": 0,
            ".blast": 0,
            ".dim": 0,
          })
      })

  /**
   * Counts the pieces of the reveal that are set up, and the timers that end within a frame, as the setup's do. The sound
   * is off: its recording is taken apart with such timers too, whenever the network brings it.
   */
  async function watchSetup(page: Page) {
    await page.addInitScript(() => {
      localStorage.setItem("luster-pack-audio", "off")
      const setup = { moves: 0, timers: 0, resizes: 0 }
      Object.assign(window, { setup })
      window.addEventListener("resize", () => setup.resizes++)
      window.KeyframeEffect = new Proxy(window.KeyframeEffect, {
        construct(target, args, self) {
          setup.moves++
          return Reflect.construct(target, args, self) as object
        },
      })
      const set = window.setTimeout
      window.setTimeout = ((handler: TimerHandler, delay = 0, ...args: unknown[]) => {
        if (delay <= 16) setup.timers++
        return set(handler, delay, ...args)
      }) as typeof window.setTimeout
    })
    const read = () =>
      page.evaluate(
        () =>
          (window as unknown as { setup: Record<"moves" | "timers" | "resizes", number> }).setup,
      )
    const timersIn = async (ms: number) => {
      const { timers } = await read()
      await page.waitForTimeout(ms)
      return (await read()).timers - timers
    }
    /** All that can be set up now is: the number of moves made so far. */
    const settled = async () => {
      await expect.poll(async () => (await read()).moves).toBeGreaterThan(20)
      await expect.poll(() => timersIn(300)).toBe(0)
      return (await read()).moves
    }
    return { read, settled }
  }

  for (const reason of ["a finger", "reduced motion"] as const)
    test(`a setup held up by ${reason} waits without timers, then goes on to its end`, async ({
      page,
      browserName,
      isMobile,
    }) => {
      const setup = await watchSetup(page)
      const id = await visit(page, "pack-grail")
      await expect(opening(page)).toHaveAttribute("data-phase", "idle")
      const moves = await setup.settled()
      // A new page size asks for the whole setup again.
      const resizeWhileHeld = async (attribute: string, value: string) => {
        await expect(opening(page)).toHaveAttribute(attribute, value)
        const { timers, resizes } = await setup.read()
        const { width, height } = page.viewportSize()!
        await page.setViewportSize({ width, height: height - 40 })
        await expect.poll(async () => (await setup.read()).resizes).toBeGreaterThan(resizes)
        await page.waitForTimeout(500)
        expect(await setup.read()).toMatchObject({ moves, timers })
        await expect(opening(page)).toHaveAttribute(attribute, value)
      }
      if (reason === "a finger")
        await swipe(page, 0.5, isMobile && browserName === "chromium", () =>
          resizeWhileHeld("data-phase", "drag"),
        )
      else {
        await page.emulateMedia({ reducedMotion: "reduce" })
        await resizeWhileHeld("data-rm", "1")
        await page.emulateMedia({ reducedMotion: "no-preference" })
      }
      await expect(opening(page)).toHaveAttribute("data-phase", "idle")
      await expect.poll(async () => (await setup.read()).moves).toBe(moves * 2)
      await tapPack(page, isMobile)
      await expect(opening(page)).toHaveAttribute("data-phase", "reveal")
      await proof(page, id, "grail")
    })

  test("Skip gives up what is not set up yet", async ({ page }) => {
    const setup = await watchSetup(page)
    const id = await visit(page, "pack-grail")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    const moves = await setup.settled()
    const { timers } = await setup.read()
    await page.evaluate(() => {
      window.dispatchEvent(new Event("resize"))
      document.querySelector<HTMLButtonElement>("dialog.pack-opening .pack-skip")!.click()
    })
    await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
    const after = await setup.read()
    expect(after.timers - timers).toBeLessThan(5)
    expect(after.moves).toBe(moves)
    await proof(page, id, "grail")
  })

  test("closing the wait while the reveal is being drawn gives up the rest of it", async ({
    page,
  }) => {
    // An opening that ends without a result has nothing to set up. Close is the one way to end it with some left: the
    // coin arrives in a long wait, and its picture is still on the way.
    await page.addInitScript(() => localStorage.setItem("luster-pack-audio", "off"))
    await page.clock.install()
    const { deliver, releaseArt } = await visitBeforeResult(page)
    const drawn = opening(page).locator("canvas:is(.ray, .colours)[width]")
    const timers = () =>
      page.evaluate(() => (window as unknown as { short: number[] }).short.length)
    try {
      await packButton(page).press("Enter")
      await expect(opening(page)).toHaveAttribute("data-phase", "wait")
      await page.clock.fastForward(10_000)
      const close = opening(page).getByRole("button", { name: "Close", exact: true })
      await expect(close).toBeVisible()
      // From here time moves only when the test says so, and stops between two pieces of the setup.
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)
      await opening(page).evaluate((dialog) => {
        const short: number[] = []
        Object.assign(window, { short })
        const set = window.setTimeout
        window.setTimeout = ((handler: TimerHandler, delay = 0, ...args: unknown[]) => {
          if (delay <= 16) short.push(delay)
          return set(handler, delay, ...args)
        }) as typeof window.setTimeout
        // Holds the fade, or its end would stop the setup by itself.
        new MutationObserver(() => {
          if (dialog.dataset.phase === "error")
            for (const fade of dialog.getAnimations()) fade.pause()
        }).observe(dialog, { attributeFilter: ["data-phase"] })
      })
      const delivered = deliver()
      // The page reads the purchase every 2.5 seconds.
      await page.clock.fastForward(2_500)
      await delivered
      await expect(drawn).toHaveCount(0)
      await expect.poll(timers).toBeGreaterThanOrEqual(1)
      await page.clock.runFor(1)
      // One piece is drawn, and the timer of the next one is set.
      await expect(drawn).toHaveCount(1)
      expect(await timers()).toBeGreaterThanOrEqual(2)

      await close.click()
      await expect(opening(page)).toHaveAttribute("data-phase", "error")
      const before = await timers()
      await page.clock.runFor(1_000)
      await expect(opening(page)).toHaveAttribute("data-phase", "error")
      await expect(drawn).toHaveCount(1)
      expect(await timers()).toBe(before)

      await opening(page).evaluate((dialog) => {
        for (const fade of dialog.getAnimations()) fade.finish()
      })
      await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
      await expect(page.getByRole("button", { name: "See it" })).toBeVisible()
    } finally {
      releaseArt()
    }
  })

  test("a result that arrives while a failed opening fades sets nothing up", async ({ page }) => {
    await page.clock.install()
    const { deliver, releaseArt } = await visitBeforeResult(page, "result-unknown")
    try {
      await packButton(page).press("Enter")
      await expect(opening(page)).toHaveAttribute("data-phase", "wait")
      // Holds the fade, so that the result arrives in the middle of it on any machine.
      await opening(page).evaluate((dialog) => {
        new MutationObserver(() => {
          if (dialog.dataset.phase === "error")
            for (const fade of dialog.getAnimations()) fade.pause()
        }).observe(dialog, { attributeFilter: ["data-phase"] })
      })
      // The page cannot read this purchase, so the wait ends after ten seconds.
      await page.clock.fastForward(10_000)
      await expect(opening(page)).toHaveAttribute("data-phase", "error")
      await deliver()
      await page.waitForTimeout(300)
      await expect(opening(page)).toHaveAttribute("data-phase", "error")
      await expect(opening(page).locator("canvas:is(.ray, .colours)[width]")).toHaveCount(0)
      await opening(page).evaluate((dialog) => {
        for (const fade of dialog.getAnimations()) fade.finish()
      })
      await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
    } finally {
      releaseArt()
    }
  })

  test("choosing reduced motion after the reveal was set up keeps all of it out of sight", async ({
    page,
    isMobile,
  }) => {
    const id = await visit(page, "pack-grail")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await expect(opening(page).locator(".tier-name")).toHaveText("Grail")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await expect(opening(page)).toHaveAttribute("data-rm", "1")
    for (const part of [".glowset", ".blast", ".dim", ".fx", ".tier-name"])
      await expect(opening(page).locator(part)).toBeHidden()
    await expect(opening(page).locator(".coin-pos")).toHaveCSS("opacity", "0")
    await tapPack(page, isMobile)
    await proof(page, id, "grail")
    await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
  })

  test("with reduced motion nothing of the reveal is set up", async ({ page, isMobile }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    const art = page.waitForResponse(/\/(?:images\/coins|inventory\/images)\/[^/]*nymph[^/]*\.webp/)
    const id = await visit(page, "pack-grail")
    await art
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await page.waitForLoadState("networkidle")
    await expect(opening(page)).not.toHaveAttribute("data-tier")
    await expect(opening(page).locator(".coin-spin img")).toHaveCount(0)
    await expect(opening(page).locator(".name-text")).toBeEmpty()
    await tapPack(page, isMobile)
    await proof(page, id, "grail")
  })

  test("with reduced motion the cut follows the finger, and leaves with it", async ({
    page,
    browserName,
    isMobile,
  }) => {
    test.skip(isMobile && browserName !== "chromium", "Uses Chromium's native touch driver")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await visit(page, "pack-rare")
    const pack = opening(page)
    await expect(pack).toHaveAttribute("data-phase", "idle")
    const cut = () =>
      pack.locator(".rest").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).e)
    await swipe(page, 0.4, isMobile, async () => {
      expect(await cut()).toBeGreaterThan(50)
      await expect(pack.locator(".flap")).toHaveCSS("opacity", "0")
    })
    await expect(pack).toHaveAttribute("data-phase", "idle")
    expect(await cut()).toBe(0)
  })

  test("changing reduced motion during an opening keeps one draw and skips sound", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "AudioContext", {
        value: class {
          constructor() {
            document.body.dataset.playedSound = "true"
          }
        },
      })
      Object.defineProperty(navigator, "vibrate", {
        value: (pattern: number | number[]) => {
          if (pattern !== 0) document.body.dataset.vibrated = "true"
        },
      })
    })
    // The opening ends only with the winning image or its deadline. Holding both keeps it on screen for the changes.
    await pauseClockBeforeNavigation(page)
    const requested = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await page.route("**/inventory/images/nymph.webp", async (route) => {
      requested.resolve()
      await release.promise
      await route.continue()
    })
    await page.emulateMedia({ reducedMotion: "reduce" })
    const id = await visit(page, "pack-grail")
    try {
      await requested.promise
      await page.keyboard.press("Enter")
      await expect(opening(page)).toHaveAttribute("data-phase", "skip")
      await page.emulateMedia({ reducedMotion: "no-preference" })
      await page.clock.runFor(250)
      await page.emulateMedia({ reducedMotion: "reduce" })
      // Without motion the pack waits for the art where it is.
      await expect(opening(page)).toHaveAttribute("data-phase", "wait")
      const pack = opening(page).locator(".scene")
      expect(await pack.evaluate((node) => Number(getComputedStyle(node).opacity))).toBeGreaterThan(
        0.7,
      )
      await expect(opening(page)).toHaveAttribute("data-opening-id", id)
    } finally {
      release.resolve()
    }
    await proof(page, id, "grail")
    await expect(page.locator("body")).not.toHaveAttribute("data-played-sound", "true")
    await expect(page.locator("body")).not.toHaveAttribute("data-vibrated", "true")
  })

  test("navigation during an opening cannot reveal a stale coin", async ({ page }) => {
    await page.goto(new URL("/profile?lang=en", review).href)
    const id = await visit(page, "pack-grail")
    await expect(modal(page).getByRole("button", { name: "Open the pack" })).toBeFocused()
    await page.keyboard.down("Space")
    await modal(page).getByRole("button", { name: "Skip" }).click()
    await page.keyboard.up("Space")
    await page.goBack()
    await expect(opening(page)).toBeVisible()
    await expect(opening(page)).toHaveAttribute("data-opening-id", id)
    await page.goBack()
    await expect(page).toHaveURL(/\/profile\?lang=en$/)
    await expect(opening(page)).toHaveCount(0)
    await expect(result(page)).toHaveCount(0)
  })

  // If this breaks, a swipe beside the pack goes to the browser, which can take it as Back and leave the opening.
  test("the browser takes no finger that is dragged across the page while the pack is open", async ({
    page,
    browserName,
    isMobile,
  }) => {
    test.skip(browserName !== "chromium" || !isMobile, "Uses Chromium's native touch driver")
    const id = await visit(page, "pack-common")
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    // A browser that starts its own pan or swipe ends the page's pointer with this event.
    await page.evaluate(() => {
      const taken: number[] = []
      Object.assign(window, { takenFingers: taken })
      document.addEventListener("pointercancel", (event) => taken.push(event.clientX), true)
    })
    const scene = (await opening(page).locator(".scene").boundingBox())!
    const url = page.url()
    const client = await page.context().newCDPSession(page)
    // Leftwards first: a drag that starts beside the pack leaves it closed.
    for (const [from, to] of [
      [388, 2],
      [2, 388],
    ] as const)
      for (const y of [scene.y + scene.height * 0.1, scene.y - 30, scene.y + scene.height + 60]) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: from, y }],
        })
        for (let i = 1; i <= 12; i++)
          await client.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: from + ((to - from) * i) / 12, y }],
          })
        await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      }
    await client.detach()
    expect(await page.evaluate(() => Reflect.get(window, "takenFingers"))).toEqual([])
    expect(page.url()).toBe(url)
    await expect(opening(page)).toHaveAttribute("data-phase", "idle")
    await swipe(page, 0.92, true)
    await proof(page, id, "common")
  })

  for (const [surface, height] of [
    ["pack body", 0.75],
    ["tear surface", 0.25],
  ] as const) {
    test(`pinching on the ${surface} zooms without opening the pack`, async ({
      page,
      browserName,
      isMobile,
    }) => {
      test.skip(browserName !== "chromium" || !isMobile, "Uses Chromium's native touch driver")
      const id = await visit(page, "pack-common")
      await expect(opening(page)).toHaveAttribute("data-phase", "idle")
      const scene = (await opening(page).locator(".scene").boundingBox())!
      const center = scene.x + scene.width / 2
      const y = scene.y + scene.height * height
      const scale = () => page.evaluate(() => window.visualViewport!.scale)
      const originalScale = await scale()
      const url = page.url()
      const client = await page.context().newCDPSession(page)
      const fingers = (distance: number) => [
        { id: 0, x: center - distance, y },
        { id: 1, x: center + distance, y },
      ]
      const pinch = async (from: number, to: number) => {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: fingers(from),
        })
        for (let step = 1; step <= 12; step++)
          await client.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: fingers(from + ((to - from) * step) / 12),
          })
        await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      }
      try {
        await pinch(24, 80)
        await expect.poll(scale, { timeout: 3_000 }).toBeGreaterThan(originalScale + 0.1)
        await expect(opening(page)).toHaveAttribute("data-phase", "idle")
        await pinch(80, 8)
        await expect.poll(scale, { timeout: 3_000 }).toBeCloseTo(originalScale)
        await expect(opening(page)).toHaveAttribute("data-phase", "idle")
        await expect(opening(page)).toHaveAttribute("data-opening-id", id)
        expect(page.url()).toBe(url)
      } finally {
        await client.detach()
      }
    })
  }

  for (const surface of ["on the pack", "outside the pack"] as const) {
    test(`pinching after a partial tear with the second finger ${surface} reseals the same pack`, async ({
      page,
      browserName,
      isMobile,
    }) => {
      test.skip(browserName !== "chromium" || !isMobile, "Uses Chromium's native touch driver")
      await page.setViewportSize({ width: 390, height: 664 })
      const id = await visit(page, "pack-common")
      const dialog = opening(page)
      await expect(dialog).toHaveAttribute("data-phase", "idle")
      const scene = (await dialog.locator(".scene").boundingBox())!
      const y = scene.y + scene.height * 0.1
      const start = Math.round(scene.x + 8)
      const partial = Math.round(start + scene.width * 0.55)
      const second = surface === "on the pack" ? partial - 60 : Math.round(scene.x - 30)
      const left = surface === "on the pack" ? second - 70 : 5
      const url = page.url()
      const scale = () => page.evaluate(() => window.visualViewport!.scale)
      const originalScale = await scale()
      const client = await page.context().newCDPSession(page)
      const primary = (x: number) => ({ id: 0, x, y })
      const secondary = (x: number) => ({ id: 1, x, y })
      try {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [primary(start)],
        })
        for (let step = 1; step <= 10; step++) {
          await client.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [primary(start + ((partial - start) * step) / 10)],
          })
        }
        await expect(dialog).toHaveAttribute("data-phase", "drag")
        await client.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [primary(partial), secondary(second)],
        })
        for (let step = 1; step <= 12; step++) {
          await client.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [
              primary(partial + (50 * step) / 12),
              secondary(second + ((left - second) * step) / 12),
            ],
          })
        }
        await expect.poll(scale, { timeout: 3_000 }).toBeGreaterThan(originalScale + 0.1)
        // Hold past the flick window, so releasing can only open the pack by crossing the tear threshold.
        await page.waitForTimeout(210)
        if (surface === "outside the pack") {
          // Lift only the outside finger, then continue moving the first one past the opening threshold.
          await client.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [secondary(left)],
          })
          await client.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [primary(start + scene.width * 0.98)],
          })
          await expect(dialog).toHaveAttribute("data-phase", "idle", { timeout: 1_500 })
        }
        await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
        await expect(dialog).toHaveAttribute("data-phase", "idle", { timeout: 1_500 })
        await expect(dialog).toHaveAttribute("data-opening-id", id)
        await expect(result(page)).toHaveCount(0)
        expect(page.url()).toBe(url)
        if (surface === "outside the pack") {
          await client.send("Emulation.setPageScaleFactor", { pageScaleFactor: originalScale })
          await expect.poll(scale).toBeCloseTo(originalScale)
          await swipe(page, 0.92, true)
          await proof(page, id, "common")
        }
      } finally {
        await client.detach()
      }
    })
  }

  test("measurement returns the seal from a full touch drag and records only releases", async ({
    page,
    browserName,
    isMobile,
  }) => {
    test.skip(browserName !== "chromium" || !isMobile, "Uses Chromium's native touch driver")
    await visit(page, "pack-measure", "ja")
    const dialog = opening(page)
    const panel = page.getByRole("region", { name: "スワイプのフレーム計測" })
    const status = panel.getByRole("status")
    const expectDrag = async () => expect(dialog).toHaveAttribute("data-phase", "drag")
    await expect(dialog).toHaveAttribute("data-phase", "idle")
    await swipe(page, 1.05, true, expectDrag, 0.1, "touchCancel")
    await expect(dialog).toHaveAttribute("data-phase", "idle", { timeout: 1500 })
    await expect(status).toHaveText("0 / 3 回")
    for (const [i, ratio] of [0.95, 1.05, 0.95].entries()) {
      await expect(dialog).toHaveAttribute("data-phase", "idle")
      await swipe(page, ratio, true, expectDrag)
      await expect(dialog).toHaveAttribute("data-phase", "idle", { timeout: 1500 })
      await expect(status).toHaveText(`${String(i + 1)} / 3 回`)
    }
    await expect(dialog.locator(".rest")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)")
    await expect(result(page)).toHaveCount(0)
  })

  test("measurement keeps the available controls in the tab order and Escape closes the dialog", async ({
    page,
  }) => {
    await visit(page, "pack-measure", "ja")
    const dialog = opening(page)
    await expect(dialog.getByRole("button")).toHaveCount(1)
    await expect(dialog.getByText("最後まで引いても大丈夫です。", { exact: false })).toBeVisible()
    const model = dialog.getByRole("textbox", { name: "機種名" })
    await expect(dialog).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(dialog).toHaveAttribute("data-phase", "idle")
    await page.keyboard.press("Tab")
    await expect(dialog.locator(".sound")).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(model).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(dialog.locator(".sound")).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(page.locator("#m-action button")).toBeFocused()
    await expect(result(page)).toHaveCount(0)
  })

  for (const width of [390, 360]) {
    test(`measurement at ${String(width)}px copies the report after three swipes without scrolling`, async ({
      page,
      context,
      browserName,
      isMobile,
    }) => {
      test.skip(browserName !== "chromium" || (!isMobile && width === 360))
      if (isMobile) await page.setViewportSize({ width, height: width === 390 ? 844 : 700 })
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: new URL(review!).origin,
      })
      await visit(page, "pack-measure", "ja")
      const panel = page.getByRole("region", { name: "スワイプのフレーム計測" })
      await expect(panel.getByRole("status")).toHaveText("0 / 3 回")
      for (let i = 0; i < 3; i++) {
        await expect(opening(page)).toHaveAttribute("data-phase", "idle")
        await swipe(page, 0.4, isMobile)
        await expect(panel.getByRole("status")).toHaveText(`${String(i + 1)} / 3 回`)
      }
      await panel.getByRole("textbox", { name: "機種名" }).fill("E2E device label")
      const report = panel.getByRole("textbox", { name: "計測結果" })
      await expect(report).toHaveValue(/機種: E2E device label/)
      await expect(report).toHaveValue(/ブラウザ: .*\nOS: .*\nサンプル数: [1-9]\d*/)
      await expect(report).toHaveValue(/基準: .*Hz.*\n欠落フレーム: 推定 \d+/)
      const copy = panel.getByRole("button", { name: "コピー", exact: true })
      const bounds = await panel.boundingBox()
      const button = await copy.boundingBox()
      expect(bounds).not.toBeNull()
      expect(button).not.toBeNull()
      expect(await panel.evaluate((element) => element.scrollTop)).toBe(0)
      expect(button!.y + button!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height)
      if (isMobile)
        await page.touchscreen.tap(button!.x + button!.width / 2, button!.y + button!.height / 2)
      else await page.mouse.click(button!.x + button!.width / 2, button!.y + button!.height / 2)
      await expect(panel.getByRole("button", { name: "コピーしました" })).toBeVisible()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        await report.inputValue(),
      )
      await page.reload()
      await expect(panel.getByRole("textbox", { name: "機種名" })).toHaveValue("")
    })
  }
})
