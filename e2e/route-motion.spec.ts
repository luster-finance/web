// How a page arrives inside the document (LUS-115): only the new body moves, the header and the tabs stay.
// Each test records every frame from the action until the motion is over and judges what those frames show.
import { expect, test, type Page, type Request } from "@playwright/test"

import { installRecorder, record, type Frame, type Recorder, type Start } from "./motion-recorder"

type MenuPath = "/" | "/market" | "/profile"
const h1 = { "/": "Luster Coin Pack", "/market": "Market", "/profile": "Profile" } as const
const lists = { "/": ".market", "/market": ".market-catalog" } as const

async function press(page: Page, path: MenuPath, isMobile: boolean) {
  const link = page.locator(`#main-navigation a[data-locale-path="${path}"]`)
  const { x, y, width, height } = (await link.boundingBox())!
  if (isMobile) await page.touchscreen.tap(x + width / 2, y + height / 2)
  else await page.mouse.click(x + width / 2, y + height / 2)
}

// Opens a menu page and waits until the menu's warm-up has the other two pages' payloads, so a press answers from
// memory. The warm-up runs in idle time, which a slow runner reaches late.
async function open(page: Page, path: string) {
  await page.addInitScript(installRecorder)
  await page.addInitScript({ content: `window.onMotion = ${onMotion.toString()}` })
  const warmed = new Set<string>()
  const count = (request: Request) => {
    const url = new URL(request.url())
    if (url.searchParams.has("_rsc")) warmed.add(url.pathname)
  }
  page.on("requestfinished", count)
  await page.goto(path)
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await expect.poll(() => warmed.size).toBeGreaterThanOrEqual(2)
  page.off("requestfinished", count)
  await page.waitForLoadState("networkidle")
}

// The x offset of a computed transform, `none` or `matrix(a, b, c, d, x, y)`.
const translateX = (transform: string) =>
  transform === "none" ? 0 : Number(/matrix\(([^)]+)\)/.exec(transform)![1]!.split(",")[4])
// In the page: calls `act` as soon as a page motion runs (the body's fade or a View Transition) while the URL starts
// with `at`. It listens for the fade's start and polls with timers, so it does not depend on the runner painting a
// frame. Fails after five seconds with what the page showed.
function onMotion(at: string, act: () => void, fail: (reason: string) => void) {
  const content = document.getElementById("content")!
  const events = ["recorded-transition-ready", "animationstart", "luster-route"]
  const cleanup = () => {
    clearTimeout(timeout)
    for (const event of events) document.removeEventListener(event, check, true)
  }
  const check = (event?: Event) => {
    if (!location.pathname.startsWith(at)) return
    if (event?.type === "luster-route" && !(window as unknown as Recorder).motion.ready) return
    if (
      !(window as unknown as Recorder).motion.ready &&
      !content.getAnimations().some((animation) => animation.playState === "running")
    )
      return
    cleanup()
    act()
  }
  const timeout = setTimeout(() => {
    cleanup()
    fail(`no motion at ${at}: url ${location.pathname}`)
  }, 5000)
  for (const event of events) document.addEventListener(event, check, true)
  check()
}

type Watcher = { onMotion: typeof onMotion }

// Acts in the page while a motion runs: presses a tab, or goes back or forward. With `first`, the move whose motion
// is cut starts inside the same call, so the watch is in place before it.
const whileMoving = (
  page: Page,
  action: { press: MenuPath } | "back" | "forward",
  at = "/",
  first?: "back",
) =>
  page.evaluate(
    ([action, at, first]) =>
      new Promise<void>((resolve, reject) => {
        const { onMotion: watch } = window as unknown as Watcher
        const act = () => {
          if (action === "back") history.back()
          else if (action === "forward") history.forward()
          else
            document
              .querySelector<HTMLAnchorElement>(
                `#main-navigation a[data-locale-path="${action.press}"]`,
              )!
              .click()
          resolve()
        }
        if (first === "back") history.back()
        watch(at, act, (reason) => reject(new Error(reason)))
      }),
    [action, at, first] as const,
  )
