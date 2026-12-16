// Same tour and timing as PM, with phase marks: opening screen inserted, history written, and LoAF frames.
//   bun .local/pm/probe.ts <url> [rtt] [cpu] [rounds]
import { chromium } from "@playwright/test"
const [base, rttArg = "150", cpuArg = "4", roundsArg = "15"] = process.argv.slice(2)
const rtt = Number(rttArg), cpu = Number(cpuArg)
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
const p = await ctx.newPage()
await p.addInitScript(() => {
  const w = window as any
  w.__loaf = []
  new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__loaf.push(e.toJSON()) }).observe({ type: "long-animation-frame", buffered: true })
  for (const k of ["pushState", "replaceState"] as const) {
    const orig = history[k].bind(history)
    history[k] = (...a: any[]) => { (w.__hist ??= []).push([k, performance.now(), String(a[2] ?? "")]); return orig(...(a as [any, string, string])) }
  }
})
await p.goto(base + "/", { waitUntil: "networkidle" })
await p.waitForTimeout(1500)
const cdp = await ctx.newCDPSession(p)
if (rtt) { await cdp.send("Network.enable"); await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: rtt, downloadThroughput: 1.875e6, uploadThroughput: 937500 }) }
if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu })
const order = ["/market", "/profile", "/"]
const rows: any[] = []
for (let i = 0; i < Number(roundsArg) * 3; i++) {
  const target = order[i % 3]
  const r = await p.evaluate(async (target) => {
    const w = window as any
    w.__loaf = []; w.__hist = []
    const sel = target === "/" ? 'nav a[href$=".dev/"],nav a[href="' + location.origin + '/"]' : `nav a[href$="${target}"]`
    const a = document.querySelector(sel) as HTMLAnchorElement
    const content = document.querySelector("#content")!
    const prev = content.innerHTML
    let opening: number | null = null, clickEv: number | null = null, handlerEnd: number | null = null
    const mo = new MutationObserver(() => { if (opening === null && content.querySelector("[data-route-skeleton]")) opening = performance.now() })
    mo.observe(content, { childList: true, subtree: false })
    document.addEventListener("click", () => { clickEv = performance.now(); queueMicrotask(() => {}); setTimeout(() => {}, 0) }, { capture: true, once: true })
    document.addEventListener("click", () => { handlerEnd = performance.now() }, { once: true })
    const raf: number[] = []
    const t0 = performance.now()
    a.click()
    const after = performance.now()
    const total = await new Promise<number>((res) => {
      const tick = () => {
        raf.push(performance.now() - t0)
        const c = document.querySelector("#content")
        const ok = location.pathname === target && c && c.innerHTML !== prev && (c.querySelector("h1,h2")?.textContent || "").trim().length > 0
        if (ok) return res(performance.now() - t0)
        if (performance.now() - t0 > 8000) return res(-1)
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    mo.disconnect()
    await new Promise((r) => setTimeout(r, 100))
    const rel = (x: number | null) => (x === null ? null : Math.round((x - t0) * 10) / 10)
    return {
      target, total: Math.round(total), clickSync: rel(after), opening: rel(opening),
      hist: (w.__hist as any[]).map(([k, t, u]) => [k, rel(t), u]),
      raf: raf.map((x) => Math.round(x)),
      loaf: (w.__loaf as any[]).filter((f) => f.startTime + f.duration > t0 - 5).map((f) => ({
        start: rel(f.startTime), dur: Math.round(f.duration), block: Math.round(f.blockingDuration), render: rel(f.renderStart), style: rel(f.styleAndLayoutStart),
        scripts: f.scripts.map((s: any) => ({ inv: s.invokerType + ":" + s.invoker.slice(0, 50), start: rel(s.startTime), dur: Math.round(s.duration), layout: Math.round(s.forcedStyleAndLayoutDuration), src: (s.sourceFunctionName || "") + "@" + (s.sourceURL || "").split("/").pop() + ":" + s.sourceCharPosition })),
      })),
    }
  }, target)
  rows.push(r)
  await p.waitForTimeout(400)
}
for (const r of rows) console.log(JSON.stringify(r))
await browser.close()
