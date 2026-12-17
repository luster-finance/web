// Records the LUS-115 journeys on one build: a video per browser and width, and what every frame showed.
//
//   bun e2e/capture-motion.ts <url> <label>
//
// Writes shots/lus-115/<label>/<browser>-<width>/{video.webm,steps.json}. Each step lists the frames with no page,
// with two pages or the old body's snapshot, the header and tab box differences, the body's lowest opacity and the
// View Transitions it started, plus the step's offset in the video. Nothing here signs or sends.
import { mkdir, rename, writeFile } from "node:fs/promises"

import { chromium, devices, webkit, type Page } from "@playwright/test"

import { installRecorder, record, type Frame } from "./motion-recorder"

const [url = "", label = "run"] = process.argv.slice(2)
const origin = new URL(url).origin
const configs = [
  { browser: "chromium", width: 1440 },
  { browser: "chromium", width: 390 },
  { browser: "webkit", width: 1440 },
  { browser: "webkit", width: 390 },
] as const

const diff = (frames: Frame[], key: "header" | "tabs") =>
  Math.max(
    0,
    ...frames.flatMap((frame) =>
      frame[key].map((value, index) => Math.abs(value - frames[0]![key][index]!)),
    ),
  )
function summarize(step: string, at: number, result: Awaited<ReturnType<typeof record>>) {
  const { frames } = result
  return {
    step,
    videoAt: at,
    frames: frames.length,
    blank: frames.filter((frame) => frame.heads.length === 0).length,
    double: frames.filter((frame) => frame.heads.length > 1 || frame.snapshot?.old).length,
    headerDiff: diff(frames, "header"),
    tabsDiff: diff(frames, "tabs"),
    chromeOpacity: Math.min(...frames.map((frame) => frame.chrome)),
    lowestOpacity: Math.min(...frames.map((frame) => frame.snapshot?.opacity ?? frame.opacity)),
    transitions: result.transitions,
    keyframes: result.keyframes,
    fades: result.fades,
    timeline: frames.slice(0, 16).map((frame) => ({
      t: frame.t,
      heads: frame.heads,
      opening: frame.opening,
      opacity: frame.snapshot?.opacity ?? frame.opacity,
      transform: frame.snapshot?.transform ?? frame.transform,
      old: frame.snapshot?.old ?? false,
    })),
  }
}

for (const { browser, width } of configs) {
  const phone = width < 640
  const engine = browser === "chromium" ? chromium : webkit
  const instance = await engine.launch()
  const dir = `shots/lus-115/${label}/${browser}-${width}`
  await mkdir(dir, { recursive: true })
  const context = await instance.newContext({
    ...(phone ? { ...devices["iPhone 14"], defaultBrowserType: undefined } : {}),
    viewport: { width, height: phone ? 844 : 1000 },
    recordVideo: { dir, size: { width, height: phone ? 844 : 1000 } },
  })
  const started = Date.now()
  const page: Page = await context.newPage()
  const errors: string[] = []
  const privy: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  page.on("request", (request) => {
    if (/privy/i.test(request.url())) privy.push(request.url())
  })
  await page.addInitScript(installRecorder)
  await page.goto(origin + "/?lang=en")
  await page.locator(".account .sign-in").waitFor()
  await page.waitForLoadState("networkidle")
  await page.waitForTimeout(1_500)
  // A mark on this document; a reload starts a document without it.
  const mark = String(Math.random())
  await page.evaluate((value) => Object.assign(window, { documentMark: value }), mark)
  const privyBefore = privy.length
  const steps: (ReturnType<typeof summarize> & { payloads: number })[] = []
  let payloads = 0
  page.on("request", (request) => {
    if (new URL(request.url()).searchParams.has("_rsc")) payloads++
  })
  const step = async (name: string, act: () => Promise<unknown>) => {
    const at = Date.now() - started
    const before = payloads
    const result = await record(page, act, 700)
    steps.push({ ...summarize(name, at, result), payloads: payloads - before })
    await page.waitForTimeout(400)
  }
  const press = async (path: string) => {
    const box = (await page
      .locator(`#main-navigation a[data-locale-path="${path}"]`)
      .boundingBox())!
    if (phone) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await step("Gacha → Market", () => press("/market"))
  await step("Market → Profile", () => press("/profile"))
  await step("Profile → Gacha", () => press("/"))
  await step("Gacha → coin", () => page.locator(".market .prize").nth(2).click())
  // Before any Back or Forward, so the router still keeps Market's response from the first step.
  await step("coin → Market (menu)", () => press("/market"))
  await step("Market → coin", () => page.locator(".market-catalog .prize").nth(4).click())
  await step("coin → Market (Back)", () => page.goBack({ waitUntil: "commit" }))
  await step("Market → coin (Forward)", () => page.goForward({ waitUntil: "commit" }))
  await step("coin → Market (back link)", () => page.locator("#content .back-link").click())
  await step("Market → Gacha", () => press("/"))
  await step("Gacha → coin (2)", () => page.locator(".market .prize").nth(2).click())
  await step("coin → Gacha (Back)", () => page.goBack({ waitUntil: "commit" }))
  // A history restore ends the router's reuse of earlier visits; the next press may wait for the server.
  await step("Gacha → Profile (after Back)", () => press("/profile"))
  const summary = {
    origin,
    label,
    browser,
    width,
    at: new Date().toISOString(),
    documentReloads:
      (await page.evaluate(() => (window as unknown as { documentMark?: string }).documentMark)) ===
      mark
        ? 0
        : 1,
    privyRequests: privy.length - privyBefore,
    consoleErrors: errors,
    steps,
  }
  const video = page.video()
  await context.close()
  await instance.close()
  if (video) await rename(await video.path(), `${dir}/video.webm`)
  await writeFile(`${dir}/steps.json`, JSON.stringify(summary, null, 1) + "\n")
  console.table(
    steps.map(
      ({ step, blank, double, headerDiff, tabsDiff, lowestOpacity, transitions, payloads }) => ({
        config: `${browser}-${width}`,
        step,
        blank,
        double,
        headerDiff,
        tabsDiff,
        lowestOpacity,
        transitions,
        payloads,
      }),
    ),
  )
  console.log(
    `${browser}-${width}: reloads ${summary.documentReloads}, privy ${summary.privyRequests}, errors ${errors.length}`,
  )
}