// `running` lists what ran on the body when the press landed: each fade's duration in ms, or "transition".
// `running` lists what ran on the body when the press landed (each fade's duration in ms, or "transition"), and
// `cutIds` the recorder's ids of those fades.
type Click = {
  path: string
  at: number
  cut: boolean
  running: (number | string)[]
  cutIds: number[]
}
// Presses menu tabs inside the page: the first at once, each next one when a motion runs, in the same task as the one
// before, or after a delay. Returns when each press landed and whether a motion was running then.
const pressInPage = (
  page: Page,
  steps: { press: MenuPath; after?: "motion" | "same" | number }[],
) =>
  page.evaluate(
    (steps) =>
      new Promise<Click[]>((resolve, reject) => {
        const { onMotion: watch } = window as unknown as Watcher
        const clicks: Click[] = []
        const content = document.getElementById("content")!
        const run = (index: number) => {
          const step = steps[index]
          if (!step) return resolve(clicks)
          const go = () => {
            const now = [
              ...content
                .getAnimations()
                .filter(
                  (animation) =>
                    animation.playState === "running" &&
                    animation instanceof CSSAnimation &&
                    /^route-enter-[ab]$/.test(animation.animationName),
                )
                .map((animation) => Number(animation.effect?.getTiming().duration)),
              ...((window as unknown as Recorder).motion.ready ? ["transition"] : []),
            ]
            const { motion } = window as unknown as Recorder
            clicks.push({
              path: step.press,
              at: performance.now(),
              cutIds: content.getAnimations().map((animation) => motion.idOf(animation)),
              cut: now.length > 0,
              running: now,
            })
            document
              .querySelector<HTMLAnchorElement>(
                `#main-navigation a[data-locale-path="${step.press}"]`,
              )!
              .click()
            run(index + 1)
          }
          if (step.after === "same") go()
          else if (step.after === "motion")
            watch("/", go, (reason) =>
              reject(new Error(`${reason}; presses ${JSON.stringify(clicks)}`)),
            )
          else if (step.after) setTimeout(go, step.after)
          else go()
        }
        run(0)
      }),
    steps,
  )
// Fades the body started after the cut press, leaving out only the instance that press cut short: its start event
// may arrive late, or carry no instance once it was cancelled (at most one such).
function startedAfter(starts: Start[], cut: Click) {
  const after = starts.filter(
    ({ at, id }) => at > cut.at && !(id !== null && cut.cutIds.includes(id)),
  )
  const gone = after.filter(({ id }) => id === null)
  expect(gone.length, "start events without an animation").toBeLessThanOrEqual(1)
  return after.filter(({ id }) => id !== null)
}
// Docs/DESIGN.md: a press that cuts a motion short is still, and so is one within 200 ms of a still press.
const stillPresses = (clicks: Click[]) =>
  clicks.reduce<boolean[]>((still, click, index) => {
    const previous = clicks[index - 1]
    still.push(click.cut || (!!previous && still[index - 1]! && click.at - previous.at < 200))
    return still
  }, [])

// The frames from where the final page took over to the end: never none, all of them showing that page. A slow
// runner may paint only one of them.
function finalFrames(frames: Frame[], head: string) {
  const from = frames.map(({ heads }) => heads[0] !== head).lastIndexOf(true) + 1
  const shown = frames.slice(from)
  expect(shown.length, `frames of ${head}`).toBeGreaterThan(0)
  expect(shown.at(-1)!.heads).toEqual([head])
  return shown
}

// After a cut, an action on its own moves again: a coin opens with its motion, whatever the router keeps in memory.
async function expectMotionAgain(page: Page) {
  await page.waitForTimeout(300)
  const card = page.locator(".market-catalog .prize").first()
  const opened = await record(page, () => card.click())
  await expect(page.locator("#coin-page")).toBeVisible()
  if (narrow(page)) expectSlide(opened, 1)
  else expectFade(opened, opened.frames.at(-1)!.heads[0]!)
}

const narrow = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640

// What every page change must keep: one page on screen in every frame, and the header and the tabs untouched.
function expectCleanFrames(frames: Frame[], destination: string) {
  // Headless WebKit on Linux can paint as few as four frames in the recording.
  expect(frames.length).toBeGreaterThan(2)
  for (const frame of frames) {
    expect(frame.heads, `frame at ${frame.t} ms shows exactly one page`).toHaveLength(1)
    if (frame.snapshot && !frame.snapshot.menu) {
      expect(frame.snapshot.old, `old body at ${frame.t} ms`).toBe(false)
      // The header and the tabs the transition shows stay where they were, fully opaque, as one image each.
      const first = frames.find(({ snapshot }) => snapshot)!.snapshot!
      expect(frame.snapshot.chrome).toEqual(first.chrome)
      for (const part of frame.snapshot.chrome.filter((entry) => /^(old|new) /.test(entry)))
        expect(part).toMatch(/^(old|new) 1 none$/)
    }
    expect(frame.chrome).toBe(1)
    expect(frame.header).toEqual(frames[0]!.header)
    expect(frame.tabs).toEqual(frames[0]!.tabs)
  }
  expect(frames.at(-1)!.heads).toEqual([destination])
}

