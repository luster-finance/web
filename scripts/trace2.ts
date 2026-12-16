// measure-navigation's first press, traced: iPhone 14, /?lang=ja, RTT/CPU applied after load, 4 s, mouse click.
import { writeFile } from "node:fs/promises"
import { chromium, devices } from "@playwright/test"
const [base, target = "/market", rtt = "150", cpu = "4", width = "390"] = process.argv.slice(2)
const phone = Number(width) < 640
const browser = await chromium.launch()
const ctx = await browser.newContext(phone ? ({ ...devices["iPhone 14"], defaultBrowserType: undefined, viewport: { width: 390, height: 844 } } as any) : { viewport: { width: Number(width), height: 1000 } })
const p = await ctx.newPage()
await p.goto(base + "/?lang=ja", { waitUntil: "load" })
await p.locator(".account .sign-in, .account-trigger").first().waitFor()
const cdp = await ctx.newCDPSession(p)
await cdp.send("Network.enable")
await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: Number(rtt), downloadThroughput: -1, uploadThroughput: -1 })
await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(cpu) })
await p.waitForTimeout(3500)
const events: any[] = []
cdp.on("Tracing.dataCollected", (e: any) => events.push(...e.value))
const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r))
await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.stack", "blink.user_timing", "v8.execute", "disabled-by-default-devtools.timeline.frame"] } })
await p.waitForTimeout(500)
await p.evaluate(() => document.addEventListener("click", () => performance.mark("press"), { capture: true, once: true }))
const box = (await p.locator(`#main-navigation a[data-locale-path="${target}"]`).boundingBox())!
await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
await p.waitForTimeout(800)
await cdp.send("Tracing.end")
await done
await writeFile(`.local/pm/trace2.json`, JSON.stringify({ traceEvents: events }))
const mark = events.find((e) => e.name === "press")?.ts
const rel = (ts: number) => Math.round((ts - mark) / 100) / 10
for (const e of events.filter((e) => ["Layout", "UpdateLayoutTree", "Paint", "FunctionCall", "TimerFire", "FireAnimationFrame", "EventDispatch", "Commit", "ImageDecodeTask", "Decode Image", "PrePaint", "Layerize", "RunTask", "EvaluateScript", "ParseHTML", "HitTest", "ScheduleStyleRecalculation"].includes(e.name) && e.ts >= mark - 40000 && e.ts < mark + 120000).sort((a, b) => a.ts - b.ts)) {
  const dur = e.dur ? Math.round(e.dur / 100) / 10 : ""
  if (e.name === "RunTask" && (dur === "" || (dur as number) < 2)) continue
  if (["Layout", "UpdateLayoutTree", "FunctionCall", "EventDispatch"].includes(e.name) && (dur === "" || (dur as number) < 0.3)) continue
  const st = e.args?.beginData?.stackTrace || e.args?.data?.stackTrace
  console.log(rel(e.ts), e.name, dur, e.args?.data?.type ?? e.args?.data?.functionName ?? e.args?.data?.url?.split("/").pop() ?? "", st ? st.slice(0, 3).map((f: any) => `${f.functionName}@${f.url.split("/").pop()}:${f.lineNumber}`).join(" < ") : "")
}
await browser.close()
