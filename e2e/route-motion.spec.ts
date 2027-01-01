// How a page arrives inside the document (LUS-115): only the new body moves, the header and the tabs stay.
// Each test records every frame from the action until the motion is over and judges what those frames show.
import { readFileSync } from "node:fs"

import { expect, type Page } from "@playwright/test"
import type { Manifest } from "vite"

import { clusters } from "../src/clusters"
import { serve } from "./draw-chain"
import type { Paint, Recording } from "./fade-paint"
import { captureFadePaints, readFadeEnd } from "./fade-pixels"
import {
  installRecorder,
  record,
  type Card,
  type Frame,
  type Recorder,
  type Start,
} from "./motion-recorder"
import { answerRent } from "./rent"
import { markDocument } from "./same-document"
import {
  languageRow,
  openLanguageMenu,
  pressVisibleMenuControl,
  readMenuPosition,
} from "./site-menu"
import { test } from "./test"

type MenuPath = "/" | "/market" | "/profile"
const h1 = { "/": "Luster Coin Pack", "/market": "Market", "/profile": "Profile" } as const
const isMenuPayload = (url: URL) => url.searchParams.has("_rsc") && Object.hasOwn(h1, url.pathname)
type PrefetchWindow = {
  __VINEXT_RSC_PREFETCH_CACHE__?: Map<string, { pending?: Promise<void>; outcome: string }>
}
const lists = { "/": ".market", "/market": ".market-catalog" } as const

async function press(page: Page, path: MenuPath, isMobile: boolean) {
  const link = page.locator(`#main-navigation a[data-locale-path="${path}"]`)
  const { x, y, width, height } = (await link.boundingBox())!
  if (isMobile) await page.touchscreen.tap(x + width / 2, y + height / 2)
  else await page.mouse.click(x + width / 2, y + height / 2)
}

// A menu press can commit before WebKit advances the 400 ms entrance. Keep recording through
// that entrance's own completion and the next frame, even when the runner paints infrequently.
async function recordMenuAnimation(page: Page, path: MenuPath, isMobile: boolean) {
  return record(
    page,
    async () => {
      const observer = await page.evaluateHandle(() => {
        const content = document.getElementById("content")!
        const finished = new Promise<ComputedKeyframe | undefined>((resolve, reject) => {
          // The press writes the attribute that starts the fade, so the fade is read then, before it runs. WebKit can
          // deliver animationstart after the fade has ended and left getAnimations().
          const watch = new MutationObserver(() => {
            if (!/^menu-[ab]$/.test(content.dataset.routeEnter ?? "")) return
            watch.disconnect()
            const animation = content
              .getAnimations()
              .find(
                (item) =>
                  item instanceof CSSAnimation &&
                  item.animationName === `route-enter-${content.dataset.routeEnter}`,
              )
            if (!(animation?.effect instanceof KeyframeEffect))
              return reject(new Error("Menu entrance has no keyframes"))
            const first = animation.effect.getKeyframes()[0]
            void animation.finished.then(() => requestAnimationFrame(() => resolve(first)), reject)
          })
          watch.observe(content, { attributeFilter: ["data-route-enter"] })
        })
        return { finished }
      })
      await press(page, path, isMobile)
      const first = await observer.evaluate(({ finished }) => finished)
      expect(Number(first?.opacity)).toBe(0.4)
      expect(first?.filter).toBeUndefined()
      await observer.dispose()
    },
    0,
  )
}

type Recorded = Awaited<ReturnType<typeof record>> & { paint?: Paint }

const isWebKit = (page: Page) => page.context().browser()?.browserType().name() === "webkit"

// Records a fade together with its pictures. When a computed opacity falls as the fade ends, `paint` says what the
// pictures show of that frame. The line goes to the test's output too, so that a passing run also tells.
async function recordPainted(
  page: Page,
  run: () => ReturnType<typeof record>,
  heading: (recording: Recording) => string,
): Promise<Recorded> {
  const stop = await captureFadePaints(page)
  let pictures: Awaited<ReturnType<typeof stop>> | undefined
  const result = await run().finally(async () => {
    pictures = await stop()
  })
  const paint = await readFadeEnd(page, result, heading(result), pictures!)
  if (paint) {
    const { frame, verdict, detail } = paint
    const at = result.frames.indexOf(frame)
    const line =
      `fade end: ${frame.animation.split(" ")[0]} on ${heading(result)}, frame ${at + 1} of ${result.frames.length}, ` +
      `opacity ${result.frames[at - 1]!.opacity} to ${frame.opacity} at ${frame.fadeTime} ms, ` +
      `opening ${frame.opening} then ${result.frames[at + 1]?.opening}: ${verdict} (${detail})`
    test.info().annotations.push({ type: "fade end", description: line })
    console.log(line)
  }
  return { ...result, paint }
}

async function recordMenuPress(page: Page, path: MenuPath, isMobile: boolean): Promise<Recorded> {
  const run = () => recordMenuAnimation(page, path, isMobile)
  return isWebKit(page) ? recordPainted(page, run, () => h1[path]) : run()
}

// A fade to or from a coin: 200 ms when a phone opens one from Market, 120 ms on a wide window. WebKit has returned an
// opacity from earlier in the fade at the end of both (#144).
async function recordCoinFade(page: Page, act: () => Promise<unknown>): Promise<Recorded> {
  const run = () => record(page, act)
  if (!isWebKit(page)) return run()
  const heading = ({ frames }: Recording) => frames.at(-1)!.heads[0]!
  if (narrow(page)) return recordPainted(page, run, heading)
  // On a wide window the coin's photo, price chart and status can replace their placeholders right as the 120 ms fade
  // ends. The pictures would then show different screens, so these parts stay hidden while they are taken. The rest of
  // the body still shows how strong it is.
  const hidden = await page.addStyleTag({
    content:
      "#coin-page :is(.coin-photo, .chart-slot, .chip-status) { visibility: hidden !important }",
  })
  try {
    return await recordPainted(page, run, heading)
  } finally {
    await hidden.evaluate((style: HTMLStyleElement) => style.remove())
  }
}

// A move that fades on a wide window only. A phone shows its page at once, so there is no fade to picture.
const recordWideFade = (page: Page, act: () => Promise<unknown>): Promise<Recorded> =>
  narrow(page) ? record(page, act) : recordCoinFade(page, act)

// The computed opacity fell as a fade ended and the pictures do not say whether the page did.
class NoAnswer extends Error {}

type Body = (args: { page: Page; isMobile: boolean }) => Promise<void>

// A slow runner can miss the one picture that decides. Only then the whole test runs once more, in a new context, and a
// second miss fails. Any other failure, a fainter picture among them, fails at once.
const againWithoutAnswer =
  (body: Body): Body =>
  async ({ page, isMobile }) => {
    try {
      return await body({ page, isMobile })
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error
      const line = `fade end: recording again from the start, ${error.message.split(" [")[0]}`
      test.info().annotations.push({ type: "fade end", description: line })
      console.log(line)
    }
    // The first page would keep the runner busy.
    await page.close()
    const context = await page.context().browser()!.newContext()
    try {
      await body({ page: await context.newPage(), isMobile })
    } finally {
      await context.close()
    }
  }

// Opens a menu page and waits until the menu's warm-up has the other two pages' payloads, so a press answers from
// memory. The warm-up runs in idle time, which a slow runner reaches late.
async function open(page: Page, path: string) {
  await page.addInitScript(installRecorder)
  // Browsers call the window's popstate listeners in the order they were added, so this one comes before the site's.
  await page.addInitScript({
    content: `window.onMotion = ${onMotion.toString()}
addEventListener("popstate", () => window.onTraverse?.())`,
  })
  await page.goto(path)
  await expect(page.locator(".account .sign-in")).toBeEnabled()
  // A response is not enough: the router answers from a payload only once it has read and decoded its body.
  await page.waitForFunction(
    (paths) => {
      const { __VINEXT_RSC_PREFETCH_CACHE__: payloads } = window as unknown as PrefetchWindow
      const settled = [...(payloads ?? [])].flatMap(([key, { pending, outcome }]) =>
        !pending && outcome === "cache-seeded"
          ? [new URL(key.split("\0")[0]!, location.href).pathname]
          : [],
      )
      return paths.every((path) => path === location.pathname || settled.includes(path))
    },
    Object.keys(h1),
    { timeout: 30_000 },
  )
  await page.waitForLoadState("networkidle")
}

// In the page: calls `act` with the body's fade as soon as it runs while the URL starts with `at`. The site writes the
// attribute that starts the fade, so the fade is looked for then, before any frame, and with timers after that. Fails
// after five seconds with what the page showed.
function onMotion(at: string, act: (fade: Animation) => void, fail: (reason: string) => void) {
  const content = document.getElementById("content")!
  const deadline = performance.now() + 5_000
  let done = false
  const check = () => {
    if (done) return
    const fade = content.getAnimations().find(({ playState }) => playState === "running")
    if (fade && location.pathname.startsWith(at)) {
      done = true
      started.disconnect()
      return act(fade)
    }
    if (performance.now() < deadline) return void setTimeout(check, 1)
    done = true
    started.disconnect()
    fail(`no motion at ${at}: url ${location.pathname}, enter ${content.dataset.routeEnter}`)
  }
  const started = new MutationObserver(check)
  started.observe(content, { attributeFilter: ["data-route-enter"] })
  check()
}

type Watcher = { onMotion: typeof onMotion; onTraverse?: () => void }

// Goes back or forward while the motion that `move` starts runs. The watch is in place before `move`, so a slow runner
// cannot miss the motion. The browser delivers the traversal later, on a slow runner after a 120 ms fade, so the fade
// is held until the page hears of it and runs again before the site does. Fails when the fade was gone by then.
async function whileMoving(
  page: Page,
  action: "back" | "forward",
  at: string,
  move: () => Promise<unknown>,
) {
  const watch = await page.evaluateHandle(
    ([action, at]) => {
      const watcher = window as unknown as Watcher
      const cut = new Promise<AnimationPlayState>((resolve, reject) => {
        const act = (fade: Animation) => {
          watcher.onTraverse = () => {
            watcher.onTraverse = undefined
            if (fade.playState === "paused") fade.play()
            resolve(fade.playState)
          }
          fade.pause()
          history[action]()
        }
        watcher.onMotion(at, act, (reason) => reject(new Error(reason)))
      })
      return { cut }
    },
    [action, at] as const,
  )
  await move()
  const fade = await watch.evaluate(({ cut }) => cut)
  expect(fade, `the fade at ${at} when the page heard of ${action}`).toBe("running")
  await watch.dispose()
}
// `running` lists what ran on the body when the press landed (each fade's duration in ms), and `cutIds` the recorder's
// ids of those fades.
type Click = {
  path: string
  at: number
  cut: boolean
  running: number[]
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
            const now = content
              .getAnimations()
              .filter(({ playState }) => playState === "running")
              .map((animation) => Number(animation.effect?.getTiming().duration))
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
  const opened = await recordCoinFade(page, async () => {
    await card.click()
    await expect(page.locator("#coin-page")).toBeVisible()
  })
  expectFade(opened, opened.frames.at(-1)!.heads[0]!, false, narrow(page))
}

const narrow = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640

// What every page change must keep: one page on screen in every frame, and the header and the tabs untouched.
function expectCleanFrames(frames: Frame[], destination: string) {
  // Headless WebKit on Linux can paint as few as four frames in the recording.
  expect(frames.length).toBeGreaterThan(2)
  for (const frame of frames) {
    expect(frame.heads, `frame at ${frame.t} ms shows exactly one page`).toHaveLength(1)
    expect(frame.snapshot, `live content at ${frame.t} ms`).toBeNull()
    expect(Math.abs(frame.mainOffsetX)).toBeLessThanOrEqual(1)
    expect(Math.abs(frame.rootX)).toBeLessThanOrEqual(1)
    expect(frame.overflowX).toBeLessThanOrEqual(0)
    expect(frame.chrome).toBe(1)
    expect(frame.header).toEqual(frames[0]!.header)
    expect(frame.tabs).toEqual(frames[0]!.tabs)
  }
  expect(frames.at(-1)!.heads).toEqual([destination])
}

// Chromium's compositor sets a fade's start, and the page's rounded clock can read under 0.1 ms before it for one frame.
// That frame computes the unfaded opacity 1, but the screen never shows it (#210). WebKit gets no such allowance.
const beforeStart = ({ opacity, fadeClock }: Frame) =>
  test.info().project.use.defaultBrowserType === "chromium" &&
  opacity === 1 &&
  fadeClock !== null &&
  fadeClock < 0 &&
  fadeClock > -0.1

