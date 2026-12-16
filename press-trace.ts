// Main-thread breakdown of the first Market press after start: SP390 (or --width), RTT 150 ms, CPU 4x.
// bun .local/press-trace.ts <origin> <runs> [width]
import { chromium, devices } from "/Users/asumayamada/orca/workspaces/web/lus-115-view-transitions/node_modules/@playwright/test"
const [origin, runs, width] = [process.argv[2]!, Number(process.argv[3] ?? 10), Number(process.argv[4] ?? 390)]
const phone = width < 640
type Event = { name: string; ph: string; ts: number; dur?: number; tid: number; pid: number; args?: { data?: { type?: string } } }
const rows: Record<string, number>[] = []
const browser = await chromium.launch()
for (let i = 0; i < runs; i++) {
  const context = await browser.newContext(phone ? { ...devices["iPhone 14"], defaultBrowserType: undefined, viewport: { width, height: 844 } } as object : { viewport: { width, height: 1000 } })
  const page = await context.newPage()
  await page.route(/google-analytics|googletagmanager/, (r) => r.abort())
  const cdp = await context.newCDPSession(page)
  await cdp.send("Network.enable")
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: -1, uploadThroughput: -1 })
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
  await page.goto(origin + "/?lang=ja")
  await page.locator(".account .sign-in").waitFor()
  await page.waitForTimeout(4000)
  const events: Event[] = []
  cdp.on("Tracing.dataCollected", ({ value }) => events.push(...(value as Event[])))
  const done = new Promise<void>((resolve) => cdp.once("Tracing.tracingComplete", () => resolve()))
  await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing", transferMode: "ReportEvents" })
  const box = (await page.locator('#main-navigation a[data-locale-path="/market"]').boundingBox())!
  if (phone) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(400)
  await cdp.send("Tracing.end")
  await done
  // The renderer main thread is the one that dispatched the click.
  const click = events.find((e) => e.name === "EventDispatch" && e.args?.data?.type === "click")
  if (!click) { await context.close(); continue }
  const main = events.filter((e) => e.pid === click.pid && e.tid === click.tid && e.ph === "X")
  const input = events.find((e) => e.name === "EventTiming" && e.ph === "b" && (e.args as { data?: { type?: string } })?.data?.type === "click")
  const start = (input?.ts ?? click.ts)
  // The frame that shows the opening screen: the first Commit after the click.
  const commit = main.find((e) => e.name === "Commit" && e.ts > click.ts)!
  const end = commit.ts + (commit.dur ?? 0)
  const within = main.filter((e) => e.ts >= start && e.ts + (e.dur ?? 0) <= end)
  const total = (names: string[], list = within) => list.filter((e) => names.includes(e.name)).reduce((t, e) => t + (e.dur ?? 0), 0) / 1000
  const render = ["UpdateLayoutTree", "Layout", "PrePaint", "Paint", "Layerize"]
  const js = ["EventDispatch", "FunctionCall", "TimerFire", "FireAnimationFrame", "RunMicrotasks", "EvaluateScript", "v8.callFunction"]
  // Outermost JS slices, then subtract the rendering work they forced.
  const outer = within.filter((e) => js.includes(e.name) && !within.some((o) => o !== e && js.includes(o.name) && o.ts <= e.ts && o.ts + (o.dur ?? 0) >= e.ts + (e.dur ?? 0)))
  const forced = within.filter((e) => render.includes(e.name) && outer.some((o) => o.ts <= e.ts && o.ts + (o.dur ?? 0) >= e.ts + (e.dur ?? 0)))
  const before = within.filter((e) => e.ts < click.ts && e.ts + (e.dur ?? 0) > start && e.name === "RunTask")
  const row = {
    inputDelay: (click.ts - start) / 1000,
    busyBefore: before.reduce((t, e) => t + (e.dur ?? 0), 0) / 1000,
    script: outer.filter((e) => e.ts >= click.ts).reduce((t, e) => t + (e.dur ?? 0), 0) / 1000 - total(render, forced.filter((e) => e.ts >= click.ts)),
    style: total(["UpdateLayoutTree"], within.filter((e) => e.ts >= click.ts)),
    layout: total(["Layout"], within.filter((e) => e.ts >= click.ts)),
    paint: total(["PrePaint", "Paint", "Layerize"], within.filter((e) => e.ts >= click.ts)),
    commit: (commit.dur ?? 0) / 1000,
    toCommit: (end - start) / 1000,
  }
  const longBefore = within.filter((e) => e.ts < click.ts && e.ts >= start - 1 && js.includes(e.name) && (e.dur ?? 0) > 2000).map((e) => `${e.name}:${((e.dur ?? 0) / 1000).toFixed(1)}`)
  if (longBefore.length) console.log("   before dispatch:", longBefore.join(", "))
  rows.push(row)
  console.log(i, Object.entries(row).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(" | "))
  await context.close()
}
await browser.close()
const p = (values: number[], q: number) => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((q / 100) * s.length) - 1)]! }
console.log("p50/p95 n=" + rows.length, Object.keys(rows[0] ?? {}).map((k) => `${k} ${p(rows.map((r) => r[k]!), 50).toFixed(1)}/${p(rows.map((r) => r[k]!), 95).toFixed(1)}`).join(" | "))