// The new body is readable from its first frame at 40% and reaches full strength without moving.
function expectFade({ frames, fades }: { frames: Frame[]; fades: number[] }, destination: string) {
  // A new 120 ms fade started during the recording.
  expect(fades).toContain(120)
  const arrived = frames.filter((frame) => frame.heads[0] === destination)
  const first = arrived[0]!
  expect(first.opacity).toBeGreaterThanOrEqual(0.4)
  // Painted inside the fade, the page is not yet at full strength. Linux WebKit can paint its first frame after
  // the 120 ms are over; the computed animation below still shows the fade ran.
  if (first.fadeTime !== null) expect(first.opacity).toBeLessThan(1)
  for (const frame of arrived)
    if (frame.fadeTime !== null && frame.fadeTime < 100) expect(frame.opacity).toBeLessThan(1)
  // The fade as the browser computes it; the painted frames below show it runs from there to full strength.
  expect(first.animation).toMatch(/^route-enter-[ab] 0\.12s cubic-bezier\(0\.23, 1, 0\.32, 1\)$/)
  expect(
    arrived.find((frame) => frame.opacity === 1),
    "reaches full opacity",
  ).toBeDefined()
  for (const [index, frame] of arrived.entries()) {
    expect(frame.transform).toBe("none")
    expect(frame.snapshot).toBeNull()
    // Never below the strongest frame so far, within half an 8-bit step: WebKit's computed opacity wobbles by up
    // to 0.00024 near the end, while a second fade drops back toward 0.4.
    if (index)
      expect(
        frame.opacity,
        JSON.stringify(arrived.map((f) => [f.t, f.opacity, f.opening])),
      ).toBeGreaterThanOrEqual(
        Math.max(...arrived.slice(0, index).map((f) => f.opacity)) - 0.5 / 255,
      )
  }
}

function expectStill(frames: Frame[]) {
  for (const frame of frames) {
    expect(frame.opacity, `opacity at ${frame.t} ms`).toBe(1)
    expect(frame.transform).toBe("none")
    expect(frame.snapshot).toBeNull()
  }
}

// On a phone a coin and its list slide 24 px in the direction of travel while fading from 40%, over 200 ms.
function expectSlide(result: Awaited<ReturnType<typeof record>>, direction: 1 | -1) {
  expect(result.transitions).toBe(1)
  expect(result.durations).toEqual([200])
  // The declared start, which headless WebKit may not paint: 40% and 24 px in the direction of travel.
  const [start] = result.keyframes[0]!
  expect(Number(start!.opacity)).toBe(0.4)
  expect(start!.transform).toMatch(new RegExp(`^translateX?\\(${24 * direction}px\\)$`))
  const moving = result.frames.filter((frame) => frame.snapshot)
  // Headless WebKit can paint as few as two frames in 200 ms.
  expect(moving.length).toBeGreaterThan(0)
  const first = moving[0]!.snapshot!
  expect(first.opacity).toBeGreaterThanOrEqual(0.4)
  expect(first.opacity).toBeLessThan(1)
  expect(translateX(first.transform) * direction).toBeGreaterThan(0)
  expect(Math.abs(translateX(first.transform))).toBeLessThanOrEqual(24)
  for (const frame of moving) expect(frame.snapshot!.old).toBe(false)
  expect(result.frames.at(-1)!.snapshot).toBeNull()
}

function expectMenuEntry(result: Awaited<ReturnType<typeof record>>, path: MenuPath) {
  expect(result.transitions).toBe(1)
  expect(result.fades).toEqual([])
  expectCleanFrames(result.frames, h1[path])
  const visible = result.frames.flatMap(({ snapshot }) => (snapshot?.menu ? [snapshot.menu] : []))
  expect(visible.length).toBeGreaterThan(0)
  expect(result.menuEffects).toEqual(
    expect.arrayContaining([
      {
        pseudo: "::view-transition-old(menu-outgoing)",
        delay: 0,
        opacity: ["1", "0"],
        blur: ["blur(0px)", "blur(4px)"],
      },
      {
        pseudo: "::view-transition-new(menu-incoming)",
        delay: 200,
        opacity: ["0", "1"],
        blur: ["blur(4px)", "blur(0px)"],
      },
    ]),
  )
  for (const frame of visible) expect(frame.old + frame.next).toBeGreaterThan(0)
  expect(result.durations.slice().sort((a, b) => a - b)).toEqual([400, 600])
  expect(result.frames.at(-1)).toMatchObject({
    heads: [h1[path]],
    opacity: 1,
    transform: "none",
    opening: false,
  })
}