// The new body is readable from its first frame at 40% and reaches full strength without moving.
function expectFade(
  { frames, fades, paint }: { frames: Frame[]; fades: number[]; paint?: Paint },
  destination: string,
  menu = false,
  coin = false,
) {
  expect(fades).toContain(menu ? 400 : coin ? 200 : 120)
  const arrived = frames.filter((frame) => frame.heads[0] === destination)
  const first = arrived[0]!
  expect(first.opacity).toBeGreaterThanOrEqual(0.4)
  const judged = arrived.filter((frame) => !beforeStart(frame))
  expect(arrived.length - judged.length, "frames before the start").toBeLessThanOrEqual(1)
  // WebKit can round computed opacity to 1 before the animation finishes.
  // Check translucency on every early sample, including the first if it arrives in time.
  for (const frame of judged)
    if (frame.fadeTime !== null && frame.fadeTime < 100) expect(frame.opacity).toBeLessThan(1)
  // The fade as the browser computes it; the painted frames below show it runs from there to full strength.
  expect(first.animation).toMatch(
    menu
      ? /^route-enter-menu-[ab] 0\.4s ease$/
      : coin
        ? /^route-enter-coin-[ab] 0\.2s cubic-bezier\(0\.2, 0, 0, 1\)$/
        : /^route-enter-[ab] 0\.12s cubic-bezier\(0\.23, 1, 0\.32, 1\)$/,
  )
  if (menu) expect(arrived.at(-1)!.opacity).toBe(1)
  for (const frame of arrived) {
    expect(frame.filter).toBe("none")
    expect(frame.transform).toBe("none")
    expect(frame.snapshot).toBeNull()
  }
  expect(
    judged.find((frame) => frame.opacity === 1),
    "reaches full opacity",
  ).toBeDefined()
  const samples = JSON.stringify(
    arrived.map(({ t, opacity, filter, fadeTime, fadeClock, opening }) => ({
      t,
      opacity,
      filter,
      fadeTime,
      fadeClock,
      opening,
    })),
  )
  const said = paint ? `${paint.verdict} (${paint.detail}) ` : ""
  for (const [index, frame] of judged.entries()) {
    // Never below the strongest frame so far, within half an 8-bit step: WebKit's computed opacity wobbles by up
    // to 0.00024 near the end, while a second fade drops back toward 0.4. One value may fall as the fade ends, but only
    // when the pictures show that the page did not.
    if (
      index &&
      !(frame === paint?.frame && (paint.verdict === "not fainter" || unanswered(paint)))
    )
      expect(frame.opacity, said + samples).toBeGreaterThanOrEqual(
        Math.max(...judged.slice(0, index).map((f) => f.opacity)) - 0.5 / 255,
      )
  }
  // Last, so that a recording that is wrong in another way fails for that.
  if (paint && unanswered(paint)) throw new NoAnswer(said + samples)
}

const unanswered = ({ verdict }: Paint) => verdict === "no picture" || verdict === "not comparable"

function expectStill(frames: Frame[]) {
  for (const frame of frames) {
    expect(frame.opacity, `opacity at ${frame.t} ms`).toBe(1)
    expect(frame.transform).toBe("none")
    expect(frame.snapshot).toBeNull()
  }
}

function expectStationaryArrival(result: Awaited<ReturnType<typeof record>>) {
  expect(result.transitions).toBe(0)
  expectStill(result.frames)
}

// Where Market stands before the visitor leaves it. With `href` the recorder follows that card from here on.
const place = (page: Page, href?: string) =>
  page.evaluate((href) => {
    const { motion } = window as unknown as Recorder
    if (href) motion.opened = href
    return { scroll: Math.round(scrollY), ...motion.cards() }
  }, href)

// A coin's Back and body link show Market where it lands, at full strength from its first frame. `first` and `opened`
// are the first card and the opened card before the visitor left; without `first` its box only has to hold still.
function expectMarketReturn(
  result: Awaited<ReturnType<typeof record>>,
  landing: number,
  { first, opened }: { first?: Card | null; opened?: Card | null } = {},
) {
  const arrived = result.frames.filter((frame) => frame.heads[0] === h1["/market"])
  // One switch from the coin to Market, with no blank or second page after it.
  expect(finalFrames(result.frames, h1["/market"])).toHaveLength(arrived.length)
  for (const frame of arrived) {
    expect(frame.opening, `opening screen at ${frame.t} ms`).toBe(false)
    expect(Math.round(frame.scrollY), `scroll at ${frame.t} ms`).toBe(landing)
    expect(frame.firstCard?.opacity, `first card's opacity at ${frame.t} ms`).toBe(1)
    expect(frame.firstCard?.box, `first card's box at ${frame.t} ms`).toEqual(
      (first ?? arrived[0]!.firstCard)?.box,
    )
    // At the top of Market the first card is what the visitor sees.
    if (landing === 0)
      expect(frame.firstCard?.inView, `first card in view at ${frame.t} ms`).toBeGreaterThan(0)
    // After Back it is the card they opened: whole, at full strength and where it was.
    if (opened)
      expect(frame.openedCard, `opened card at ${frame.t} ms`).toEqual({
        opacity: 1,
        box: opened.box,
        inView: 1,
      })
  }
  expect(result.transitions).toBe(0)
  expect(result.fades).toEqual([])
  expectStill(result.frames)
}

test.describe("menu presses", () => {
  test(
    "after the warm-up show only the new page, from 40% to full in 400 ms",
    againWithoutAnswer(async ({ page, isMobile }) => {
      await open(page, "/?lang=en")
      for (const to of ["/market", "/profile", "/"] as const) {
        const result = await recordMenuPress(page, to, isMobile)
        await expect(page).toHaveURL(to + "?lang=en")
        expect(result.transitions).toBe(0)
        expect(result.fades).toEqual([400])
        expectCleanFrames(result.frames, h1[to])
        // The page replaces its opening screen under the same fade.
        expectFade(result, h1[to], true)
        expect(result.frames.at(-1)!.opening).toBe(false)
      }
    }),
  )

  test(
    "a page visited before fades again from memory, with no request after the warm-up",
    againWithoutAnswer(async ({ page, isMobile }) => {
      let payloads = 0
      page.on("request", (request) => {
        if (isMenuPayload(new URL(request.url()))) payloads++
      })
      await open(page, "/?lang=en")
      expect(payloads).toBe(2)
      for (const to of ["/market", "/", "/market", "/profile", "/market", "/"] as const) {
        const before = payloads
        const result = await recordMenuPress(page, to, isMobile)
        await expect(page).toHaveURL(to + "?lang=en")
        // A press that had to ask the server is the cold path, not this one.
        expect(payloads - before, `payload requests for ${to}`).toBe(0)
        expect(result.fades).toEqual([400])
        expectFade(result, h1[to], true)
        // Idle time after the commit, where the menu is warmed again.
        await page.waitForTimeout(500)
      }
      await page.waitForTimeout(1_500)
      expect(payloads).toBe(2)
    }),
  )

  test("before the warm-up the opening screen and the page that replaces it never fade", async ({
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
      await page.waitForTimeout(300)
      gate.resolve()
      await expect(page).toHaveURL("/market?lang=en")
    })
    expect(result.frames[0]!.opening || result.frames[0]!.heads[0] === h1["/"]).toBe(true)
    expect(result.frames.some((frame) => frame.opening)).toBe(true)
    expectCleanFrames(result.frames, h1["/market"])
    expectStill(result.frames)
    expect(result.fades).toEqual([])
  })

  for (const to of ["/", "/market", "/profile"] as const)
    test(`the ${h1[to]} heading stays in place from its first frame when leaving a coin`, async ({
      page,
      isMobile,
    }, testInfo) => {
      const response = Promise.withResolvers<void>()
      await page.route(
        (url) => url.pathname === to && isMenuPayload(url),
        async (route) => {
          await response.promise
          await route.continue().catch(() => {})
        },
      )
      await page.addInitScript(installRecorder)
      await page.goto("/coins/51?lang=en")
      await expect(page.locator("#coin-page").getByRole("heading", { level: 1 })).toBeVisible()
      await expect(page.locator(".account .sign-in")).toBeEnabled()

      await page.evaluate(() => (window as unknown as Recorder).motion.arm())
      try {
        await press(page, to, isMobile)
        // Let the opening heading render before the route payload can replace it.
        await page.waitForFunction((heading) => {
          const frame = (window as unknown as Recorder).motion.frames.at(-1)
          return frame?.opening && frame.heads[0] === heading && frame.opacity > 0
        }, h1[to])
      } finally {
        response.resolve()
      }
      await expect(page).toHaveURL(to + "?lang=en")
      await page.waitForFunction((heading) => {
        const frame = (window as unknown as Recorder).motion.frames.at(-1)
        return (
          frame?.heads[0] === heading &&
          !frame.opening &&
          frame.fadeTime === null &&
          frame.opacity === 1
        )
      }, h1[to])

      const frames = await page.evaluate(() => (window as unknown as Recorder).motion.stop())
      const isVisible = (frame: Frame) => frame.heads[0] === h1[to] && frame.opacity > 0
      const first = frames.findIndex(isVisible)
      expect(first).toBeGreaterThanOrEqual(0)
      const visible = frames.slice(first)
      expect(visible[0]!.opening).toBe(true)
      expect(visible.at(-1)!.opening).toBe(false)
      const tops = visible.map((frame) => {
        expect(isVisible(frame), `destination heading at ${frame.t} ms`).toBe(true)
        return frame.headingTop!
      })
      const movement = Math.max(...tops.map((top) => Math.abs(top - tops[0]!)))
      const summary = `${page.viewportSize()!.width}px ${to}: ${tops[0]} → ${tops.at(-1)} px, max movement ${movement} px (${tops.length} frames)`
      console.log(summary)
      await testInfo.attach("heading-position", {
        body: JSON.stringify(
          visible.map(({ t, headingTop, opening }) => ({ t, headingTop, opening })),
        ),
        contentType: "application/json",
      })
      expect(movement, summary).toBe(0)
    })

  test(
    "a press during a fade shows its page at full strength at once, and the next action moves",
    againWithoutAnswer(async ({ page }) => {
      await open(page, "/?lang=en")
      let clicks: Click[] = []
      const cut = await record(page, async () => {
        clicks = await pressInPage(page, [
          { press: "/profile" },
          { press: "/market", after: "motion" },
        ])
        await page.waitForURL("**/market?lang=en")
      })
      // The second press landed on the first press's running 400 ms fade and started none of its own.
      expect(clicks.map(({ running }) => running)).toEqual([[], [400]])
      expect(startedAfter(cut.starts, clicks[1]!)).toEqual([])
      expect(cut.transitions).toBe(0)
      for (const frame of cut.frames) expect(frame.heads).toHaveLength(1)
      expectStill(finalFrames(cut.frames, h1["/market"]))
      await expectMotionAgain(page)
    }),
  )

  test(
    "a burst after a cut stays still to its end, and the next action moves",
    againWithoutAnswer(async ({ page }) => {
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
      expect(clicks.map(({ running }) => running)).toEqual([[], [400], [], []])
      for (const [index, click] of clicks.slice(2).entries())
        expect(click.at - clicks[index + 1]!.at).toBeLessThan(200)
      // Nothing after the cut started a fade of its own, painted or not.
      expect(startedAfter(burst.starts, clicks[1]!)).toEqual([])
      for (const frame of burst.frames) expect(frame.heads).toHaveLength(1)
      expectStill(finalFrames(burst.frames, h1["/market"]))
      await expectMotionAgain(page)
    }),
  )

  test(
    "presses 50 ms apart after a cut stay still while the gaps stay under 200 ms",
    againWithoutAnswer(async ({ page }) => {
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
      expect(clicks[1]!.running).toEqual([400])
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
    }),
  )

  test("the last of rapid presses wins", async ({ page, isMobile }) => {
    await open(page, "/?lang=en")
    const result = await record(page, async () => {
      for (const to of ["/market", "/profile", "/market", "/"] as const) {
        await press(page, to, isMobile)
        await page.waitForTimeout(60)
      }
      const body = page.locator("#content:not([data-pending])")
      await expect(page).toHaveURL("/?lang=en")
      await expect(body.getByRole("heading", { level: 1 })).toHaveText(h1["/"])
      await body.evaluate(async (content) => {
        await Promise.allSettled(content.getAnimations().map((animation) => animation.finished))
        // Let the recorder sample the committed page after the final fade finishes or is canceled.
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        )
      })
    })
    await expect(page).toHaveURL("/?lang=en")
    await expect(page.locator("#main-navigation a[aria-current]")).toHaveAttribute(
      "data-locale-path",
      "/",
    )
    expect(result.transitions).toBe(0)
    for (const frame of result.frames) expect(frame.heads).toHaveLength(1)
    expect(result.frames.at(-1)).toMatchObject({
      heads: [h1["/"]],
      opening: false,
      fadeTime: null,
      opacity: 1,
      filter: "none",
    })
  })
})

