// Records the page in Google Chrome: what its audio graph really puts out, and the screen, on one clock.
// bun scripts/design-review/tear-sound/measure/record.ts <base URL> <output folder> <record|frames|stops|check> [sounds, such as a,b] [takes, such as a-slow-touch]
import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { loadavg } from "node:os"
import { join } from "node:path"

import { chromium, type Browser, type CDPSession, type Page } from "@playwright/test"

import { db, lastLoud, peakOf } from "./analysis"
import { wav } from "./render"

const [base, folder, mode, chosen = "a,b,now", again] = process.argv.slice(2)
mkdirSync(folder, { recursive: true })

type Sound = "now" | "a" | "b"
const sounds = chosen.split(",") as Sound[]
const screens = {
  touch: {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  },
  mouse: { viewport: { width: 1440, height: 900 } },
}
type Screen = keyof typeof screens
/** A `flick` is still at full speed when it lets go. */
type Leg = { to: number; speed: number; pause?: number; flick?: boolean }
const drags = {
  slow: [{ to: 1, speed: 0.25 }],
  normal: [{ to: 1, speed: 1 }],
  fast: [{ to: 1, speed: 3 }],
  stop: [
    { to: 0.45, speed: 1, pause: 1000 },
    { to: 0.35, speed: 0.6 },
    { to: 1, speed: 1 },
  ],
} satisfies Record<string, Leg[]>
type Drag = keyof typeof drags

type Tap = {
  chunks: { frame: number; samples: number[] }[]
  sampleRate: number
  /** The audio clock (seconds) beside `performance.now()`, once a frame. It falls behind when the sound starves. */
  clocks: { now: number; time: number }[]
  made: { type: string; now: number }[]
  frames: { now: number; phase: string }[]
  moves: { now: number; x: number }[]
}
declare global {
  var tap: Tap
}

/** Runs in the page before its own code. `capture` also copies everything that reaches the speakers. */
function listen(capture: boolean) {
  const tap: Tap = { chunks: [], sampleRate: 0, clocks: [], made: [], frames: [], moves: [] }
  globalThis.tap = tap
  globalThis.tearSoundLog = []
  for (const type of ["createBufferSource", "createOscillator"] as const) {
    const make = BaseAudioContext.prototype[type] as () => AudioNode
    Object.assign(BaseAudioContext.prototype, {
      [type](this: AudioContext) {
        tap.made.push({ type, now: performance.now() })
        return make.call(this)
      },
    })
  }
  const contexts = new Map<BaseAudioContext, GainNode>()
  const connect = Reflect.get(AudioNode.prototype, "connect") as (
    this: AudioNode,
    to: AudioNode,
  ) => AudioNode
  if (capture) {
    // Listens from the start: Chrome restarts the sound when the first worklet joins a context.
    globalThis.AudioContext = class extends AudioContext {
      constructor(options?: AudioContextOptions) {
        super(options)
        const input = this.createGain()
        contexts.set(this, input)
        void record(this, input)
      }
    }
    Object.assign(AudioNode.prototype, {
      connect(this: AudioNode, to: AudioNode) {
        if (to instanceof AudioDestinationNode && this.context instanceof AudioContext) {
          connect.call(this, contexts.get(this.context)!)
        }
        return connect.call(this, to)
      },
    })
  }
  async function record(context: AudioContext, input: GainNode) {
    tap.sampleRate = context.sampleRate
    const code = `registerProcessor("tap", class extends AudioWorkletProcessor {
      buffer = new Float32Array(512); used = 0; first = 0
      process([[channel]]) {
        if (!this.used) this.first = currentFrame
        if (channel) this.buffer.set(channel, this.used)
        this.used += 128
        if (this.used === 512) {
          this.port.postMessage({ frame: this.first, samples: this.buffer })
          this.buffer = new Float32Array(512); this.used = 0
        }
        return true
      }
    })`
    await context.audioWorklet.addModule(
      URL.createObjectURL(new Blob([code], { type: "text/javascript" })),
    )
    const node = new AudioWorkletNode(context, "tap", {
      channelCount: 1,
      channelCountMode: "explicit",
    })
    node.port.onmessage = ({ data }) =>
      tap.chunks.push({ frame: data.frame, samples: Array.from(data.samples as Float32Array) })
    connect.call(input, node)
    connect.call(node, context.destination)
    const follow = () => {
      if (context.state === "running")
        tap.clocks.push({ now: performance.now(), time: context.currentTime })
      requestAnimationFrame(follow)
    }
    follow()
  }
  document.addEventListener(
    "pointermove",
    ({ clientX: x }) => tap.moves.push({ now: performance.now(), x }),
    { capture: true },
  )
  const watch = (now: number) => {
    const phase = document.querySelector<HTMLElement>("dialog.pack-opening")?.dataset.phase
    if (phase) tap.frames.push({ now, phase })
    requestAnimationFrame(watch)
  }
  requestAnimationFrame(watch)
}