// Sample the rendered destination, including anything painted underneath a snapshot.
// Holding the real effects at a known phase makes this independent of a runner's frame rate.
test("the new body stays hidden through the delay and becomes visible during the fade", async ({
  page,
  isMobile,
}) => {
  await open(page, "/market?lang=en")
  await page.addStyleTag({
    content: `
    .profile { position: relative }
    .profile::before { content: ""; position: absolute; z-index: 9; top: 40px; left: 150px;
      width: 36px; height: 36px; background: rgb(0 255 0) }
  `,
  })
  await page.evaluate(() => {
    document.addEventListener(
      "recorded-transition-ready",
      () => {
        for (const animation of document.getAnimations()) {
          if (
            animation instanceof CSSAnimation &&
            ["menu-enter", "menu-exit"].includes(animation.animationName)
          ) {
            animation.pause()
            animation.currentTime = 100
          }
        }
      },
      { once: true },
    )
  })
  await press(page, "/profile", isMobile)
  await expect(page).toHaveURL("/profile?lang=en")
  await page.waitForFunction(() => (window as unknown as Recorder).motion.ready)
  const profile = (await page.locator(".profile").boundingBox())!
  const probe = await page.context().newPage()
  const strength = async (time: number) => {
    await page.evaluate(async (t) => {
      for (const animation of document.getAnimations()) {
        if (
          animation instanceof CSSAnimation &&
          ["menu-enter", "menu-exit"].includes(animation.animationName)
        ) {
          animation.pause()
          animation.currentTime = t
        }
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, time)
    const png = await page.screenshot({ scale: "css" })
    return probe.evaluate(
      async ({ data, x, y }) => {
        const img = new Image()
        img.src = "data:image/png;base64," + data
        await img.decode()
        const canvas = document.createElement("canvas")
        const ctx = canvas.getContext("2d")!
        ctx.drawImage(img, x, y, 1, 1, 0, 0, 1, 1)
        const [red, green] = ctx.getImageData(0, 0, 1, 1).data
        return green! - red!
      },
      {
        data: png.toString("base64"),
        x: Math.floor(profile.x + 168),
        y: Math.floor(profile.y + 58),
      },
    )
  }
  try {
    const early = await strength(100)
    const middle = await strength(450)
    const late = await strength(780)
    expect(early).toBeLessThan(20)
    expect(middle).toBeGreaterThan(early + 40)
    expect(middle).toBeLessThan(late - 15)
    expect(late).toBeGreaterThan(230)
  } finally {
    await probe.close()
  }
})

test.describe("menu presses", () => {
  test("after warm-up each menu press blurs the outgoing and incoming bodies independently", async ({
    page,
    isMobile,
  }) => {
    await open(page, "/?lang=en")
    for (const to of ["/market", "/profile", "/"] as const) {
      const result = await record(page, () => press(page, to, isMobile), "click")
      await expect(page).toHaveURL(to + "?lang=en")
      expectMenuEntry(result, to)
      expect(result.frames.at(-1)!.opening).toBe(false)
    }
  })

  test("a page visited before fades again from memory, with no request after the warm-up", async ({
    page,
    isMobile,
  }) => {
    let payloads = 0
    page.on("request", (request) => {
      if (new URL(request.url()).searchParams.has("_rsc")) payloads++
    })
    await open(page, "/?lang=en")
    expect(payloads).toBe(2)
    for (const to of ["/market", "/", "/market", "/profile", "/market", "/"] as const) {
      const before = payloads
      const result = await record(page, () => press(page, to, isMobile), "click")
      await expect(page).toHaveURL(to + "?lang=en")
      // A press that had to ask the server is the cold path, not this one.
      expect(payloads - before, `payload requests for ${to}`).toBe(0)
      expectMenuEntry(result, to)
      // Idle time after the commit, where the menu is warmed again.
      await page.waitForTimeout(500)
    }
    await page.waitForTimeout(1_500)
    expect(payloads).toBe(2)
  })

  test("before warm-up the opening screen enters once and the committed body keeps its place", async ({
    page,
    isMobile,
  }) => {
    const gate = Promise.withResolvers<void>()
    await page.route(
      (url) => url.searchParams.has("_rsc"),
      async (route) => {
        await gate.promise
        await route.continue().catch(() => {})
      },
    )
    await page.addInitScript(installRecorder)
    await page.goto("/?lang=en")
    await expect(page.locator(".account .sign-in")).toBeEnabled()
    const result = await record(page, async () => {
      await press(page, "/market", isMobile)
      await expect(page.locator('[data-route-skeleton="/market"]')).toBeVisible()
      await page.waitForFunction(() =>
        (window as unknown as Recorder).motion.frames.some((f) => f.opening && f.opacity === 1),
      )
      gate.resolve()
      await expect(page).toHaveURL("/market?lang=en")
    })
    expect(result.frames[0]!.opening || result.frames[0]!.heads[0] === h1["/"]).toBe(true)
    expect(result.frames.some((frame) => frame.opening)).toBe(true)
    expectMenuEntry(result, "/market")
  })

  test("a press during a fade shows its page at full strength at once, and the next action moves", async ({
    page,
  }) => {
    await open(page, "/?lang=en")
    let clicks: Click[] = []
    const cut = await record(page, async () => {
      clicks = await pressInPage(page, [
        { press: "/profile" },
        { press: "/market", after: "motion" },
      ])
      await page.waitForURL("**/market?lang=en")
    })
    // The second press landed on the first press's active View Transition and started none of its own.
    expect(clicks.map(({ running }) => running)).toEqual([[], ["transition"]])
    expect(startedAfter(cut.starts, clicks[1]!)).toEqual([])
    expect(cut.transitions).toBe(1)
    for (const frame of cut.frames) expect(frame.heads).toHaveLength(1)
    expectStill(finalFrames(cut.frames, h1["/market"]))
    await expectMotionAgain(page)
  })

  test("a burst after a cut stays still to its end, and the next action moves", async ({
    page,
  }) => {
    await open(page, "/profile?lang=en")
    let clicks: Click[] = []
    const burst = await record(page, async () => {
      // The cut, then two more presses in the same task: every gap is far under 200 ms on any runner.
      clicks = await pressInPage(page, [
        { press: "/" },
        { press: "/market", after: "motion" },
        { press: "/profile", after: "same" },
        { press: "/market", after: "same" },
      ])
      await page.waitForURL("**/market?lang=en")
    })
    expect(clicks.map(({ running }) => running)).toEqual([[], ["transition"], [], []])
    for (const [index, click] of clicks.slice(2).entries())
      expect(click.at - clicks[index + 1]!.at).toBeLessThan(200)
    // Nothing after the cut started a fade of its own, painted or not.
    expect(startedAfter(burst.starts, clicks[1]!)).toEqual([])
    for (const frame of burst.frames) expect(frame.heads).toHaveLength(1)
    expectStill(finalFrames(burst.frames, h1["/market"]))
    await expectMotionAgain(page)
  })

  test("presses 50 ms apart after a cut stay still while the gaps stay under 200 ms", async ({
    page,
  }) => {
    await open(page, "/profile?lang=en")
    const payloads: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (url.searchParams.has("_rsc")) payloads.push(url.pathname)
    })
    let clicks: Click[] = []
    const burst = await record(page, async () => {
      clicks = await pressInPage(page, [
        { press: "/" },
        { press: "/market", after: "motion" },
        { press: "/profile", after: 50 },
        { press: "/market", after: 50 },
      ])
      await page.waitForURL("**/market?lang=en")
    })
    const gaps = clicks.slice(1).map((click, index) => Math.round(click.at - clicks[index]!.at))
    test
      .info()
      .annotations.push(
        { type: "press gaps (ms)", description: gaps.join(", ") },
        { type: "payload requests", description: payloads.join(", ") || "none" },
        { type: "fade starts", description: JSON.stringify(burst.starts) },
      )
    expect(clicks[1]!.running).toEqual(["transition"])
    for (const frame of burst.frames) expect(frame.heads).toHaveLength(1)
    const shown = finalFrames(burst.frames, h1["/market"])
    // A runner that stalls past 200 ms between presses makes the last one an action on its own. Market's payload
    // went to the cut press, so that press waits for the server and shows the opening screen without a fade; only
    // its final state is checked then. The burst test above holds the strict case.
    if (stillPresses(clicks).at(-1)) {
      expect(startedAfter(burst.starts, clicks[1]!)).toEqual([])
      expectStill(shown)
    } else expect(shown.at(-1)).toMatchObject({ opacity: 1, transform: "none", snapshot: null })
    await expectMotionAgain(page)
  })

  test("three tab presses 50 ms apart leave only the final page", async ({ page }) => {
    await open(page, "/?lang=en")
    const result = await record(page, async () => {
      await pressInPage(page, [
        { press: "/market" },
        { press: "/profile", after: 50 },
        { press: "/market", after: 50 },
      ])
      await page.waitForURL("**/market?lang=en")
    })
    expect(result.transitions).toBe(1)
    expect(result.fades).toEqual([])
    expectCleanFrames(result.frames, h1["/market"])
    expect(result.frames.at(-1)).toMatchObject({ snapshot: null, opacity: 1 })
  })
})