for (const from of ["/", "/market"] as const)
  test.describe(`${from === "/" ? "Gacha" : "Market"} and a coin`, () => {
    test(
      "open, Back, Forward and the back link keep the page in place",
      againWithoutAnswer(async ({ page }) => {
        await open(page, from + "?lang=en")
        const card = page.locator(`${lists[from]} .prize`).nth(4)
        const href = (await card.getAttribute("href"))!
        await card.evaluate((link) => link.scrollIntoView({ block: "center" }))
        const left = await place(page, href)
        const coin = new URL(href, page.url()).href
        const listHead = h1[from]

        const recordOpen = from === "/market" ? recordCoinFade : recordWideFade
        const opened = await recordOpen(page, () => card.click())
        await expect(page).toHaveURL(coin)
        const coinHead = opened.frames.at(-1)!.heads[0]!
        expectCleanFrames(opened.frames, coinHead)
        if (narrow(page) && from === "/") expectStationaryArrival(opened)
        else {
          expect(opened.transitions).toBe(0)
          expectFade(opened, coinHead, false, narrow(page))
        }

        // Back to Market never fades.
        const recordBack = from === "/market" ? record : recordWideFade
        const back = await recordBack(page, () => page.goBack({ waitUntil: "commit" }))
        await expect(page).toHaveURL(new RegExp(`${from === "/" ? "/" : "/market"}\\?lang=en$`))
        expectCleanFrames(back.frames, listHead)
        if (from === "/market")
          expectMarketReturn(back, left.scroll, { first: left.firstCard, opened: left.openedCard })
        else if (narrow(page)) expectStationaryArrival(back)
        else expectFade(back, listHead)
        expect(Math.round(await page.evaluate(() => scrollY))).toBe(left.scroll)

        const forward = await recordWideFade(page, () => page.goForward({ waitUntil: "commit" }))
        await expect(page).toHaveURL(coin)
        expectCleanFrames(forward.frames, coinHead)
        if (narrow(page)) expectStationaryArrival(forward)
        else expectFade(forward, coinHead)

        const link = await record(page, () => page.locator("#content .back-link").click())
        await expect(page).toHaveURL(/\/market\?lang=en$/)
        expectCleanFrames(link.frames, h1["/market"])
        expectMarketReturn(link, 0)
      }),
    )
  })

for (const reducedMotion of ["no-preference", "reduce"] as const)
  for (const from of ["/", "/market"] as const)
    test(`a coin opened from any depth of ${from === "/" ? "Gacha" : "Market"} starts at its top (${reducedMotion})`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ reducedMotion })
      await open(page, from + "?lang=en")
      // The list's own top, a position the coin's page is long enough to keep, and a card far down.
      for (const depth of ["deep", "slightly scrolled", "top"] as const) {
        const card = page.locator(`${lists[from]} .prize:not(.gone)`).nth(depth === "deep" ? 20 : 0)
        await card.evaluate((link, depth) => {
          if (depth === "deep") link.scrollIntoView({ block: "center" })
          else scrollTo(0, depth === "top" ? 0 : 40)
        }, depth)
        const left = await page.evaluate(() => Math.round(scrollY))
        if (depth === "deep") expect(left).toBeGreaterThan(1000)
        else expect(left).toBe(depth === "top" ? 0 : 40)
        // Pressed in the page near the top: Playwright's own click could first scroll the card into view.
        const opened = await record(page, () =>
          depth === "deep" ? card.click() : card.evaluate((link: HTMLElement) => link.click()),
        )
        await expect(page.locator("#coin-page")).toBeVisible()
        const shown = opened.frames.filter(({ backLink }) => backLink)
        await testInfo.attach(`coin opened from ${depth}, scrolled ${left}`, {
          contentType: "application/json",
          body: JSON.stringify(shown.map(({ t, scrollY, backLink }) => ({ t, scrollY, backLink }))),
        })
        expect(shown.length).toBeGreaterThan(0)
        // Soft, so each depth reports its own frames even when an earlier one is off.
        const off = shown
          .filter(
            ({ scrollY, backLink }) =>
              scrollY !== 0 ||
              backLink!.top < backLink!.headerBottom ||
              backLink!.pressable === false,
          )
          .map(({ t, scrollY, backLink }) => ({ t, scrollY, ...backLink }))
        expect
          .soft(off, `frames away from the coin's top, opened from ${depth} at ${left}`)
          .toEqual([])
        expect.soft(shown.at(-1)!.backLink!.pressable, `settled link, from ${depth}`).toBe(true)

        await page.goBack({ waitUntil: "commit" })
        await expect(page.locator(lists[from])).toBeVisible()
        // Back restores the exact position; Gacha then settles 1 px further once its live values are in.
        await expect
          .poll(() => page.evaluate((y) => Math.abs(scrollY - y), left))
          .toBeLessThanOrEqual(1)
        await page.waitForTimeout(300)
      }
    })

for (const reducedMotion of ["no-preference", "reduce"] as const)
  for (const from of ["/", "/market"] as const)
    test(`Forward to a coin opened from deep in ${from === "/" ? "Gacha" : "Market"} lands where it was left and stays (${reducedMotion})`, async ({
      page,
      isMobile,
    }) => {
      // At the project's 1000 px the unfinished page already reaches this far, and nothing could move it.
      if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 })
      await page.emulateMedia({ reducedMotion })
      await open(page, from + "?lang=en")
      const card = page.locator(`${lists[from]} .prize:not(.gone)`).nth(20)
      await card.evaluate((link) => link.scrollIntoView({ block: "center" }))
      await card.click()
      await expect(page.locator("#coin-page .chart-line")).toBeVisible()
      // The coin's top, and near its end, which only the finished page is long enough to reach.
      for (const place of ["top", "near the end"] as const) {
        const left = await page.evaluate((place) => {
          const end = document.documentElement.scrollHeight - innerHeight
          scrollTo(0, place === "top" ? 0 : Math.floor(end - 5))
          return scrollY
        }, place)
        if (place !== "top") expect(left).toBeGreaterThan(0)
        await page.waitForTimeout(300)
        await page.goBack({ waitUntil: "commit" })
        await expect(page.locator(lists[from])).toBeVisible()
        await page.waitForTimeout(300)
        const { frames } = await record(page, () => page.goForward({ waitUntil: "commit" }))
        await expect(page.locator("#coin-page .chart-line")).toBeVisible()
        const shown = frames.filter(({ backLink }) => backLink)
        expect(shown.length).toBeGreaterThan(0)
        expect
          .soft(
            shown
              .filter(({ scrollY }) => Math.abs(scrollY - left) > 1)
              .map(({ t, scrollY }) => ({ t, scrollY })),
            `frames away from ${left}, left at ${place}`,
          )
          .toEqual([])
        if (place === "top") {
          const { top, headerBottom, pressable } = shown.at(-1)!.backLink!
          expect.soft(top).toBeGreaterThanOrEqual(headerBottom)
          expect.soft(pressable).toBe(true)
        }
      }
    })

for (const reducedMotion of ["no-preference", "reduce"] as const)
  test(`from deep in Market, a coin's Back and body link show the cards in place (${reducedMotion})`, async ({
    page,
  }) => {
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text())
    })
    await page.emulateMedia({ reducedMotion })
    await open(page, "/market?lang=en")
    const top = await place(page)
    // A sold-out card is dimmed on purpose, so open one that is not.
    const href = (await page
      .locator(".market-catalog .prize:not(.gone)")
      .nth(30)
      .getAttribute("href"))!
    const card = page.locator(`.market-catalog .prize[href="${href}"]`)
    await card.evaluate((link) => link.scrollIntoView({ block: "center" }))
    const left = await place(page, href)
    expect(left.scroll).toBeGreaterThan(1000)
    // The first card is off screen here: only the opened one shows what the visitor sees.
    expect(left.firstCard?.inView).toBe(0)
    expect(left.openedCard).toMatchObject({ opacity: 1, inView: 1 })
    const openCoin = async () => {
      await card.click()
      await expect(page.locator("#coin-page")).toBeVisible()
      await page.waitForTimeout(400)
    }

    await openCoin()
    const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
    await expect(page).toHaveURL("/market?lang=en")
    expectCleanFrames(back.frames, h1["/market"])
    expectMarketReturn(back, left.scroll, { first: left.firstCard, opened: left.openedCard })

    await openCoin()
    const link = await record(page, () => page.locator("#content .back-link").click())
    await expect(page).toHaveURL("/market?lang=en")
    expectCleanFrames(link.frames, h1["/market"])
    expectMarketReturn(link, 0, { first: top.firstCard })
    expect(errors).toEqual([])
  })

for (const reducedMotion of ["no-preference", "reduce"] as const)
  test(`a coin's body link lands at the top of Market from any scroll position (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion })
    await open(page, "/market?lang=en")
    // At 1 px and 65 px Market's top is still in view, which alone must not count as having arrived there; the last one
    // is the end of the page.
    for (const offset of [1, 65, Infinity]) {
      await page.locator(".market-catalog .prize").first().click()
      await expect(page.locator("#coin-page")).toBeVisible()
      await page.waitForTimeout(400)
      const left = await page.evaluate((y) => {
        scrollTo(0, Math.min(y, document.documentElement.scrollHeight))
        return Math.round(scrollY)
      }, offset)
      if (Number.isFinite(offset)) expect(left).toBe(offset)
      else expect(left).toBeGreaterThan(65)
      // Pressed in the page: Playwright's own click would first scroll the link back into view.
      const link = await record(page, () =>
        page.locator("#content .back-link").evaluate((node: HTMLElement) => node.click()),
      )
      await expect(page).toHaveURL("/market?lang=en")
      expectMarketReturn(link, 0)
      // The coin never jumps to its own top before Market replaces it.
      for (const frame of link.frames)
        if (frame.heads[0] !== h1["/market"])
          expect(Math.round(frame.scrollY), `coin scroll at ${frame.t} ms`).toBe(left)
    }
  })

// The answers Market can get about who holds the coins. The page's own request decides, not the server's index.
const everyCoin = Array.from({ length: 100 }, (_, index) => index + 1)
const ownership = {
  unavailable: null,
  "all in gacha": everyCoin,
  "half drawn": everyCoin.slice(50),
}
const answerOwnership = (page: Page, available: number[] | null, ready = Promise.resolve()) =>
  page.route("**/api/v3/inventory?*", async (route) => {
    await ready
    await route.fulfill(
      available
        ? { json: { index: { indexedAt: 1, pool: { seeded: 100, availableSerials: available } } } }
        : { status: 503, json: { error: "Unavailable" } },
    )
  })

for (const lang of ["en", "ja", "zh-CN", "ko"] as const)
  test(`the Market list and its cards keep their place and whole text whatever the index answers (${lang})`, async ({
    page,
    isMobile,
  }) => {
    const cards = () =>
      page.locator(".market-catalog .prize").evaluateAll((links) =>
        links.map((card) => {
          const box = card.getBoundingClientRect()
          const { paddingRight, paddingBottom } = getComputedStyle(card)
          const outside = [...card.querySelectorAll(".prize-name, .prize-left, [data-pool-odds]")]
            .filter((element) => element.textContent)
            .filter((element) => {
              const range = document.createRange()
              range.selectNodeContents(element)
              const text = range.getBoundingClientRect()
              return (
                text.right > box.right - parseFloat(paddingRight) + 0.5 ||
                text.bottom > box.bottom - parseFloat(paddingBottom) + 0.5
              )
            })
          return {
            height: Math.round(box.height * 10) / 10,
            outside: outside.map((element) => element.textContent),
          }
        }),
      )
    // The failed read's message lies between the list's heading and its filters.
    const message = () =>
      page.evaluate(() => {
        const range = document.createRange()
        range.selectNodeContents(document.getElementById("market-fresh")!)
        const text = range.getBoundingClientRect()
        const filters = document.querySelector(".coin-filters .chip")!.getBoundingClientRect()
        return {
          lines: Math.round(text.height / 16.8),
          left: text.left,
          right: innerWidth - text.right,
          gap: filters.top - text.bottom,
        }
      })
    const listTop = () =>
      page.locator(".market-catalog .prizes").evaluate((list) => list.getBoundingClientRect().top)
    // Only a phone's card is narrow enough to wrap its status; the failed read's message shows at every width.
    for (const width of isMobile ? [390, 360] : [1440]) {
      await page.setViewportSize({ width, height: isMobile ? 664 : 900 })
      for (const [answer, available] of Object.entries(ownership)) {
        const ready = Promise.withResolvers<void>()
        await answerOwnership(page, available, ready.promise)
        await page.goto("/market?lang=" + lang)
        await page.evaluate(() => document.fonts.ready)
        const status = page.locator(".market-catalog .prize-left").first()
        await expect(status).toHaveText("—")
        const before = await cards()
        expect(before).toHaveLength(100)
        const top = await listTop()
        ready.resolve()
        await expect(status).not.toHaveText("—")
        const after = await cards()
        expect
          .soft(
            after.map(({ height }) => height),
            `card heights at ${width}px, ${answer}`,
          )
          .toEqual(before.map(({ height }) => height))
        expect
          .soft(
            after.flatMap(({ outside }) => outside),
            `text outside its card at ${width}px, ${answer}`,
          )
          .toEqual([])
        expect.soft(await listTop(), `the list's top at ${width}px, ${answer}`).toBeCloseTo(top, 1)
        if (!available) {
          await expect(page.locator("#market-fresh")).not.toBeEmpty()
          const normal = await message()
          expect.soft(normal.lines).toBe(1)
          expect.soft(Math.min(normal.left, normal.right)).toBeGreaterThanOrEqual(16)
          expect.soft(normal.gap, `message to filters at ${width}px`).toBeGreaterThan(7)
          // Enlarged text moves the filters down instead of covering them.
          await page
            .locator("#market-fresh")
            .evaluate((element) => (element.style.fontSize = "24px"))
          expect
            .soft((await message()).gap, `enlarged message to filters at ${width}px`)
            .toBeGreaterThan(7)
        }
        await page.unrouteAll({ behavior: "wait" })
      }
    }
  })