async function visit(browser: Browser, screen: Screen, sound: Sound, options: Visit = {}) {
  const context = await browser.newContext({
    ...screens[screen],
    reducedMotion: options.reduced ? "reduce" : "no-preference",
  })
  context.setDefaultTimeout(8000)
  const page = await context.newPage()
  const requests: string[] = []
  page.on("request", (request) => requests.push(request.url()))
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.addInitScript(listen, options.capture ?? false)
  if (options.off) await page.addInitScript(() => localStorage.setItem("luster-pack-audio", "off"))
  await page.goto(`${base}/?review=tear-sound&lang=ja&sound=${sound}`)
  const client = await context.newCDPSession(page)
  if (options.slowdown)
    await client.send("Emulation.setCPUThrottlingRate", { rate: options.slowdown })
  const start = page.getByRole("button", { name: "はじめる" })
  await start.waitFor()
  await options.before?.(page)
  await start.click()
  await idle(page)
  // Time for the material, and for the context to run.
  await page.waitForTimeout(options.slowdown ? 1200 : 500)
  return { page, client, requests, errors, close: () => context.close() }
}
type Visit = {
  capture?: boolean
  off?: boolean
  reduced?: boolean
  slowdown?: number
  before?: (page: Page) => Promise<unknown>
}
const idle = (page: Page) => page.locator('dialog.pack-opening[data-phase="idle"]').waitFor()

/** Moves a finger or the mouse on the wall clock, so that a late step does not slow the tear down. */
async function drag(page: Page, client: CDPSession, screen: Screen, legs: Leg[], end = 1) {
  const rect = (await page.locator("dialog.pack-opening .scene").boundingBox())!
  const x0 = rect.x + 6
  const y = rect.y + rect.height * 0.1
  const at = (progress: number) => x0 + rect.width * progress
  const touch = screen === "touch"
  const send = (type: "Start" | "Move" | "End", x: number) =>
    touch
      ? client.send("Input.dispatchTouchEvent", {
          type: `touch${type}`,
          touchPoints: type === "End" ? [] : [{ x, y }],
        })
      : client.send("Input.dispatchMouseEvent", {
          type: type === "Start" ? "mousePressed" : type === "End" ? "mouseReleased" : "mouseMoved",
          x,
          y,
          button: "left",
          buttons: type === "End" ? 0 : 1,
          clickCount: type === "Move" ? 0 : 1,
        })
  if (!touch) await client.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0, y })
  await send("Start", x0)
  let progress = 0
  for (const { to, speed, pause = 0, flick } of legs) {
    const from = progress
    const start = performance.now()
    const duration = (Math.abs(to - from) / speed) * 1000
    while (flick ? progress < to : progress !== to) {
      await Bun.sleep(8)
      const done = (performance.now() - start) / duration
      progress = from + (to - from) * (flick ? done : Math.min(1, done))
      await send("Move", at(progress))
    }
    if (pause) await Bun.sleep(pause)
  }
  if (end) await send("End", at(progress))
}

/** Seconds from `performance.now()` to the audio clock between two moments, and how far it slipped meanwhile (ms). */
function clockBetween({ clocks }: Tap, from: number, to: number) {
  const offsets = clocks
    .filter(({ now }) => now >= from && now <= to)
    .map(({ now, time }) => time - now / 1000)
  // `currentTime` trails in steps, so the furthest ahead in a stretch is the closest.
  const middle = Math.floor(offsets.length / 2)
  const slip = Math.max(...offsets.slice(0, middle)) - Math.max(...offsets.slice(middle))
  return { offset: Math.max(...offsets), slip: slip * 1000 }
}