for (const from of ["/", "/market"] as const)
  test.describe(`${from === "/" ? "Gacha" : "Market"} and a coin`, () => {
    test("open, Back, Forward and the back link move in the direction of travel", async ({
      page,
    }) => {
      await open(page, from + "?lang=en")
      const card = page.locator(`${lists[from]} .prize`).nth(4)
      const href = (await card.getAttribute("href"))!
      const scroll = await card.evaluate((link) => {
        link.scrollIntoView({ block: "center" })
        return Math.round(scrollY)
      })
      const coin = new URL(href, page.url()).href
      const listHead = h1[from]

      const opened = await record(page, () => card.click())
      await expect(page).toHaveURL(coin)
      const coinHead = opened.frames.at(-1)!.heads[0]!
      expectCleanFrames(opened.frames, coinHead)
      if (narrow(page)) expectSlide(opened, 1)
      else {
        expect(opened.transitions).toBe(0)
        expectFade(opened, coinHead)
      }

      const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
      await expect(page).toHaveURL(new RegExp(`${from === "/" ? "/" : "/market"}\\?lang=en$`))
      expectCleanFrames(back.frames, listHead)
      if (narrow(page)) expectSlide(back, -1)
      else expectFade(back, listHead)
      expect(Math.round(await page.evaluate(() => scrollY))).toBe(scroll)

      const forward = await record(page, () => page.goForward({ waitUntil: "commit" }))
      await expect(page).toHaveURL(coin)
      expectCleanFrames(forward.frames, coinHead)
      if (narrow(page)) expectSlide(forward, 1)
      else expectFade(forward, coinHead)

      const link = await record(page, () => page.locator("#content .back-link").click())
      await expect(page).toHaveURL(/\/market\?lang=en$/)
      expectCleanFrames(link.frames, h1["/market"])
      if (narrow(page)) expectSlide(link, -1)
      else expectFade(link, h1["/market"])
    })
  })