test("with ownership unavailable, Back from a coin shows the cards in place", async ({ page }) => {
  await answerOwnership(page, null)
  await open(page, "/market?lang=en")
  await expect(page.locator(".market-catalog .prize-left").first()).toHaveText(
    "Ownership unavailable",
  )
  const card = page.locator(".market-catalog .prize").nth(30)
  const href = (await card.getAttribute("href"))!
  await card.evaluate((link) => link.scrollIntoView({ block: "center" }))
  const left = await place(page, href)
  expect(left.scroll).toBeGreaterThan(1000)
  await card.click()
  await expect(page.locator("#coin-page")).toBeVisible()
  await page.waitForTimeout(400)
  const back = await record(page, () => page.goBack({ waitUntil: "commit" }))
  await expect(page).toHaveURL("/market?lang=en")
  expectMarketReturn(back, left.scroll, { first: left.firstCard, opened: left.openedCard })
  expect(Math.round(await page.evaluate(() => scrollY))).toBe(left.scroll)
})

test("Gacha keeps its list in place through sign-in, the cost, a short balance and Back from a coin", async ({
  page,
  isMobile,
}) => {
  const { control } = await serve(page)
  control.balance = 0
  const cost = Promise.withResolvers<void>()
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    if (route.request().postDataJSON().method === "getMinimumBalanceForRentExemption")
      await cost.promise
    await route.fallback()
  })
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 })
  // From the first frame that has a card, in every document and every opening screen.
  await page.addInitScript(() => {
    const seen = { tops: [] as number[], shifts: [] as string[] }
    Object.assign(window, { seen })
    const look = () => {
      const card = document.querySelector(".market .prize")
      if (
        card?.getClientRects().length &&
        !document.documentElement.matches(":active-view-transition")
      )
        seen.tops.push(card.getBoundingClientRect().top + scrollY)
      requestAnimationFrame(look)
    }
    look()
    if (PerformanceObserver.supportedEntryTypes.includes("layout-shift"))
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          for (const { node } of (entry as PerformanceEntry & { sources: { node?: Node }[] })
            .sources) {
            const element = node instanceof Element ? node : node?.parentElement
            // The header trades its sign-in button for the account. The page under it must not move.
            if (!element?.closest(".site-header"))
              seen.shifts.push(element?.outerHTML.slice(0, 80) ?? "a removed element")
          }
      }).observe({ type: "layout-shift", buffered: true })
  })
  const read = () =>
    page.evaluate(() => {
      const { seen } = window as unknown as { seen: { tops: number[]; shifts: string[] } }
      const { tops, shifts } = seen
      Object.assign(seen, { tops: [], shifts: [] })
      return { low: Math.min(...tops), high: Math.max(...tops), shifts }
    })
  const action = page.locator("#m-action")
  const steady = async (step: string) => {
    await page.waitForTimeout(400)
    const { low, high, shifts } = await read()
    expect.soft(high - low, `the list moves ${step}`).toBeLessThanOrEqual(1)
    expect.soft(shifts, `layout shifts ${step}`).toEqual([])
    return low
  }
  await page.goto("/?lang=en&signer=injected")
  await expect(page.locator("main .prizes .sk, #m-recent .sk")).toHaveCount(0)
  const top = await steady("while the page loads")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await steady("after signing in")
  cost.resolve()
  await expect(action.locator(".network-cost .sk")).toHaveCount(0)
  await steady("when the cost arrives")
  await action.getByRole("button").click()
  await expect(page.getByRole("dialog", { name: "Add SOL" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator("dialog[open]")).toHaveCount(0)
  await expect(action.getByRole("button")).toHaveText("Draw now")
  await steady("around a balance that is too low")

  const card = page.locator(".market .prize:not(.gone)").nth(20)
  await card.evaluate((link) => link.scrollIntoView({ block: "center" }))
  const place = () => card.evaluate((link) => link.getBoundingClientRect().top)
  const left = await place()
  await card.click()
  await expect(page.locator("#coin-page")).toBeVisible()
  await page.waitForTimeout(400)
  await read()
  await page.goBack({ waitUntil: "commit" })
  await expect(action.getByRole("button")).toHaveText("Draw now")
  await expect(action.locator(".network-cost .sk")).toHaveCount(0)
  expect.soft(await steady("after Back from a coin")).toBeCloseTo(top, 0)
  expect.soft(Math.abs((await place()) - left)).toBeLessThanOrEqual(1)

  await page.evaluate(() => scrollTo(0, 0))
  await press(page, "/market", isMobile)
  await expect(page.locator(".market-catalog")).toBeVisible()
  await page.waitForTimeout(400)
  await read()
  await press(page, "/", isMobile)
  await expect(action.getByRole("button")).toHaveText("Draw now")
  await expect(action.locator(".network-cost .sk")).toHaveCount(0)
  expect.soft(await steady("after a menu press, from its opening screen on")).toBeCloseTo(top, 0)
})

test("a link to the page on screen keeps its position", async ({ page, isMobile }) => {
  await open(page, "/?lang=en")
  // At 40 px the page's top is still in view, so a navigation to it would now move it to 0.
  await page.evaluate(() => scrollTo(0, 40))
  for (const act of [
    () => page.locator(".site-header .brand").click(),
    () => press(page, "/", isMobile),
  ]) {
    const { frames } = await record(page, act)
    expect(new Set(frames.map((frame) => Math.round(frame.scrollY)))).toEqual(new Set([40]))
  }
})

// In the page: writes on the document how it was revealed, "still" or the motion of its body.
function reportReveal() {
  window.addEventListener("pagereveal", (event) => {
    const report = (motion: string) => {
      document.documentElement.dataset.revealed = motion
    }
    const fades = () => {
      const bodies = document
        .getAnimations()
        .flatMap(({ effect }) =>
          effect instanceof KeyframeEffect && effect.pseudoElement?.includes("(route-content)")
            ? [`${effect.pseudoElement} ${Number(effect.getTiming().duration)}`]
            : [],
        )
      report(bodies.sort().join(", "))
    }
    if (event.viewTransition) void event.viewTransition.ready.then(fades, () => report("still"))
    else report("still")
  })
}

test("a full document load from a coin to Market shows it at once", async ({ page }) => {
  // Before hydration, or with target=_self, the browser loads a new document.
  await page.addInitScript(reportReveal)
  await page.goto("/market?lang=en")
  test.skip(!(await page.evaluate(() => "onpagereveal" in window)), "No document transitions")
  const revealed = page.locator("html[data-revealed]")
  const load = async (selector: string) => {
    const link = page.locator(selector).first()
    await link.evaluate((node) => node.setAttribute("target", "_self"))
    await link.click()
  }
  const openCoin = async () => {
    await load(".market-catalog .prize")
    await expect(page.locator("#coin-page")).toBeVisible()
  }
  const arrival = async () => {
    await expect(page).toHaveURL("/market?lang=en")
    await expect(page.locator(".market-catalog .prize").first()).toBeVisible()
    return revealed.getAttribute("data-revealed")
  }
  await openCoin()
  await page.goBack()
  expect(await arrival()).toBe("still")
  await openCoin()
  await page.locator("#content .back-link").evaluate((link: HTMLAnchorElement) => {
    scrollTo(0, 65)
    link.target = "_self"
    link.click()
  })
  expect(await arrival()).toBe("still")
  expect(await page.evaluate(() => scrollY)).toBe(0)
  // While the page starts, React stops a press before it reaches window.
  await openCoin()
  await page.locator("#content .back-link").evaluate((link: HTMLAnchorElement) => {
    document.addEventListener("click", (event) => event.stopPropagation(), { once: true })
    link.target = "_self"
    link.click()
  })
  expect(await arrival()).toBe("still")
  await openCoin()
  await load('#main-navigation a[data-locale-path="/market"]')
  expect(await arrival()).toBe("still")
})

test("leaving a coin by its body link before the first frame shows Market at once", async ({
  page,
}) => {
  const held = Promise.withResolvers<void>()
  await page.route("**/held.css", async (route) => {
    await held.promise
    await route.fulfill({ contentType: "text/css", body: "" })
  })
  // A stylesheet that has not arrived keeps the coin from its first frame.
  await page.route("**/coins/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback()
    const response = await route.fetch()
    const html = await response.text()
    const body = html.replace("</head>", '<link rel="stylesheet" href="/held.css"></head>')
    await route.fulfill({ response, body })
  })
  await page.addInitScript(reportReveal)
  await page.addInitScript(() => {
    if (!location.pathname.startsWith("/coins/")) return
    let revealed = false
    window.addEventListener("pagereveal", () => (revealed = true))
    window.addEventListener("pageswap", () =>
      sessionStorage.setItem("left", revealed ? "after a frame" : "before a frame"),
    )
  })
  try {
    await page.goto("/market?lang=en")
    test.skip(!(await page.evaluate(() => "onpagereveal" in window)), "No document transitions")
    const card = page.locator(".market-catalog .prize").first()
    await card.evaluate((link) => link.setAttribute("target", "_self"))
    await card.click({ noWaitAfter: true })
    const link = page.locator("#content .back-link")
    await link.waitFor({ state: "attached" })
    await link.evaluate((link: HTMLAnchorElement) => {
      link.target = "_self"
      link.click()
    })
    const left = await page.waitForFunction(
      () => location.pathname === "/market" && sessionStorage.getItem("left"),
    )
    expect(await left.jsonValue()).toBe("before a frame")
    await expect(page.locator("html[data-revealed]")).toHaveAttribute("data-revealed", "still")
  } finally {
    held.resolve()
  }
})

test("the restored Gacha draw bar stays above the bottom tabs throughout the menu entrance", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile)
  await open(page, "/?lang=en")
  await page.evaluate(() => scrollTo(0, 900))
  const bar = page.locator("#draw-bar")
  await expect(bar).toBeVisible()
  const bounds = (await bar.boundingBox())!
  await record(page, () => press(page, "/market", true))
  await expect(page).toHaveURL("/market?lang=en")
  const restored = await record(
    page,
    async () => {
      await page.goBack()
      await expect(page).toHaveURL("/?lang=en")
      // Scroll can be restored before the draw bar's observer reveals it in a frame.
      await page.waitForFunction((heading) => {
        const { motion } = window as unknown as Recorder
        const frame = motion.frames.at(-1)
        return (
          frame?.heads[0] === heading &&
          !frame.opening &&
          frame.drawBar.length > 0 &&
          frame.fadeTime === null
        )
      }, h1["/"])
    },
    0,
  )
  expect(await page.evaluate(() => scrollY)).toBe(900)
  const visible = restored.frames.filter(
    (frame) => frame.heads[0] === h1["/"] && frame.drawBar.length,
  )
  expect(visible.length).toBeGreaterThan(0)
  for (const frame of visible) {
    expect(frame.drawBar).toEqual([bounds.x, bounds.y, bounds.width, bounds.height])
    expect(frame.drawBar[1]! + frame.drawBar[3]!).toBe(frame.tabs[1])
    expect(frame.barOpacity).toBeCloseTo(frame.opacity, 2)
  }
  await expect(bar).toBeVisible()
})