function samplesOf(tap: Tap) {
  const first = tap.chunks[0].frame
  const samples = new Float32Array(tap.chunks.at(-1)!.frame - first + 512)
  for (const chunk of tap.chunks) samples.set(chunk.samples, chunk.frame - first)
  return { samples, first }
}

async function recordOne(browser: Browser, screen: Screen, sound: Sound, name: Drag) {
  const { page, client, errors, close } = await visit(browser, screen, sound, { capture: true })
  const shots: { at: number; data: string }[] = []
  client.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    shots.push({ at: metadata.timestamp! * 1000, data })
    void client.send("Page.screencastFrameAck", { sessionId })
  })
  await client.send("Page.startScreencast", { format: "jpeg", quality: 85 })
  await page.waitForTimeout(250)
  await drag(page, client, screen, drags[name])
  await page.locator('dialog.pack-opening[data-phase="reveal"]').waitFor()
  await page.waitForTimeout(1100)
  await client.send("Page.stopScreencast")
  const { tap, log, origin } = await page.evaluate(() => ({
    tap: globalThis.tap,
    log: globalThis.tearSoundLog,
    origin: Date.now() - performance.now(),
  }))
  await close()

  const file = `recorded-${sound}-${name}-${screen}`
  const { samples, first } = samplesOf(tap)
  const start = tap.frames.find(({ phase }) => phase === "drag")!.now
  const end = tap.frames.find(({ now, phase }) => now > start && phase === "core")!.now
  const { offset, slip } = clockBetween(tap, start - 50, end)
  /** When a sample left the audio graph, on the clock of the pictures. */
  const soundStart = origin + (first / tap.sampleRate - offset) * 1000
  const picturesStart = shots[0].at
  const skip = Math.round(((picturesStart - soundStart) / 1000) * tap.sampleRate)
  const heard = skip >= 0 ? samples.slice(skip) : new Float32Array(samples.length - skip)
  if (skip < 0) heard.set(samples, -skip)
  const sound48 = join(folder, `${file}.wav`)
  writeFileSync(sound48, wav(heard, tap.sampleRate))

  const pictures = join(folder, `.${file}`)
  mkdirSync(pictures)
  const list = shots.map(({ at, data }, i) => {
    writeFileSync(join(pictures, `${i}.jpg`), Buffer.from(data, "base64"))
    const until = shots[i + 1]?.at ?? at + 40
    return `file '${i}.jpg'\nduration ${((until - at) / 1000).toFixed(4)}`
  })
  writeFileSync(join(pictures, "list.txt"), list.join("\n"))
  execFileSync("ffmpeg", [
    ...["-v", "error", "-y", "-f", "concat", "-i", join(pictures, "list.txt"), "-i", sound48],
    ...["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=60,format=yuv420p"],
    ...["-c:v", "h264_videotoolbox", "-b:v", "5M", "-c:a", "aac", "-b:a", "192k", "-shortest"],
    join(folder, `${file}.mp4`),
  ])
  rmSync(pictures, { recursive: true })
  writeFileSync(
    join(folder, `${file}.json`),
    JSON.stringify({
      sound,
      drag: name,
      screen,
      errors,
      load: loadavg()[0],
      sampleRate: tap.sampleRate,
      // Milliseconds from the start of the WAV and the video.
      zero: picturesStart - origin,
      offset,
      slip,
      pictures: shots.map(({ at }) => at - picturesStart),
      log,
      made: tap.made,
      frames: tap.frames,
      moves: tap.moves,
    }),
  )
  console.log(
    file,
    `${shots.length} pictures`,
    `${(heard.length / tap.sampleRate).toFixed(1)} s`,
    errors.join(" "),
  )
}

const results: Record<string, unknown>[] = []
function keep(result: Record<string, unknown>) {
  results.push({ ...result, load: loadavg()[0] })
  console.log(JSON.stringify(results.at(-1)))
  writeFileSync(join(folder, `${mode}.json`), JSON.stringify(results, null, 1))
}
const read = (page: Page) =>
  page.evaluate(() => ({
    log: globalThis.tearSoundLog!,
    made: globalThis.tap.made.length,
    frames: globalThis.tap.frames,
    phase: document.querySelector<HTMLElement>("dialog.pack-opening")?.dataset.phase,
  }))
