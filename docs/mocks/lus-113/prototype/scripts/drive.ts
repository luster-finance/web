import { fileURLToPath, pathToFileURL } from "node:url"

// Shared Playwright helpers for the LUS-113 prototype: open the page from file://, send a
// finger or mouse swipe in small timed steps, and read the state the page exposes.
import { type Browser, type BrowserContextOptions, type Page } from "@playwright/test"

export const root = fileURLToPath(new URL("..", import.meta.url))
const page = pathToFileURL(root + "index.html").href

export interface State {
  phase: string
  p: number
  tear: string
  reducedMotion: boolean
  drawId: number | null
  drawReady: boolean
  tier: string | null
  coin: string | null
  ticks: number
  vibrations: number
  audio: string
  particles: number
  running: boolean
  pack: { left: number; top: number; width: number; height: number; tearY: number }
}
interface Hook {
  state: State
  frames: () => number[]
}
export type Profile = "sp" | "pc"
export const profiles: Record<Profile, BrowserContextOptions> = {
  sp: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
  },
  pc: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
}

export interface Session {
  page: Page
  profile: Profile
  errors: string[]
  requests: string[]
  state: () => Promise<State>
  frames: () => Promise<number[]>
  until: (phase: string, timeout?: number) => Promise<void>
  /** Presses at `from`, drags to `to` (shares of the pack width) over `ms` in small steps and holds. */
  drag: (from: number, to: number, ms: number) => Promise<void>
  /** Continues a drag that is still held. */
  move: (to: number, ms: number) => Promise<void>
  release: () => Promise<void>
  /** Swipes at a steady speed (px per ms) and lifts mid-motion, past `to`. Returns where. */
  flick: (to: number, speed: number) => Promise<number>
  tap: () => Promise<void>
  close: () => Promise<void>
}

export async function openPrototype(
  browser: Browser,
  profile: Profile,
  query = "",
  options: BrowserContextOptions = {},
): Promise<Session> {
  const context = await browser.newContext({ locale: "ja-JP", ...profiles[profile], ...options })
  const tab = await context.newPage()
  const errors: string[] = []
  const requests: string[] = []
  tab.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  tab.on("pageerror", (error) => errors.push(String(error)))
  tab.on("request", (request) => requests.push(request.url()))
  await tab.goto(page + (query ? "?" + query : ""))
  const state = () => tab.evaluate(() => (window as unknown as { __lus113: Hook }).__lus113.state)
  const frames = () =>
    tab.evaluate(() => (window as unknown as { __lus113: Hook }).__lus113.frames())
  const until = async (phase: string, timeout = 15_000) => {
    await tab.waitForFunction(
      (wanted) => (window as unknown as { __lus113?: Hook }).__lus113?.state.phase === wanted,
      phase,
      { timeout },
    )
  }
  await until("idle")

  const touch = profile === "sp"
  const cdp = touch ? await context.newCDPSession(tab) : null
  const finger = async (type: "touchStart" | "touchMove" | "touchEnd", x: number, y: number) => {
    await cdp!.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }],
    })
  }
  let held: { x0: number; y0: number; at: number; width: number } | null = null
  const point = (share: number) => {
    const { x0, y0, width } = held!
    // The finger drifts up a little, as a thumb does.
    return { x: x0 + share * width, y: y0 - share * 10 }
  }
  const move = async (to: number, ms: number) => {
    // One small move per frame or so, placed by the clock so the swipe lasts `ms` whatever
    // each call costs.
    const from = held!.at
    const started = Date.now()
    for (let share = 0; share < 1;) {
      await tab.waitForTimeout(8)
      share = Math.min(1, (Date.now() - started) / ms)
      const { x, y } = point(from + (to - from) * share)
      if (touch) await finger("touchMove", x, y)
      else await tab.mouse.move(x, y)
    }
    held!.at = to
  }
  const press = async (from: number) => {
    const { pack } = await state()
    // Start on the seal strip, a little inside the left edge.
    held = {
      x0: pack.left + 10 + from * pack.width,
      y0: pack.top + pack.tearY * 0.55,
      at: 0,
      width: pack.width,
    }
    const { x, y } = point(0)
    if (touch) {
      await finger("touchStart", x, y)
    } else {
      await tab.mouse.move(x, y)
      await tab.mouse.down()
    }
  }
  const release = async () => {
    if (touch) await finger("touchEnd", 0, 0)
    else await tab.mouse.up()
    held = null
  }
  return {
    page: tab,
    profile,
    errors,
    requests,
    state,
    frames,
    until,
    move,
    release,
    async drag(from, to, ms) {
      await press(from)
      await move(to - from, ms)
    },
    async flick(to, speed) {
      await press(0)
      const started = Date.now()
      let share = 0
      while (share < to) {
        await tab.waitForTimeout(8)
        share = ((Date.now() - started) * speed) / held!.width
        const { x, y } = point(share)
        if (touch) await finger("touchMove", x, y)
        else await tab.mouse.move(x, y)
      }
      await release()
      return share
    },
    async tap() {
      const { pack } = await state()
      const x = pack.left + pack.width / 2
      const y = pack.top + pack.height * 0.6
      if (touch) {
        await finger("touchStart", x, y)
        await tab.waitForTimeout(60)
        await finger("touchEnd", x, y)
      } else {
        await tab.mouse.click(x, y)
      }
    },
    close: () => context.close(),
  }
}

/** The numbers the Tech Lead asked for, from one list of requestAnimationFrame gaps in ms. */
export function frameStats(gaps: number[]) {
  const sorted = [...gaps].sort((a, b) => a - b)
  const at = (share: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]
  return {
    frames: gaps.length,
    medianMs: at(0.5) ?? 0,
    p95Ms: at(0.95) ?? 0,
    maxMs: sorted.at(-1) ?? 0,
    // Longer than one 60 Hz frame, as measured. Includes ±0.1 ms timer jitter.
    over16_7: gaps.filter((gap) => gap > 16.7).length,
    // At least one frame was missed (the gap is 1.5 frames or more).
    missed: gaps.filter((gap) => gap >= 25).length,
    // Two or more frames in a row were missed (the gap is 2.5 frames or more).
    missedTwoInARow: gaps.filter((gap) => gap >= 41.7).length,
  }
}