test(
  "a coin pressed on a menu page's opening screen moves as a coin, not as the menu press",
  againWithoutAnswer(async ({ page }) => {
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
    const coin = new URL((await card.getAttribute("href"))!, page.url()).href
    const result = await recordWideFade(page, async () => {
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
    if (narrow(page)) expectStationaryArrival(result)
    else {
      expect(result.transitions).toBe(0)
      expect(result.fades).toEqual([120])
      expectFade(result, coinHead)
    }
  }),
)

test(
  "a press from a coin to a menu page fades like any menu press",
  againWithoutAnswer(async ({ page, isMobile }) => {
    await open(page, "/market?lang=en")
    await page.locator(".market-catalog .prize").first().click()
    await expect(page.locator("#coin-page")).toBeVisible()
    await page.waitForTimeout(400)
    const result = await recordMenuPress(page, "/profile", isMobile)
    await expect(page).toHaveURL("/profile?lang=en")
    expect(result.transitions).toBe(0)
    expectCleanFrames(result.frames, h1["/profile"])
    expectFade(result, h1["/profile"], true)
    expect(result.fades).toEqual([400])
  }),
)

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
  test(
    `Back or Forward during a coin's motion shows its page at once${native ? ", also after a swipe" : ""}`,
    againWithoutAnswer(async ({ page }) => {
      // On a phone only a coin opened from Market moves. A wide window also fades Back to Gacha, which Forward can
      // interrupt. Back to Market has no motion to cut.
      const from = narrow(page) ? "/market" : "/"
      await open(page, from + "?lang=en")
      const card = page.locator(`${lists[from]} .prize`).first()
      const coin = new URL((await card.getAttribute("href"))!, page.url()).href
      if (native)
        await page.evaluate(() =>
          Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", {
            get: () => true,
          }),
        )
      const back = await record(page, async () => {
        await whileMoving(page, "back", "/coins/", () => card.click())
        await page.waitForURL(from + "?lang=en")
      })
      for (const frame of back.frames) {
        expect(frame.heads).toHaveLength(1)
        if (frame.snapshot) expect(frame.snapshot.old).toBe(false)
      }
      // From the frame after the coin was last on screen, if it ever was.
      const returned = back.frames.map(({ heads }) => heads[0] !== h1[from]).lastIndexOf(true) + 1
      expect(back.frames.length - returned).toBeGreaterThan(0)
      expectStill(back.frames.slice(returned))

      // Forward right after the next Back, while it still moves on a wide window.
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
      // A slow runner can still show the coin's fade. It ends before the recording, so Forward cuts Back's own fade.
      await page.evaluate(async () => {
        const fades = document.getElementById("content")!.getAnimations()
        await Promise.allSettled(fades.map(({ finished }) => finished))
      })
      const forward = await record(page, async () => {
        if (narrow(page)) {
          await page.goBack({ waitUntil: "commit" })
          await expect(page.locator(lists[from])).toBeVisible()
          await page.evaluate(() => history.forward())
        } else {
          await whileMoving(page, "forward", from, () => page.evaluate(() => history.back()))
        }
        await page.waitForURL(coin)
      })
      const arrived = forward.frames.map(({ heads }) => heads[0] === h1[from]).lastIndexOf(true) + 1
      expect(forward.frames.length - arrived).toBeGreaterThan(0)
      expect(forward.transitions).toBe(0)
      expectStill(forward.frames.slice(arrived))

      // A later body link returns to the top of Market at full strength.
      const again = await record(page, () => page.locator("#content .back-link").click())
      await expect(page).toHaveURL(/\/market\?lang=en$/)
      expectMarketReturn(again, 0)
      await expectMotionAgain(page)
    }),
  )