test("a coin pressed on a menu page's opening screen moves as a coin, not as the menu press", async ({
  page,
}) => {
  const gate = Promise.withResolvers<void>()
  await page.route(
    (url) => url.searchParams.has("_rsc"),
    async (route) => {
      await gate.promise
      await route.continue().catch(() => {})
    },
  )
  await page.addInitScript(installRecorder)
  await page.goto("/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  await page.locator('#main-navigation a[data-locale-path="/market"]').click()
  const card = page.locator("[data-route-skeleton] .market-catalog .prize").first()
  await expect(card).toBeVisible()
  await page.waitForFunction(() => !(window as unknown as Recorder).motion.busy)
  const coin = new URL((await card.getAttribute("href"))!, page.url()).href
  const result = await record(page, async () => {
    await card.click()
    await page.waitForTimeout(200)
    gate.resolve()
    await page.waitForURL(coin)
    await expect(page.locator("#coin-page")).toBeVisible()
  })
  const coinHead = result.frames.at(-1)!.heads[0]!
  // From the opening screen straight to the coin: Gacha, the page left, never comes back.
  for (const frame of result.frames) {
    expect(frame.heads).toHaveLength(1)
    expect([h1["/market"], coinHead]).toContain(frame.heads[0])
  }
  expect(result.frames[0]!.opening).toBe(true)
  if (narrow(page)) expectSlide(result, 1)
  else {
    expect(result.transitions).toBe(0)
    expect(result.fades).toEqual([120])
    expectFade(result, coinHead)
  }
})

test("Forward during a menu Back ends on the last tab with one entry", async ({
  page,
  isMobile,
}) => {
  await open(page, "/?lang=en")
  for (const to of ["/market", "/profile"] as const)
    await record(page, () => press(page, to, isMobile), "click")
  const result = await record(page, async () => {
    await whileMoving(page, "forward", "/market", "back")
    await expect(page).toHaveURL("/profile?lang=en")
    await expect(page.locator("#content h1")).toHaveText(h1["/profile"])
  })
  expect(result.transitions).toBe(1)
  expect(result.fades).toEqual([])
  expectCleanFrames(result.frames, h1["/profile"])
  expectStill(
    result.frames.slice(result.frames.map((frame) => !!frame.snapshot).lastIndexOf(true) + 1),
  )
})

test("a menu Back restores Gacha's scroll and fixed draw bar through the entry", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "The fixed draw bar is visible on phones")
  await open(page, "/?lang=en")
  const bar = page.locator("#draw-bar")
  await page.evaluate(() => scrollTo(0, 900))
  await expect(bar).toBeVisible()
  const before = await bar.boundingBox()
  const scroll = await page.evaluate(() => scrollY)
  const market = await record(page, () => press(page, "/market", isMobile), "click")
  expectMenuEntry(market, "/market")
  const back = await record(page, () => page.goBack())
  expectMenuEntry(back, "/")
  await expect(bar).toBeVisible()
  expect(await page.evaluate(() => scrollY)).toBe(scroll)
  expect(await bar.boundingBox()).toEqual(before)
  const boxes = back.frames.filter((frame) => frame.heads[0] === h1["/"] && frame.drawBar.length)
  expect(boxes.length).toBeGreaterThan(0)
  for (const frame of boxes) {
    expect(frame.drawBar).toEqual([before!.x, before!.y, before!.width, before!.height])
    expect(frame.drawBar[1]! + frame.drawBar[3]!).toBe(frame.tabs[1])
  }
})

test("a menu press from a Gacha coin animates the menu snapshots", async ({ page, isMobile }) => {
  await open(page, "/?lang=en")
  const detail = await record(page, () => page.locator(".market .prize").first().click())
  expect(detail.frames.at(-1)!.heads).not.toEqual([h1["/"]])
  const entry = await record(page, () => press(page, "/", isMobile), "click")
  expectMenuEntry(entry, "/")
})