const torn = (page: Page) =>
  page.locator('dialog.pack-opening:is([data-phase="core"], [data-phase="reveal"])').waitFor()

async function measureFrames(browser: Browser) {
  // Frames, without the recorder in the way. The phone runs with the processor slowed down four times.
  for (let round = 0; round < 3; round++)
    for (const sound of sounds)
      for (const screen of ["touch", "mouse"] as const) {
        const slowdown = screen === "touch" ? 4 : 1
        const { page, client, close } = await visit(browser, screen, sound, { slowdown })
        await drag(page, client, screen, drags.normal)
        await torn(page)
        const { log, frames } = await read(page)
        const dragging = frames.filter(({ phase }) => ["drag", "tear"].includes(phase))
        const gaps = dragging.slice(1).map(({ now }, i) => now - dragging[i].now)
        const entering = frames.filter(({ phase }) => ["enter", "idle"].includes(phase))
        const waits = entering.slice(1).map(({ now }, i) => now - entering[i].now)
        const steps = log.flatMap(({ prepared }) =>
          typeof prepared === "number" ? [prepared] : [],
        )
        const dropped = (list: number[]) =>
          list.reduce((n, gap) => n + Math.max(0, Math.round(gap / (1000 / 60)) - 1), 0)
        keep({
          check: "frames",
          sound,
          screen,
          slowdown,
          frames: gaps.length,
          dropped: dropped(gaps),
          longest: Math.round(Math.max(...gaps)),
          droppedBefore: dropped(waits),
          longestStep: Math.max(0, ...steps),
          stepsOver8ms: steps.filter((ms) => ms > 8).length,
        })
        await close()
      }
}

/** The sound switch and Skip, pressed while a grain sounds and more are due. */
async function measureStops(browser: Browser) {
  for (const sound of ["a", "b"] as const)
    for (const way of ["mute", "Skip"]) {
      const { page, client, close } = await visit(browser, "mouse", sound, { capture: true })
      const pressing = page.evaluate(
        (selector) =>
          new Promise<{ pressed: number; due: number }>((resolve) => {
            const look = () => {
              const offset = Math.max(
                ...tap.clocks.slice(-30).map(({ now, time }) => time - now / 1000),
              )
              const time = performance.now() / 1000 + offset
              const voices = (tearSoundLog as { at?: number; length: number }[]).flatMap(
                ({ at, length }) => (at === undefined ? [] : [{ at, end: at + length / 1000 }]),
              )
              const isSounding = voices.some(
                ({ at, end }) => at + 0.002 < time && time < end - 0.004,
              )
              const due = Math.max(0, ...voices.map(({ end }) => end)) - time
              if (!isSounding || due < 0.02) return void setTimeout(look)
              const pressed = performance.now()
              document.querySelector<HTMLElement>(`dialog.pack-opening ${selector}`)!.click()
              resolve({ pressed, due: due * 1000 })
            }
            look()
          }),
        way === "mute" ? ".sound" : ".pack-skip",
      )
      void drag(page, client, "mouse", [{ to: 0.7, speed: 1.5, pause: 1500 }], 0)
      const { pressed, due } = await pressing
      await page.waitForTimeout(600)
      const tap = await page.evaluate(() => globalThis.tap)
      const { samples, first } = samplesOf(tap)
      const { offset } = clockBetween(tap, pressed - 300, pressed)
      const press = Math.round((pressed / 1000 + offset) * tap.sampleRate) - first
      const ms = tap.sampleRate / 1000
      const levels = Array.from({ length: 30 }, (_, i) =>
        Math.round(db(peakOf(samples.subarray(press + (i - 5) * ms, press + (i - 4) * ms)))),
      )
      keep({
        check: "stopped by",
        sound,
        way,
        /** How long the grains already asked for would have sounded. */
        due: Math.round(due),
        msToSilence: Math.round((lastLoud(samples.slice(0, press + 300 * ms)) - press) / ms),
        /** Peak (dBFS) of each millisecond, from 5 ms before the press. */
        levels: levels.join(" "),
      })
      writeFileSync(join(folder, `check-${sound}-${way}.wav`), wav(samples, tap.sampleRate))
      await Bun.sleep(1300)
      await close()
    }
}