test("Back during a coin's motion after a language change still shows the list at once", async ({
  page,
}) => {
  await open(page, "/market?lang=en")
  // The language switch replaces the history entry without the router's state, so Back cannot restore a snapshot
  // and the router plans the page a second time.
  await openLanguageMenu(page)
  await page.locator("#site-menu-panel").getByRole("menuitem", { name: "日本語" }).click()
  await page.keyboard.press("Escape")
  await expect(page).toHaveURL("/market?lang=ja")
  await page.waitForTimeout(400)
  const list = (await page.locator("#content h1").first().textContent())!
  const back = await record(page, async () => {
    const card = page.locator(".market-catalog .prize").first()
    await whileMoving(page, "back", "/coins/", () => card.click())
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

  test("without View Transitions, menus and coins change at once", async ({ page, isMobile }) => {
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
  const sameDocument = await markDocument(page)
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
  expect(await sameDocument()).toBe(true)
  expect(privy).toEqual([])
  if (measured)
    expect(await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts)).toEqual(
      [],
    )
})

// The file with the shell's components. React waits for it to hydrate the menu, so until then a press on the menu is
// the browser's own navigation.
function shellFile() {
  const manifest: Manifest = JSON.parse(readFileSync("dist/client/.vite/manifest.json", "utf8"))
  const shell = Object.entries(manifest).find(
    ([name, { dynamicImports }]) =>
      name.startsWith("virtual:vinext-client-reference-group") &&
      dynamicImports?.includes("src/edition/market.ts"),
  )
  return "/" + shell![1].file
}

// Answers the shell's file when, and as, the test says.
async function holdShell(page: Page) {
  const file = shellFile()
  const holding = () => Promise.withResolvers<"load" | "fail">()
  let answer = holding()
  let cancelled = 0
  page.on("requestfailed", (request) => {
    if (new URL(request.url()).pathname === file) cancelled++
  })
  await page.route(
    (url) => url.pathname === file,
    async (route) => {
      const outcome = await answer.promise
      // A request the browser has cancelled by now takes no answer.
      await (
        outcome === "load" ? route.continue() : route.fulfill({ status: 503, body: "" })
      ).catch(() => {})
    },
  )
  return {
    cancelled: () => cancelled,
    answer: (outcome: "load" | "fail") => answer.resolve(outcome),
    hold: () => {
      answer = holding()
    },
  }
}

type MenuPress = {
  press: number
  // The links that look like the current page did before the press, and those that look like the others did.
  selected: string[]
  plain: string[]
  // The link screen readers hear as the current page.
  current: string | null
  moved: boolean
  // Whether React has started on the document, and whether it has reached the link and replaced the history entry.
  hydrating: boolean
  started: boolean
  // Whether the click came back up to window. React keeps a click on a link it has not reached.
  bubbled: boolean
  acted: boolean
  // Whether the browser was about to draw this, or a timer looked.
  drawn: boolean
}
type OwnAction = { act: "stop" | "back"; after: "the press" | "the start-up" }
const menuPress = "menu press "

// Reports the look of the menu in every frame after a press on it. WebKit draws no frame while a page is pending, so a
// timer reports too. `own` is what the page then does by itself.
function reportMenuPress({ prefix, own }: { prefix: string; own?: OwnAction }) {
  const has = (node: object, name: string) => Object.keys(node).some((key) => key.startsWith(name))
  const links = () => [...document.querySelectorAll<HTMLAnchorElement>("#main-navigation a")]
  const look = (link: Element) =>
    [link, link.querySelector(".tab-icon")!]
      .map((element) => getComputedStyle(element))
      .map((style) => [style.color, style.backgroundColor, style.boxShadow].join())
      .join()
  const place = () => JSON.stringify(links().map((link) => link.getBoundingClientRect()))
  let press = 0
  let bubbled = false
  let replaced = false
  // Init scripts run before the page's own, so this sees the menu as it was before the press.
  window.addEventListener(
    "click",
    (event) => {
      const link = event.target instanceof Element && event.target.closest("#main-navigation a")
      // In WebKit the page repeats the press by itself after a frame.
      if (!link || !event.isTrusted) return
      const mine = ++press
      bubbled = false
      replaced = false
      let reports = 0
      let acted = false
      const chosen = look(links().find((each) => each.ariaCurrent)!)
      const other = look(links().find((each) => !each.ariaCurrent && each !== link)!)
      const placed = place()
      const hydrating = has(document, "_reactListening")
      const report = (drawn: boolean) => {
        const paths = (wanted: string) =>
          links()
            .filter((each) => look(each) === wanted)
            .map((each) => each.dataset.localePath)
        const started = has(link, "__reactProps$") && replaced
        console.debug(
          prefix +
            JSON.stringify({
              press,
              selected: paths(chosen),
              plain: paths(other),
              current: links().find((each) => each.ariaCurrent)?.dataset.localePath ?? null,
              moved: place() !== placed,
              hydrating,
              started,
              bubbled,
              acted,
              drawn,
            }),
        )
        if (!own || acted || (own.after === "the start-up" && !started) || ++reports < 10) return
        acted = true
        if (own.act === "stop") window.stop()
        else history.back()
      }
      const timer = setInterval(() => (mine === press ? report(false) : clearInterval(timer)), 20)
      const frame = () => {
        if (mine !== press) return
        report(true)
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    },
    { capture: true },
  )
  window.addEventListener("click", () => {
    bubbled = true
  })
  const replace = history.replaceState.bind(history)
  history.replaceState = (...args) => {
    replaced = true
    replace(...args)
  }
}

// Chromium answers no question about a page while the document it asked for is held, so the page reports by itself.
async function watchMenuPress(page: Page, own?: OwnAction) {
  const reports: MenuPress[] = []
  page.on("console", (message) => {
    const text = message.text()
    if (text.startsWith(menuPress)) reports.push(JSON.parse(text.slice(menuPress.length)))
  })
  await page.addInitScript(reportMenuPress, { prefix: menuPress, own })
  return reports
}

// Holds the document a menu press asks for until the test answers it.
async function holdDocument(page: Page, path: MenuPath) {
  const requested = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<"page" | "no content" | "failed">()
  await page.route(
    (url) => url.pathname === path && !url.searchParams.has("_rsc"),
    async (route) => {
      requested.resolve()
      const outcome = await answer.promise
      await (
        outcome === "page"
          ? route.continue()
          : outcome === "failed"
            ? route.abort("failed")
            : route.fulfill({ status: 204 })
      ).catch(() => {})
    },
  )
  return { requested: requested.promise, answer: answer.resolve }
}

test.describe("a menu press before the page has started", () => {
  const profileOnly = { selected: ["/profile"], plain: ["/", "/market"], current: "/market" }
  const marketOnly = { selected: ["/market"], current: "/market" }

  // `nothing` holds every script. `hydrating` lets React start and holds the components it waits for.
  // `painted` holds only the run of those components: while their file is on its way, WebKit can keep the page
  // unpainted, and then no press reaches it.
  async function openEarly(page: Page, start: "nothing" | "hydrating" | "painted" = "hydrating") {
    const shell = await holdShell(page)
    const scripts = Promise.withResolvers<void>()
    if (start === "nothing")
      await page.route("**/*", async (route) => {
        if (route.request().resourceType() !== "script") return route.fallback()
        await scripts.promise
        await route.fallback().catch(() => {})
      })
    if (start === "painted") {
      const file = shellFile()
      await page.exposeFunction("shellMayRun", () => scripts.promise)
      await page.route(
        (url) => url.pathname === file,
        async (route) => {
          const response = await route.fetch()
          const body = "await window.shellMayRun()\n" + (await response.text())
          await route.fulfill({ response, body })
        },
      )
    }
    await page.goto("/market?lang=en", { waitUntil: "commit" })
    await expect(page.locator('#main-navigation a[data-locale-path="/profile"]')).toBeVisible()
    if (start !== "nothing")
      await page.waitForFunction(() =>
        Object.keys(document).some((name) => name.startsWith("_reactListening")),
      )
    return () => {
      scripts.resolve()
      shell.answer("load")
    }
  }

  for (const [start, input] of [
    ["nothing", "pointer"],
    ["hydrating", "pointer"],
    ["hydrating", "Enter"],
  ] as const)
    test(`shows at once and stays until the next page (${start}, ${input})`, async ({
      page,
      browserName,
      isMobile,
    }) => {
      const reports = await watchMenuPress(page)
      const profile = await holdDocument(page, "/profile")
      const load = await openEarly(page, start)
      try {
        if (input === "Enter") {
          await page.locator('#main-navigation a[data-locale-path="/profile"]').focus()
          await page.keyboard.press("Enter")
        } else await press(page, "/profile", isMobile)
        await profile.requested
        await expect.poll(() => reports.length).toBeGreaterThan(10)
        expect(reports.at(-1)).toMatchObject({
          hydrating: start === "hydrating",
          started: false,
          bubbled: start === "nothing",
        })
        // WebKit cancels the held scripts as it leaves, so its start-up ends here. In Chromium the page goes on, and
        // replaces the history entry, which reports the pending page as aborted.
        if (browserName === "chromium") {
          load()
          await expect.poll(() => reports.at(-1)!.started).toBe(true)
          const sofar = reports.length
          await expect.poll(() => reports.length).toBeGreaterThan(sofar + 10)
        }
        profile.answer("page")
        await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible()
        expect(
          reports.some(({ drawn }) => drawn),
          "the browser draws the mark before the next page",
        ).toBe(true)
        for (const report of reports) expect(report).toMatchObject({ ...profileOnly, moved: false })
        load()
        await page.goBack()
        await expect(page.locator(".account .sign-in")).toBeEnabled()
        await expect(page.locator("#main-navigation [data-opening]")).toHaveCount(0)
      } finally {
        load()
        profile.answer("page")
      }
    })

  test("a press held while the page starts opens its page on release", async ({
    page,
    isMobile,
  }) => {
    const load = await openEarly(page, "painted")
    try {
      const menu = page.locator("#main-navigation")
      // On what the link shows: WebKit loses the click when the start-up replaces the part under the press. The phone's
      // menu shows only icons, the header only text.
      const part = isMobile ? "the icon" : "the text"
      const pressed = menu
        .locator('a[data-locale-path="/"]')
        .locator(isMobile ? "svg" : "[data-copy]")
      await pressed.evaluate((node, part) => {
        const started = () =>
          document.getElementById("main-navigation")!.hasAttribute("data-routed")
        const presses: string[] = []
        for (const type of ["mousedown", "mouseup"])
          window.addEventListener(
            type,
            ({ target }) =>
              presses.push(
                `${type} on ${target === node ? part : "another element"}, started ${started()}`,
              ),
            // React stops a press on a part it has not started yet.
            { capture: true },
          )
        Object.assign(window, { presses })
      }, part)
      const { x, y, width, height } = (await pressed.boundingBox())!
      await page.mouse.move(x + width / 2, y + height / 2)
      await page.mouse.down()
      const presses = () =>
        page.evaluate(() => (window as unknown as { presses: string[] }).presses)
      expect(await presses()).toEqual([`mousedown on ${part}, started false`])
      load()
      await expect(menu).toHaveAttribute("data-routed", "")
      await page.mouse.up()
      expect(await presses()).toEqual([
        `mousedown on ${part}, started false`,
        `mouseup on ${part}, started true`,
      ])
      await expect(page.getByRole("heading", { level: 1, name: h1["/"] })).toBeVisible()
    } finally {
      load()
    }
  })

  test("shows nothing for a new tab, a modified press or the page's own link", async ({
    page,
    context,
    browserName,
  }) => {
    const reports = await watchMenuPress(page)
    const load = await openEarly(page)
    // The page's own link loads it again. Held, so that this document stays to be read.
    const market = await holdDocument(page, "/market")
    const link = page.locator('#main-navigation a[data-locale-path="/profile"]')
    const unmarked = async (press: number) => {
      const own = () => reports.filter((report) => report.press === press)
      await expect.poll(() => own().length).toBeGreaterThan(10)
      for (const report of own())
        expect(report).toMatchObject({ ...marketOnly, hydrating: true, started: false })
      // A page behind a new tab or window reports nothing.
      for (const tab of context.pages()) if (tab !== page) await tab.close()
      await page.bringToFront()
    }
    try {
      await link.click({ modifiers: ["ControlOrMeta"] })
      await unmarked(1)
      await link.click({ modifiers: ["Shift"] })
      await unmarked(2)
      // A middle press is no click, so the page has nothing to report. Playwright's WebKit follows it in the same tab.
      if (browserName === "chromium") {
        await link.click({ button: "middle" })
        await expect(page.locator("#main-navigation [data-opening]")).toHaveCount(0)
        for (const tab of context.pages()) if (tab !== page) await tab.close()
        await page.bringToFront()
      }
      await link.evaluate((node: HTMLAnchorElement) => (node.target = "_blank"))
      await link.click()
      await unmarked(3)
      await page
        .locator('#main-navigation a[data-locale-path="/market"]')
        .click({ noWaitAfter: true })
      await market.requested
      await unmarked(4)
    } finally {
      load()
      market.answer("page")
    }
  })

  for (const outcome of ["stopped", "back", "no content", "failed", "stopped late"] as const)
    test(`goes when the next page never comes (${outcome})`, async ({
      page,
      browserName,
      isMobile,
    }) => {
      const webkit = browserName === "webkit"
      test.skip(outcome === "failed" && !webkit, "Chromium shows its own error page")
      test.skip(outcome === "stopped late" && webkit, "WebKit cancels the start-up as it leaves")
      // Chromium does not report these two, so there the mark goes by time.
      const silent = !webkit && (outcome === "no content" || outcome === "stopped late")
      if (silent) await page.clock.install()
      const reports = await watchMenuPress(
        page,
        outcome === "stopped"
          ? { act: "stop", after: "the press" }
          : outcome === "stopped late"
            ? { act: "stop", after: "the start-up" }
            : outcome === "back"
              ? { act: "back", after: "the press" }
              : undefined,
      )
      const profile = await holdDocument(page, "/profile")
      // A stop also cancels the components React waits for, and Chromium then shows the error screen.
      const load = await openEarly(page, outcome === "stopped" ? "nothing" : "hydrating")
      const sameDocument = await markDocument(page)
      if (outcome === "back") await page.evaluate(() => history.pushState(null, ""))
      try {
        await press(page, "/profile", isMobile)
        await expect.poll(() => reports.length).toBeGreaterThan(5)
        if (outcome === "stopped late") load()
        if (outcome === "no content" || outcome === "failed") {
          await profile.requested
          expect(reports.at(-1)).toMatchObject(profileOnly)
          profile.answer(outcome)
        } else {
          await expect.poll(() => reports.at(-1)!.acted).toBe(true)
          for (const report of reports.filter(({ acted }) => !acted))
            expect(report).toMatchObject(profileOnly)
        }
        if (silent) {
          await page.clock.fastForward(20_000)
          expect(reports.at(-1)).toMatchObject(profileOnly)
          await page.clock.fastForward(10_000)
        }
        await expect.poll(() => reports.at(-1)).toMatchObject(marketOnly)
        expect(await sameDocument()).toBe(true)
        expect(await page.evaluate(() => location.pathname)).toBe("/market")
      } finally {
        load()
        profile.answer("page")
      }
    })

  test("a second press opens its own page while the first is on its way", async ({
    page,
    isMobile,
  }) => {
    const profile = await holdDocument(page, "/profile")
    const load = await openEarly(page)
    // Read before the page starts to leave, when it may answer nothing.
    const gacha = (await page.locator('#main-navigation a[data-locale-path="/"]').boundingBox())!
    const [x, y] = [gacha.x + gacha.width / 2, gacha.y + gacha.height / 2]
    try {
      await press(page, "/profile", isMobile)
      await profile.requested
      const asked = page.waitForRequest((request) => new URL(request.url()).pathname === "/")
      await (isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
      await asked
      load()
      await expect(page.getByRole("heading", { level: 1, name: h1["/"] })).toBeVisible()
    } finally {
      load()
      profile.answer("page")
    }
  })

  test("leaves a press the router handles to the router", async ({ page, isMobile }) => {
    await page.addInitScript(() =>
      // A frame that shows the early mark would be a second one next to the router's.
      requestAnimationFrame(function frame() {
        if (document.querySelector("#main-navigation [data-opening]")) console.debug("early mark")
        requestAnimationFrame(frame)
      }),
    )
    const marks: string[] = []
    page.on("console", (message) => {
      if (message.text() === "early mark") marks.push(message.text())
    })
    await page.goto("/market?lang=en")
    await expect(page.locator(".account .sign-in")).toBeEnabled()
    const sameDocument = await markDocument(page)
    await press(page, "/profile", isMobile)
    await expect(page.locator('#main-navigation a[data-locale-path="/profile"]')).toHaveAttribute(
      "aria-current",
      "page",
    )
    await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible()
    expect(await sameDocument()).toBe(true)
    expect(marks).toEqual([])
    await expect(page.locator("#main-navigation [data-opening]")).toHaveCount(0)
  })
})

test.describe("leaving Market before its components have loaded", () => {
  const isMarketDocument = (url: URL) => url.pathname === "/market" && !url.searchParams.has("_rsc")
  const isProfileDocument = (url: URL) =>
    url.pathname === "/profile" && !url.searchParams.has("_rsc")
  // What React puts in place of a page whose component failed to load.
  const errorScreen = (page: Page) => page.getByRole("heading", { name: "This page couldn’t load" })

  // React has started on this document. `visit` tells it from the one a reload replaces.
  const hydrating = (page: Page, visit: number) =>
    page.waitForFunction(
      (visit) =>
        Number(sessionStorage.getItem("visits")) === visit &&
        Object.keys(document).some((name) => name.startsWith("_reactListening")),
      visit,
    )

  async function openMarket(page: Page) {
    const visits: string[] = []
    page.on("request", (request) => {
      if (request.isNavigationRequest() && isMarketDocument(new URL(request.url())))
        visits.push(request.url())
    })
    await page.addInitScript(() => {
      if (location.pathname === "/market")
        sessionStorage.setItem("visits", `${Number(sessionStorage.getItem("visits")) + 1}`)
    })
    await page.goto("/market?lang=en", { waitUntil: "commit" })
    return visits
  }

  test("the pressed menu and the page stay until the next page", async ({
    page,
    browserName,
    isMobile,
  }) => {
    const kept: boolean[] = []
    page.on("console", (message) => {
      const [, value] = /^page kept (true|false)$/.exec(message.text()) ?? []
      if (value) kept.push(value === "true")
    })
    // Chromium answers no question about a page while the document it asked for is held, so the page reports by itself.
    // It follows the elements that were on screen at the press: an error screen takes them out of the document.
    await page.addInitScript(() =>
      window.addEventListener(
        "click",
        (event) => {
          const link = event.target instanceof Element && event.target.closest("#main-navigation a")
          const body = document.querySelector("#content .market-catalog")
          if (!link || !body) return
          setInterval(() => {
            const shown = [link, body].every((el) => el.isConnected && el.checkVisibility())
            console.debug("page kept " + shown)
          }, 20)
        },
        { capture: true, once: true },
      ),
    )
    const requested = Promise.withResolvers<void>()
    const next = Promise.withResolvers<void>()
    await page.route(isProfileDocument, async (route) => {
      requested.resolve()
      await next.promise
      await route.continue()
    })
    const shell = await holdShell(page)
    await openMarket(page)
    await hydrating(page, 1)
    try {
      await press(page, "/profile", isMobile)
      await requested.promise
      // The case under test: WebKit has cancelled what React waits for, and the next page is not here yet.
      if (browserName === "webkit") await expect.poll(shell.cancelled).toBeGreaterThan(0)
      const sofar = kept.length
      // A second: the error screen came 35 to 50 ms after the press.
      await expect.poll(() => kept.length - sofar).toBeGreaterThan(50)
      expect(kept, "the menu and the page at every report until the next page").not.toContain(false)
      next.resolve()
      await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible()
      expect(kept, "the menu and the page as the next page arrives").not.toContain(false)

      shell.answer("load")
      await page.goBack()
      await expect(page.locator(".account .sign-in")).toBeEnabled()
      await expect(page.locator(".market-catalog")).toBeVisible()
      await press(page, "/", isMobile)
      await expect(page.getByRole("heading", { level: 1, name: h1["/"] })).toBeVisible()
    } finally {
      next.resolve()
      shell.answer("load")
    }
  })

  for (const outcome of ["stopped", "no content", "failed"] as const)
    test(`the page works again when the next page never comes (${outcome})`, async ({
      page,
      browserName,
      isMobile,
    }) => {
      test.skip(browserName !== "webkit", "Only WebKit cancels a page's imports as it leaves")
      const shell = await holdShell(page)
      await page.route(isProfileDocument, async (route) => {
        // Long enough for WebKit to cancel the imports first.
        await expect.poll(shell.cancelled).toBeGreaterThan(0)
        await page.waitForTimeout(500)
        shell.answer("load")
        if (outcome === "no content") await route.fulfill({ status: 204 })
        else if (outcome === "failed") await route.abort("failed")
      })
      if (outcome === "stopped")
        await page.addInitScript(() => {
          // Only the first press: a reload starts this script again.
          const stop = () => {
            if (sessionStorage.getItem("stopped")) return
            sessionStorage.setItem("stopped", "yes")
            setTimeout(() => window.stop(), 1000)
          }
          window.addEventListener("click", stop, { capture: true })
        })
      const visits = await openMarket(page)
      await hydrating(page, 1)
      await press(page, "/profile", isMobile)
      await expect(page.locator(".account .sign-in")).toBeEnabled()
      await expect(page).toHaveURL("/market?lang=en")
      await expect(errorScreen(page)).toHaveCount(0)
      await press(page, "/profile", isMobile)
      await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible()
      expect(visits.length, "at most one reload").toBeLessThanOrEqual(2)
    })

  test("a page that still cannot load its components reloads once, then shows the error screen", async ({
    page,
    browserName,
    isMobile,
  }) => {
    test.skip(browserName !== "webkit", "Only WebKit cancels a page's imports as it leaves")
    const shell = await holdShell(page)
    let left = 0
    await page.route(isProfileDocument, async (route) => {
      left++
      await expect.poll(shell.cancelled).toBeGreaterThanOrEqual(left)
      await page.waitForTimeout(500)
      shell.answer("fail")
      await route.fulfill({ status: 204 })
    })
    const visits = await openMarket(page)
    await hydrating(page, 1)
    // The reloaded page waits for its components too, so that it can be left in the same way.
    page.on("request", (request) => {
      if (request.isNavigationRequest() && isMarketDocument(new URL(request.url()))) shell.hold()
    })
    await press(page, "/profile", isMobile)
    await hydrating(page, 2)
    await press(page, "/profile", isMobile)
    await expect(errorScreen(page)).toBeVisible()
    // Time for another reload, if one were coming.
    await page.waitForTimeout(1500)
    expect(left).toBe(2)
    expect(visits, "the first load and one reload").toHaveLength(2)
  })

  test("a component that cannot load in a page that stays shows the error screen", async ({
    page,
  }) => {
    const shell = await holdShell(page)
    shell.answer("fail")
    const visits = await openMarket(page)
    await expect(errorScreen(page)).toBeVisible()
    expect(visits).toHaveLength(1)
  })
})

test("a warmed press after the first 120 ms starts one new menu entrance", async ({
  page,
  isMobile,
}) => {
  await open(page, "/?lang=en")
  const payloads: string[] = []
  page.on("request", (request) => {
    if (isMenuPayload(new URL(request.url()))) payloads.push(request.url())
  })
  const observation = await page.evaluateHandle(() => {
    const content = document.getElementById("content")!
    const state = {
      starts: [] as string[],
      pausedAt: null as number | null,
      finished: [] as number[],
    }
    const isMenuEntrance = (name: string) => /^route-enter-menu-[ab]$/.test(name)
    // Hold the real entrance inside the repeat window until the second mouse or touch input lands. The press has
    // started it by the time the click reaches window; WebKit can deliver animationstart after it has ended.
    window.addEventListener(
      "click",
      () => {
        const first = content
          .getAnimations()
          .find((item) => item instanceof CSSAnimation && isMenuEntrance(item.animationName))
        if (!first) return
        first.pause()
        first.currentTime = 300
        state.pausedAt = Number(first.currentTime)
      },
      { once: true },
    )
    content.addEventListener("animationstart", (event) => {
      if (event.target !== content || !isMenuEntrance(event.animationName)) return
      state.starts.push(
        document.querySelector<HTMLElement>("#main-navigation [aria-current]")!.dataset.localePath!,
      )
    })
    content.addEventListener("animationend", (event) => {
      if (event.target === content && /^route-enter-menu-[ab]$/.test(event.animationName))
        state.finished.push(event.elapsedTime)
    })
    return state
  })
  await press(page, "/market", isMobile)
  await expect(page.locator("#content h1:visible")).toHaveText("Market")
  await expect.poll(() => observation.evaluate((sample) => sample.pausedAt)).toBe(300)
  await expect.poll(() => observation.evaluate((sample) => sample.starts)).toEqual(["/market"])
  await press(page, "/profile", isMobile)
  await expect(page).toHaveURL("/profile?lang=en")
  await expect(page.locator("#content h1:visible")).toHaveText("Profile")
  await expect(page.locator("#content")).toBeFocused()
  await expect.poll(() => observation.evaluate((sample) => sample.finished)).toEqual([0.4])
  expect(await observation.evaluate((sample) => sample.starts)).toEqual(["/market", "/profile"])
  expect(payloads).toEqual([])
  await observation.dispose()
})

for (const traversal of ["Back", "Forward", "coin Back"] as const) {
  test(`after ${traversal}, a warmed menu press animates without fetching its page`, async ({
    page,
    isMobile,
  }) => {
    await open(page, "/?lang=en")
    const content = page.locator("#content")
    const settle = async () => {
      await expect(content).toBeFocused()
      await content.evaluate(async (body) => {
        await Promise.allSettled(body.getAnimations().map((animation) => animation.finished))
      })
    }
    await page.evaluate(() => (window as unknown as Recorder).motion.arm())
    for (const target of ["/market", "/profile", "/", "/market"] as const) {
      await press(page, target, isMobile)
      await expect(page).toHaveURL(target + "?lang=en")
      await settle()
    }
    const initial = await page.evaluate(() => (window as unknown as Recorder).motion.fades[0])
    expect(initial).toBeGreaterThan(0)
    if (traversal === "coin Back") {
      await page.locator(".market-catalog .prize").first().click()
      await expect(page).toHaveURL(/\/coins\//)
      await settle()
    }
    const background: string[] = []
    page.on("request", (req) => {
      const url = new URL(req.url())
      if (isMenuPayload(url)) background.push(url.pathname)
    })
    await page.evaluate(() => {
      document.addEventListener("luster-route", () => performance.mark("restored"), { once: true })
    })
    await page.goBack()
    await expect(content.locator("h1:visible")).toHaveText(
      traversal === "coin Back" ? "Market" : h1["/"],
    )
    await settle()
    // The destination of Back is Gacha or Market. A completed Profile response that
    // started after that commit is a new background prefetch, before the next press.
    await page.waitForFunction(() => {
      const commit = performance.getEntriesByName("restored")[0]
      return (
        commit &&
        performance.getEntriesByType("resource").some((entry) => {
          const url = new URL(entry.name)
          return (
            url.pathname === "/profile" &&
            url.searchParams.has("_rsc") &&
            entry.startTime >= commit.startTime &&
            (entry as PerformanceResourceTiming).responseEnd > commit.startTime
          )
        })
      )
    })
    await page.waitForLoadState("networkidle")
    expect(new Set(background).size).toBe(background.length)
    expect(background.length).toBeLessThanOrEqual(3)
    if (traversal === "Forward") {
      await page.goForward()
      await expect(content.locator("h1:visible")).toHaveText("Market")
    }
    await settle()
    await page.waitForLoadState("networkidle")
    const requests: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (isMenuPayload(url) || request.isNavigationRequest()) requests.push(url.pathname)
    })
    await page.evaluate(() => (window as unknown as Recorder).motion.arm())
    await press(page, "/profile", isMobile)
    await expect(content.locator("h1:visible")).toHaveText("Profile")
    await expect(page).toHaveURL("/profile?lang=en")
    await settle()
    expect(requests).toEqual([])
    expect(await page.evaluate(() => (window as unknown as Recorder).motion.fades)).toEqual([
      initial,
    ])
  })
}

test("a visible Gacha coin opens with its name, price and live action while fresh detail requests wait", async ({
  page,
}) => {
  await answerRent(page)
  const href = "/coins/51?lang=en"
  const isCoinPayload = (url: URL) => url.pathname === "/coins/51" && url.searchParams.has("_rsc")
  const warmed = page
    .waitForResponse((response) => isCoinPayload(new URL(response.url())) && response.ok(), {
      timeout: 30_000,
    })
    .then((r) => r.finished())
  const card = page.locator('.pool a[data-serial="51"]')
  await Promise.all([
    warmed,
    (async () => {
      await page.goto("/?lang=en", { waitUntil: "commit" })
      await card.scrollIntoViewIfNeeded()
    })(),
  ])
  const price = await card.locator("[data-jpy]").innerText()
  const held = Promise.withResolvers<void>()
  await page.route(isCoinPayload, async (route) => {
    await held.promise
    await route.continue().catch(() => {})
  })
  try {
    await card.locator(".prize-name").click()
    await expect(page).toHaveURL(href)
    const detail = page.locator('#coin-page[data-serial="51"]')
    await expect(detail.getByRole("heading", { level: 1 })).toHaveText("Arethe Dolphin Nymph")
    await expect(detail.locator(".coin-price b")).toHaveText(price)
    await detail.locator("a[data-free-draw]").click({ trial: true })
    await page.goBack()
    await expect(card).toBeInViewport()
  } finally {
    held.resolve()
  }
})

for (const dwell of [0, 450]) {
  test(`a reduced-motion Gacha detail stays at its arrival position and Back restores the card (${dwell} ms)`, async ({
    page,
    browserName,
    isMobile,
  }) => {
    test.skip(browserName !== "webkit", "WebKit arrival scroll regression")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.addInitScript(() => {
      const positions: number[] = []
      Object.assign(window, { coinPositions: positions })
      const frame = () => {
        if (!document.querySelector('#coin-page[data-serial="51"]')) positions.length = 0
        else if (positions.length < 4) positions.push(scrollY)
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    await page.goto("/coins/51?lang=en")
    await page.goto("/?lang=en")
    const label = page.locator('.pool a[data-serial="51"] .prize-name')
    await label.scrollIntoViewIfNeeded()
    if (dwell) await page.waitForTimeout(dwell)
    const listScroll = await page.evaluate(() => scrollY)
    if (isMobile) await label.tap()
    else await label.click()
    await expect(page.locator('#coin-page[data-serial="51"]')).toBeVisible()
    const data = () =>
      page.evaluate(() => (window as unknown as { coinPositions: number[] }).coinPositions)
    await expect.poll(async () => (await data()).length).toBe(4)
    expect(await data()).toEqual([0, 0, 0, 0])
    await page.goBack()
    await expect(label).toBeInViewport()
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(listScroll)
  })
}

for (const motion of ["no-preference", "reduce"] as const) {
  test(`the first Gacha coin press is visible while the native document is pending (${motion})`, async ({
    page,
    isMobile,
  }) => {
    await page.emulateMedia({ reducedMotion: motion })
    // Keep the initial HTML interactive before the client router takes ownership.
    let allowModules = false
    const destination = Promise.withResolvers<void>()
    const requested = Promise.withResolvers<void>()
    await page.route(/\.js(?:\?|$)/, (route) =>
      allowModules
        ? route.continue()
        : route.fulfill({ contentType: "application/javascript", body: "" }),
    )
    await page.route(
      (url) => url.pathname === "/coins/51" && !url.searchParams.has("_rsc"),
      async (route) => {
        if (route.request().isNavigationRequest()) {
          requested.resolve()
          await destination.promise
        }
        await route.continue().catch(() => {})
      },
    )
    try {
      await page.goto("/?lang=en")
      const link = page.locator('.pool a[data-serial="51"]')
      await link.scrollIntoViewIfNeeded()
      const name = link.locator(".prize-name")
      const before = await link.evaluate((link) => {
        const paint = () => {
          const style = getComputedStyle(link)
          return { transform: style.transform, border: style.borderTopColor }
        }
        window.addEventListener(
          "click",
          () => sessionStorage.setItem("first-native-press", JSON.stringify(paint())),
          { once: true },
        )
        return paint()
      })
      const press = isMobile ? name.tap() : name.click()
      await requested.promise
      allowModules = true
      destination.resolve()
      await press
      await expect(page).toHaveURL("/coins/51?lang=en")
      await expect(
        page.getByRole("heading", { level: 1, name: "Arethe Dolphin Nymph" }),
      ).toBeVisible()
      const pressed = await page.evaluate(() => sessionStorage.getItem("first-native-press"))
      expect(pressed).not.toBeNull()
      const after = JSON.parse(pressed!) as typeof before
      if (motion === "reduce") {
        expect(after.border).not.toBe(before.border)
        expect(after.transform).toBe("none")
      } else expect(after.transform).not.toBe(before.transform)
      await page.goBack()
      await expect(page).toHaveURL("/?lang=en")
      await expect(link).toBeVisible()
      await expect(link).not.toHaveAttribute("data-opening", "")
      await expect(link).toHaveCSS("border-top-color", before.border)
    } finally {
      destination.resolve()
      allowModules = true
    }
  })
}

for (const from of ["/market", "/coins/10"])
  test(`Draw now from ${from} opens Gacha at the top with the pack in view`, async ({ page }) => {
    await answerRent(page)
    await page.goto(from + "?lang=en")
    await page.locator("#content a[data-free-draw]").first().click()
    await expect(page).toHaveURL((url) => url.pathname === "/")
    const pack = page.locator("#m-stage")
    await expect(pack).toBeVisible()
    // Seeing the pack in view takes a drawn frame, which WebKit on Linux can hold back for seconds. So the position is
    // read after it, and without waiting for more frames.
    await expect(pack).toBeInViewport({ ratio: 0.9 })
    await expect.poll(() => page.evaluate(() => scrollY), { timeout: 3000 }).toBe(0)
  })

for (const hydrated of [false, true]) {
  test(`the first visible Market coin accepts Draw now and sends one intent (${hydrated ? "router" : "document"})`, async ({
    page,
    isMobile,
  }) => {
    await answerRent(page)
    const release = Promise.withResolvers<void>()
    if (!hydrated) {
      await page.route(/\.js(?:\?|$)/, async (route) => {
        if (new URL(page.url()).pathname !== "/") await release.promise
        await route.continue().catch(() => {})
      })
    }
    try {
      await page.addInitScript(() => {
        const { value: remove } = Object.getOwnPropertyDescriptor(
          Storage.prototype,
          "removeItem",
        ) as { value: (this: Storage, key: string) => void }
        Storage.prototype.removeItem = function (key) {
          if (this === sessionStorage && key === "luster-open-free" && this.getItem(key))
            this.setItem("draw-starts", String(Number(this.getItem("draw-starts")) + 1))
          remove.call(this, key)
        }
        const { value: write } = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem") as {
          value: (this: Storage, key: string, value: string) => void
        }
        Storage.prototype.setItem = function (key, value) {
          if (this === sessionStorage && key === "luster-open-free") {
            const ids = JSON.parse(this.getItem("draw-ids") ?? "[]") as string[]
            const { id } = JSON.parse(value) as { id: string }
            write.call(this, "draw-ids", JSON.stringify([...new Set([...ids, id])]))
            write.call(this, "draw-request", value)
          }
          write.call(this, key, value)
        }
        const firstFrame = () => {
          const coin = document.querySelector('#coin-page[data-serial="51"]')
          const link = coin?.querySelector<HTMLAnchorElement>("a[data-free-draw]")
          const box = link?.getBoundingClientRect()
          if (
            !link ||
            !box?.width ||
            !coin?.querySelector(".coin-price b")?.textContent ||
            !coin.querySelector("h1")?.textContent
          ) {
            requestAnimationFrame(firstFrame)
            return
          }
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          sessionStorage.setItem("first-draw-hit", String(link.contains(hit)))
        }
        requestAnimationFrame(firstFrame)
      })
      await page.goto("/market?lang=en", { waitUntil: "commit" })
      if (hydrated) await expect(page.locator("#market-sort-filter")).toBeEnabled()
      await page.locator('a.prize[data-serial="51"] .prize-name').click({ noWaitAfter: true })
      const draw = page.locator("#coin-page a[data-free-draw]")
      await draw.waitFor({ state: "visible" })
      await page.waitForFunction(() => sessionStorage.getItem("first-draw-hit") !== null)
      const hit = await page.evaluate(() => sessionStorage.getItem("first-draw-hit"))
      const box = (await draw.boundingBox())!
      if (isMobile) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
      else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      expect.soft(hit, "the readable price and CTA share the first interactive frame").toBe("true")
      await expect(page).toHaveURL(/\/\?lang=en$/, { timeout: 3000 })
      release.resolve()
      const intent = await page.evaluate(() => ({
        ids: JSON.parse(sessionStorage.getItem("draw-ids") ?? "[]"),
        request: JSON.parse(sessionStorage.getItem("draw-request") ?? "null"),
      }))
      expect(intent).toMatchObject({
        ids: [expect.any(String)],
        request: {
          id: expect.any(String),
          source: new URL("/coins/51?lang=en", page.url()).href,
          target: page.url(),
        },
      })
      expect(intent.request.id).toBe(intent.ids[0])
      // The press goes on where it stopped: a visitor signs in first.
      await expect(page.locator("#privy-modal-content")).toBeVisible()
      expect(await page.evaluate(() => sessionStorage.getItem("draw-starts"))).toBe("1")
    } finally {
      release.resolve()
    }
  })
}

test("the whole Market card opens its coin through one named link", async ({ page, isMobile }) => {
  await page.goto("/coins/51?lang=en")
  const referencePrice = await page.locator("#coin-page .coin-price b").innerText()
  expect(referencePrice).toMatch(/\d/)
  await page.goto("/market?lang=en")
  const card = page.locator('.market-catalog a.prize[data-serial="51"]')
  await expect(card).toHaveAccessibleName(/Arethe Dolphin Nymph/)
  await expect(card.locator("a, button, input, select, textarea, [tabindex]")).toHaveCount(0)
  for (const area of ["img", ".prize-name", ".prize-left", "padding", "keyboard"]) {
    await expect(page.locator("#market-sort-filter")).toBeEnabled()
    if (area === "keyboard") {
      await card.focus()
      await card.press("Enter")
    } else {
      const part = area === "padding" ? card : card.locator(area)
      await part.scrollIntoViewIfNeeded()
      const { x, y } = await part.evaluate((element, padding) => {
        const r = element.getBoundingClientRect()
        return padding
          ? { x: r.left + 5, y: r.top + r.height / 2 }
          : { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      }, area === "padding")
      if (isMobile) await page.touchscreen.tap(x, y)
      else await page.mouse.click(x, y)
    }
    const detail = page.locator('#coin-page[data-serial="51"]')
    await expect(detail.getByRole("heading", { level: 1 })).toHaveText("Arethe Dolphin Nymph")
    await expect(detail.locator(".coin-price b")).toHaveText(referencePrice)
    await expect(detail.locator("a[data-free-draw]")).toHaveAttribute("href", "/?lang=en")
    await page.goBack()
  }
})

test("switching to English refills the recent pulls ticker without a ResizeObserver loop", async ({
  page,
  hasTouch,
}) => {
  const warnings: string[] = []
  page.on("pageerror", (error) => {
    if (error.message.includes("ResizeObserver loop")) warnings.push(error.message)
  })
  const styleReady = Promise.withResolvers<void>()
  const blockTime = Math.floor(Date.now() / 1000) - 600
  await page.route("**/api/v3/events?**", async (route) => {
    await styleReady.promise
    await route.fulfill({
      json: {
        items: [{ kind: "settle", ok: true, serials: [62], signature: "e2e-pull-62", blockTime }],
        pages: 1,
      },
    })
  })
  try {
    await page.goto("/?lang=ja", { waitUntil: "domcontentloaded" })
    // A controlled width difference makes the translation require new cards at both viewports.
    await page.addStyleTag({
      content: `
        html:lang(ja) #m-recent > li { inline-size: 360px }
        html:lang(en) #m-recent > li { inline-size: 240px }
      `,
    })
  } finally {
    styleReady.resolve()
  }
  const ticker = page.locator(".ticker")
  const cards = ticker.locator("#m-recent > li")
  await expect(ticker).toHaveAttribute("data-mode", "run")
  // Hold the animation position so periodic recycling can't supply the missing cards.
  await page.locator("#m-recent").evaluate((track) => {
    for (const animation of track.getAnimations()) animation.updatePlaybackRate(0)
  })
  await expect(cards.first()).toHaveCSS("width", "360px")
  const beforeCount = await cards.count()
  expect(beforeCount).toBeGreaterThan(1)

  const trigger = page.locator(".menu-trigger")
  const panel = page.locator("#site-menu-panel")
  await expect(trigger).toBeEnabled()
  const before = await readMenuPosition(page, "Japanese")
  await pressVisibleMenuControl(page, ".menu-trigger", hasTouch)
  await expect(panel).toHaveCSS("transform", "none")
  await openLanguages(page, hasTouch)
  await pressVisibleMenuControl(page, '.site-menu-panel button[lang="en"]', hasTouch)
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await expect(trigger).toBeFocused()
  await expect(cards.first()).toHaveCSS("width", "240px")
  await expect.poll(() => cards.count()).toBeGreaterThan(beforeCount)
  const after = await readMenuPosition(page, "English")
  expect(after.windowY).toBe(before.windowY)
  expect(after.rootY).toBe(before.rootY)

  const name = "Wrenford Dragon Rider"
  await ticker.getByRole("button", { name: new RegExp(name) }).click()
  const coin = page.getByRole("dialog", { name })
  await expect(coin.getByRole("heading", { level: 2 })).toHaveText(name)
  await coin.getByRole("button", { name: "Close" }).click()
  await expect(coin).toBeHidden()
  await press(page, "/profile", hasTouch)
  await expect(page).toHaveURL(/\/profile\?lang=en$/)
  await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeVisible()
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  expect(warnings).toEqual([])
})

async function openLanguages(page: Page, touch: boolean) {
  await pressVisibleMenuControl(page, '[aria-controls="site-menu-languages"]', touch)
  await expect(languageRow(page)).toHaveAttribute("aria-expanded", "true")
  // The rows below move until the languages are open.
  await page
    .locator(".menu-languages")
    .evaluate((list) => Promise.all(list.getAnimations().map((motion) => motion.finished)))
}

for (const start of ["top", "scrolled"] as const) {
  for (const input of ["pointer", "keyboard"] as const) {
    test(`opening the language menu keeps the ${start} position with ${input} input`, async ({
      page,
      hasTouch,
    }, testInfo) => {
      await page.goto("/?lang=en")
      const trigger = page.locator(".menu-trigger")
      const panel = page.getByRole("menu", { name: "Menu", exact: true })
      const first = panel.getByRole("menuitem", { name: /^Docs/ })
      const japanese = panel.getByRole("menuitem", { name: "日本語", exact: true })
      await expect(trigger).toBeEnabled()
      await expect(page.locator("#content .coin-filters")).toBeVisible()
      await page.evaluate(() => document.fonts.ready)

      if (input === "keyboard") {
        for (let step = 0; step < 8; step++) {
          if (await trigger.evaluate((button) => button === document.activeElement)) break
          await page.keyboard.press("Tab")
        }
        await expect(trigger).toBeFocused()
      }
      // Set the initial scroll position before sending input.
      const initialY = start === "scrolled" ? 320 : 0
      if (initialY) await page.evaluate((y) => window.scrollTo(0, y), initialY)
      const before = await readMenuPosition(page, "before")

      const states = [before]
      try {
        expect(before.windowY).toBe(initialY)
        if (input === "keyboard") await page.keyboard.press("Enter")
        else await pressVisibleMenuControl(page, ".menu-trigger", hasTouch)
        states.push(await readMenuPosition(page, "menu-open"))
        await expect(trigger).toHaveAttribute("aria-expanded", "true")
        await expect(first).toBeFocused()
        await expect(panel).toHaveCSS("transform", "none")
        states.push(await readMenuPosition(page, "menu-open-settled"))

        await page.keyboard.press("Escape")
        await expect(panel).toBeHidden()
        await expect(trigger).toBeFocused()
        states.push(await readMenuPosition(page, "escape"))
        // The English layout should stay still while the menus open and close.
        for (const state of states.slice(1)) {
          expect
            .soft(Math.abs(state.contentTop - before.contentTop), `${state.phase}: contentTop`)
            .toBeLessThanOrEqual(1)
          if (state.filtersTop != null && before.filtersTop != null) {
            expect
              .soft(Math.abs(state.filtersTop - before.filtersTop), `${state.phase}: filtersTop`)
              .toBeLessThanOrEqual(1)
          }
        }

        if (input === "keyboard") {
          await page.keyboard.press("Enter")
          await expect(first).toBeFocused()
          await page.keyboard.press("End")
          await page.keyboard.press("Enter")
          await page.keyboard.press("ArrowDown")
          await expect(japanese).toBeFocused()
          await page.keyboard.press("Space")
        } else {
          await pressVisibleMenuControl(page, ".menu-trigger", hasTouch)
          await expect(panel).toHaveCSS("transform", "none")
          await openLanguages(page, hasTouch)
          await pressVisibleMenuControl(page, '.site-menu-panel button[lang="ja"]', hasTouch)
        }
        states.push(await readMenuPosition(page, "japanese-selected"))
        await expect(page.locator("html")).toHaveAttribute("lang", "ja")
        await expect(page.locator('#main-navigation a[data-locale-path="/market"]')).toHaveText(
          "マーケット",
        )
        await expect(trigger).toBeFocused()
        await page.evaluate(async () => {
          await document.fonts.ready
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          )
        })
        states.push(await readMenuPosition(page, "japanese-selected-settled"))

        // Translated content can reflow. Compare the scroll offsets through selection.
        for (const state of states.slice(1)) {
          for (const key of ["windowY", "rootY", "contentScrollY", "viewportY"] as const) {
            expect
              .soft(Math.abs(state[key] - before[key]), `${state.phase}: ${key}`)
              .toBeLessThanOrEqual(1)
          }
        }
      } finally {
        await testInfo.attach("language-menu-position", {
          body: JSON.stringify(states, null, 2),
          contentType: "application/json",
        })
      }
    })
  }
}