test("a press from a coin to a menu page blurs both bodies", async ({ page, isMobile }) => {
  await open(page, "/market?lang=en")
  await page.locator(".market-catalog .prize").first().click()
  await expect(page.locator("#coin-page")).toBeVisible()
  await page.waitForTimeout(400)
  const result = await record(page, () => press(page, "/profile", isMobile))
  await expect(page).toHaveURL("/profile?lang=en")
  expectMenuEntry(result, "/profile")
})

test("the coin photo shows at the body's strength from its first frame, with no fade of its own", async ({
  page,
}) => {
  await open(page, "/market?lang=en")
  const card = page.locator(".market-catalog .prize").first()
  const frame = page.locator("#coin-page .coin-photo")
  // A picture still loading keeps its placeholder, then appears at once.
  const first = await record(page, () => card.click())
  await expect(frame).toHaveAttribute("data-photo", "ready")
  const loading = first.frames.filter(({ photo }) => photo !== null)
  for (const { t, photo } of loading) expect([0, 1], `photo opacity at ${t} ms`).toContain(photo)
  expect(loading.at(-1)!.photo).toBe(1)
  // A picture already decoded shows with the body from the coin's first frame.
  await page.goBack()
  await expect(card).toBeVisible()
  await page.waitForTimeout(400)
  const again = await record(page, () => card.click())
  await expect(frame).toHaveAttribute("data-photo", "ready")
  const shown = again.frames.filter(({ photo }) => photo !== null)
  expect(shown.length).toBeGreaterThan(0)
  for (const { t, photo } of shown) expect(photo, `photo opacity at ${t} ms`).toBe(1)
})

for (const native of [false, true])
  test(`Back or Forward during a coin's motion shows its page at once${native ? ", also after a swipe" : ""}`, async ({
    page,
  }) => {
    await open(page, "/market?lang=en")
    const card = page.locator(".market-catalog .prize").first()
    const coin = new URL((await card.getAttribute("href"))!, page.url()).href
    if (native)
      await page.evaluate(() =>
        Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", {
          get: () => true,
        }),
      )
    const back = await record(page, async () => {
      await Promise.all([whileMoving(page, "back", "/coins/"), card.click()])
      await page.waitForURL("**/market?lang=en")
    })
    for (const frame of back.frames) {
      expect(frame.heads).toHaveLength(1)
      if (frame.snapshot) expect(frame.snapshot.old).toBe(false)
    }
    // From the frame after the coin was last on screen, if it ever was.
    const returned =
      back.frames.map(({ heads }) => heads[0] !== h1["/market"]).lastIndexOf(true) + 1
    expect(back.frames.length - returned).toBeGreaterThan(0)
    expectStill(back.frames.slice(returned))

    // Forward while the next Back still moves.
    if (native)
      await page.evaluate(() =>
        Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", {
          get: () => false,
        }),
      )
    await page.evaluate(() => history.forward())
    await page.waitForURL(coin)
    await expect(page.locator("#coin-page")).toBeVisible()
    await page.waitForTimeout(400)
    const forward = await record(page, async () => {
      await whileMoving(page, "forward", "/market", "back")
      await page.waitForURL(coin)
    })
    const arrived =
      forward.frames.map(({ heads }) => heads[0] === h1["/market"]).lastIndexOf(true) + 1
    expect(forward.frames.length - arrived).toBeGreaterThan(0)
    expectStill(forward.frames.slice(arrived))

    // Make this an independent action, outside the 200 ms burst window.
    await page.waitForTimeout(210)
    const again = await record(page, () => page.locator("#content .back-link").click())
    await expect(page).toHaveURL(/\/market\?lang=en$/)
    if (narrow(page)) expectSlide(again, -1)
    else expectFade(again, h1["/market"])
  })

test("Back during a coin's motion after a language change still shows the list at once", async ({
  page,
  isMobile,
}) => {
  await open(page, "/market?lang=en")
  // The language switch replaces the history entry without the router's state, so Back cannot restore a snapshot
  // and the router plans the page a second time.
  if (isMobile) await page.locator("#menu-toggle").tap()
  await page.locator(".pref-trigger").click()
  await page.getByRole("menuitemradio", { name: "日本語" }).click()
  await page.keyboard.press("Escape")
  await expect(page).toHaveURL("/market?lang=ja")
  await page.waitForTimeout(400)
  const list = (await page.locator("#content h1").first().textContent())!
  const back = await record(page, async () => {
    await Promise.all([
      whileMoving(page, "back", "/coins/"),
      page.locator(".market-catalog .prize").first().click(),
    ])
    await page.waitForURL("**/market?lang=ja")
  })
  const returned = back.frames.map(({ heads }) => heads[0] !== list).lastIndexOf(true) + 1
  expect(back.frames.length - returned).toBeGreaterThan(0)
  expectStill(back.frames.slice(returned))
})

