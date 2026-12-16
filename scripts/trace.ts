// One traced press under CPU throttling; prints forced layouts/recalcs with their JS stacks.
//   bun .local/pm/trace.ts <url> <target> [cpu]
import { writeFile } from "node:fs/promises"
import { chromium, devices } from "@playwright/test"
const [base, target = "/", cpuArg = "4"] = process.argv.slice(2)
const browser = await chromium.launch()
const ctx = await browser.newContext(process.env.IPHONE ? { ...devices["iPhone 14"], defaultBrowserType: undefined, viewport: { width: 390, height: 844 } } as any : { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
const p = await ctx.newPage()
const start = target === "/" ? "/profile" : target === "/market" ? "/" : "/market"
await p.goto(base + start, { waitUntil: "networkidle" })
await p.waitForTimeout(2500)
const cdp = await ctx.newCDPSession(p)
await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(cpuArg) })
// warm once: go to target and back
for (const t of process.env.NOWARM ? [] : [target, start]) {
  await p.evaluate((t) => (document.querySelector(t === "/" ? 'nav a[href$=".dev/"],nav a[href="/"]' : `nav a[href$="${t}"]`) as HTMLElement).click(), t)
  await p.waitForTimeout(1200)
}
const events: any[] = []
cdp.on("Tracing.dataCollected", (e: any) => events.push(...e.value))
const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r))
await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.stack", "blink.user_timing", "v8.execute", "disabled-by-default-v8.cpu_profiler"] } })
await p.waitForTimeout(300)
await p.evaluate((t) => { performance.mark("press"); (document.querySelector(t === "/" ? 'nav a[href$=".dev/"],nav a[href="/"]' : `nav a[href$="${t}"]`) as HTMLElement).click() }, target)
await p.waitForTimeout(800)
await cdp.send("Tracing.end")
await done
await writeFile(`.local/pm/trace-${target.replace(/\//g, "_") || "root"}.json`, JSON.stringify({ traceEvents: events }))
const mark = events.find((e) => e.name === "press")?.ts
const rel = (ts: number) => Math.round((ts - mark) / 100) / 10
for (const e of events.filter((e) => ["Layout", "UpdateLayoutTree", "RecalculateStyles", "Paint", "FunctionCall", "TimerFire", "FireAnimationFrame", "EventDispatch", "Commit", "Decode Image", "ImageDecodeTask", "Rasterize", "PrePaint", "Layerize", "ParseHTML", "EvaluateScript", "v8.compile", "CompileScript"].includes(e.name) && e.ts >= mark && e.ts < mark + 300000).sort((a, b) => a.ts - b.ts)) {
  const st = e.args?.beginData?.stackTrace || e.args?.data?.stackTrace
  const dur = e.dur ? Math.round(e.dur / 100) / 10 : ""
  if ((e.name === "Layout" || e.name === "UpdateLayoutTree") && dur !== "" && (dur as number) < 0.5) continue
  console.log(rel(e.ts), e.name, dur, e.args?.data?.type ?? e.args?.data?.functionName ?? "", st ? st.slice(0, 6).map((f: any) => `${f.functionName}@${f.url.split("/").pop()}:${f.lineNumber}:${f.columnNumber}`).join(" < ") : "")
}
await browser.close()