/** The behaviour that needs no recording. */
async function check(browser: Browser) {
  const isAsset = (url: string) => /recorded.*\.m4a|synthesized|recorded/.test(url)

  for (const sound of ["a", "b"] as const)
    for (const screen of ["touch", "mouse"] as const) {
      const ways: Record<string, (page: Page, client: CDPSession) => Promise<unknown>> = {
        drag: (page, client) => drag(page, client, screen, drags.normal),
        flick: (page, client) => drag(page, client, screen, [{ to: 0.6, speed: 9, flick: true }]),
        open: (page) => page.locator("dialog.pack-opening .open").click(),
        keyboard: (page) => page.keyboard.press("Enter"),
      }
      for (const [way, go] of Object.entries(ways)) {
        const { page, client, close } = await visit(browser, screen, sound)
        await go(page, client)
        const opened = await torn(page).then(
          () => true,
          () => false,
        )
        const { log } = await read(page)
        keep({
          check: "rip",
          opened,
          sound,
          screen,
          way,
          rips: log.filter((v) => v.sample === "rip").length,
          grains: log.filter((v) => typeof v.sample === "number").length,
        })
        await close()
      }
    }

  for (const sound of sounds) {
    const { page, client, requests, close } = await visit(browser, "touch", sound, { off: true })
    await drag(page, client, "touch", drags.normal)
    await torn(page)
    const { log, made } = await read(page)
    keep({
      check: "off",
      sound,
      sources: made,
      log: log.length,
      files: requests.filter(isAsset).length,
    })
    await close()
  }
  {
    const { page, requests, close } = await visit(browser, "touch", "b", { reduced: true })
    await page.locator("dialog.pack-opening .open").click()
    await page.waitForTimeout(1500)
    const { log, made } = await read(page)
    keep({
      check: "reduced",
      sources: made,
      log: log.length,
      files: requests.filter(isAsset).length,
    })
    await close()
  }
  // A drag that is let go early: the pack closes and the next drag sounds from its start.
  {
    const { page, client, close } = await visit(browser, "touch", "a")
    await drag(page, client, "touch", [{ to: 0.4, speed: 1, pause: 150 }])
    await idle(page)
    const before = (await read(page)).log.length
    await drag(page, client, "touch", [{ to: 0.4, speed: 1, pause: 150 }])
    const after = (await read(page)).log.length
    keep({ check: "reseal", first: before, second: after - before })
    await close()
  }
  for (const screen of ["touch", "mouse"] as const) {
    const { page, close } = await visit(browser, screen, "a", {
      before: (page) => page.screenshot({ path: join(folder, `screen-start-${screen}.png`) }),
    })
    await page.screenshot({ path: join(folder, `screen-pack-${screen}.png`) })
    const layout = await page.evaluate(() => {
      const box = (selector: string) => {
        const { top, right, bottom, left } = document
          .querySelector(selector)!
          .getBoundingClientRect()
        return { top, right, bottom, left }
      }
      return {
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        choice: box(".tear-choice"),
        sound: box("dialog.pack-opening .sound"),
        skip: box("dialog.pack-opening .pack-skip"),
        pack: box("dialog.pack-opening .scene"),
      }
    })
    keep({ check: "layout", screen, ...layout })
    await page.getByRole("button", { name: "B", exact: true }).click()
    await idle(page)
    keep({
      check: "switch",
      url: new URL(page.url()).search,
      packs: await page.locator("dialog.pack-opening").count(),
    })
    await close()
  }
}

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--autoplay-policy=user-gesture-required"],
})
try {
  if (mode === "record")
    for (const screen of ["touch", "mouse"] as const)
      for (const sound of sounds)
        for (const name of Object.keys(drags) as Drag[])
          if (!again || again.split(",").includes(`${sound}-${name}-${screen}`))
            await recordOne(browser, screen, sound, name)
  if (mode === "frames") await measureFrames(browser)
  if (mode === "stops") await measureStops(browser)
  if (mode === "check") await check(browser)
} finally {
  await browser.close()
}