test.describe("no motion", () => {
  test("with reduced motion, menus and coins change at once", async ({ page, isMobile }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await open(page, "/market?lang=en")
    const menu = await record(page, () => press(page, "/", isMobile))
    await expect(page).toHaveURL("/?lang=en")
    expect(menu.transitions).toBe(0)
    expectStill(menu.frames)
    expect(menu.fades).toEqual([])
    const opened = await record(page, () => page.locator(".market .prize").first().click())
    await expect(page.locator("#coin-page")).toBeVisible()
    expect(opened.transitions).toBe(0)
    expectStill(opened.frames)
    const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
    await expect(page).toHaveURL("/?lang=en")
    expect(back.transitions).toBe(0)
    expectStill(back.frames)
  })

  test("a phone Back the browser already animated changes at once", async ({ page }) => {
    test.skip(!narrow(page), "The swipe back is a phone gesture")
    await open(page, "/market?lang=en")
    await page.locator(".market-catalog .prize").first().click()
    await expect(page.locator("#coin-page")).toBeVisible()
    await page.waitForTimeout(400)
    // iOS reports its own swipe animation on the popstate event.
    await page.evaluate(() =>
      Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", { get: () => true }),
    )
    const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
    await expect(page).toHaveURL("/market?lang=en")
    expect(back.transitions).toBe(0)
    expectCleanFrames(back.frames, h1["/market"])
    expectStill(back.frames)
  })

  test("without View Transitions, menus and coin details change at once", async ({
    page,
    isMobile,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Document.prototype, "startViewTransition", { value: undefined })
    })
    await open(page, "/market?lang=en")
    const menu = await record(page, () => press(page, "/", isMobile))
    await expect(page).toHaveURL("/?lang=en")
    expectCleanFrames(menu.frames, h1["/"])
    expectStill(menu.frames)
    expect(menu.fades).toEqual([])
    const opened = await record(page, () => page.locator(".market .prize").first().click())
    await expect(page.locator("#coin-page")).toBeVisible()
    expectCleanFrames(opened.frames, opened.frames.at(-1)!.heads[0]!)
    expectStill(opened.frames)
    expect(opened.fades).toEqual([])
    const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
    await expect(page).toHaveURL("/?lang=en")
    expectStill(back.frames)
    expect(back.fades).toEqual([])
  })
})

test("every move stays in one document without Privy requests or layout shifts", async ({
  page,
  isMobile,
}) => {
  await open(page, "/?lang=en")
  // A mark on this document; a reload would start a document without it. (WebKit rounds timeOrigin differently
  // from one read to the next.)
  const mark = String(Math.random())
  await page.evaluate((value) => Object.assign(window, { documentMark: value }), mark)
  const privy: string[] = []
  page.on("request", (request) => {
    if (/privy/i.test(request.url())) privy.push(request.url())
  })
  const measured = await page.evaluate(() => {
    const shifts: number[] = []
    Object.assign(window, { shifts })
    const supported = PerformanceObserver.supportedEntryTypes.includes("layout-shift")
    if (supported)
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          if (!(entry as PerformanceEntry & { hadRecentInput: boolean }).hadRecentInput)
            shifts.push((entry as PerformanceEntry & { value: number }).value)
      }).observe({ type: "layout-shift" })
    return supported
  })
  // WebKit has no layout-shift entries; its positions are measured frame by frame in the tests above.
  if (!measured)
    test.info().annotations.push({ type: "CLS", description: "not measured: no layout-shift API" })
  const chrome = () =>
    page.evaluate(() =>
      [".site-header .bar", "#main-navigation"].map((selector) => {
        const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect()
        return [x, y, width, height]
      }),
    )
  const before = await chrome()
  for (const to of ["/market", "/profile", "/"] as const) {
    await press(page, to, isMobile)
    await expect(page).toHaveURL(to + "?lang=en")
    await page.waitForTimeout(300)
    expect(await chrome()).toEqual(before)
  }
  await page.locator(".market .prize").first().click()
  await expect(page.locator("#coin-page")).toBeVisible()
  await page.waitForTimeout(300)
  await page.goBack()
  await expect(page).toHaveURL("/?lang=en")
  await page.waitForTimeout(300)
  await page.goForward()
  await expect(page.locator("#coin-page")).toBeVisible()
  await page.waitForTimeout(300)
  expect(
    await page.evaluate(() => (window as unknown as { documentMark?: string }).documentMark),
  ).toBe(mark)
  expect(privy).toEqual([])
  if (measured)
    expect(await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts)).toEqual(
      [],
    )
})
