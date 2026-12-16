// First Market press under measure-navigation's conditions, split into: click handlers, wait for the frame,
// the frame's own work, and what ran before the post-paint message. 
import { chromium, devices } from "@playwright/test"
const [base, n = "10", rtt = "150", width = "390"] = process.argv.slice(2)
const phone = Number(width) < 640
const browser = await chromium.launch()
const rows: any[] = []
for (let i = 0; i < Number(n); i++) {
  const ctx = await browser.newContext(phone ? ({ ...devices["iPhone 14"], defaultBrowserType: undefined, viewport: { width: 390, height: 844 } } as any) : { viewport: { width: Number(width), height: 1000 } })
  const p = await ctx.newPage()
  await p.addInitScript(() => {
    const w = window as any
    w.__m = {}
    w.__loaf = []
    new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__loaf.push(e.toJSON()) }).observe({ type: "long-animation-frame", buffered: false })
    document.addEventListener("click", (e) => { w.__m = { at: e.timeStamp, start: performance.now() }; queueMicrotask(() => (w.__m.micro = performance.now())); requestAnimationFrame(() => { w.__m.raf = performance.now(); const { port1, port2 } = new MessageChannel(); port1.onmessage = () => (w.__m.painted = performance.now()); port2.postMessage(0) }) }, { capture: true })
    window.addEventListener("click", () => { w.__m.handlers = performance.now() })
  })
  await p.goto(base + "/?lang=ja", { waitUntil: "load" })
  await p.locator(".account .sign-in, .account-trigger").first().waitFor()
  const cdp = await ctx.newCDPSession(p)
  await cdp.send("Network.enable")
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: Number(rtt), downloadThroughput: -1, uploadThroughput: -1 })
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
  await p.waitForTimeout(4000)
  await p.evaluate(() => ((window as any).__loaf = []))
  const box = (await p.locator(`#main-navigation a[data-locale-path="/market"]`).boundingBox())!
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await p.waitForTimeout(1500)
  const r = await p.evaluate(() => {
    const w = window as any, m = w.__m, at = m.at
    const rel = (x: number) => (x === undefined ? null : Math.round((x - at) * 10) / 10)
    return { start: rel(m.start), handlers: rel(m.handlers), micro: rel(m.micro), raf: rel(m.raf), painted: rel(m.painted),
      loaf: w.__loaf.filter((f: any) => f.startTime < at + 80 && f.startTime + f.duration > at).map((f: any) => ({ s: rel(f.startTime), d: Math.round(f.duration), r: rel(f.renderStart), sl: rel(f.styleAndLayoutStart), scripts: f.scripts.map((x: any) => `${x.invokerType}:${x.invoker.slice(0, 30)} ${rel(x.startTime)}+${Math.round(x.duration)}`) })) }
  })
  rows.push(r)
  console.log(JSON.stringify(r))
  await ctx.close()
}
await browser.close()
