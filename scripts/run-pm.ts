// PM's harness (measure-pm.js), unchanged in its timing, with bases from the command line and a per-screen split.
//   bun .local/pm/run-pm.ts <label>=<url> [...] [--conds none,rtt150_cpu4,rtt400_cpu4] [--out file]
import { writeFile } from "node:fs/promises"
import { chromium } from "@playwright/test"

const args = process.argv.slice(2)
const bases = Object.fromEntries(args.filter((a) => a.includes("=") && !a.startsWith("--")).map((a) => a.split(/=(.*)/s).slice(0, 2)))
const condArg = args.find((a) => a.startsWith("--conds="))?.slice(8)
const outFile = args.find((a) => a.startsWith("--out="))?.slice(6)
const all = [
  { n: "none", rtt: 0, cpu: 1 },
  { n: "rtt150_cpu4", rtt: 150, cpu: 4 },
  { n: "rtt400_cpu4", rtt: 400, cpu: 4 },
]
const conds = condArg ? all.filter((c) => condArg.split(",").includes(c.n)) : all
const browser = await chromium.launch()
const out: unknown[] = []
const q = (s: number[], f: number) => s[Math.min(s.length - 1, Math.ceil(f * s.length) - 1)]
for (const [label, base] of Object.entries(bases)) {
  for (const c of conds) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    const p = await ctx.newPage()
    let privy = 0, docs = 0, errs = 0, rsc = 0
    p.on("request", (r) => {
      const u = r.url()
      if (/privy/i.test(u)) privy++
      if (r.resourceType() === "document") docs++
      if (/\.rsc|_rsc=|rsc=1/.test(u) || r.headers()["rsc"] === "1") rsc++
    })
    p.on("pageerror", () => errs++)
    await p.addInitScript(() => {
      ;(window as any).__cls = 0
      new PerformanceObserver((l) => {
        for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) (window as any).__cls += e.value
      }).observe({ type: "layout-shift", buffered: true })
    })
    await p.goto(base + "/", { waitUntil: "networkidle" })
    await p.waitForTimeout(1500)
    const cdp = await ctx.newCDPSession(p)
    if (c.rtt) {
      await cdp.send("Network.enable")
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: c.rtt, downloadThroughput: (1.5e6 / 8) * 10, uploadThroughput: (750e3 / 8) * 10 })
    }
    if (c.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: c.cpu })
    const privy0 = privy, docs0 = docs, rsc0 = rsc
    const order = ["/market", "/profile", "/"]
    const times: number[] = []
    const by: Record<string, number[]> = { "/market": [], "/profile": [], "/": [] }
    for (let i = 0; i < 30; i++) {
      const target = order[i % 3]
      const t = await p.evaluate(async (target) => {
        const sel = target === "/" ? 'nav a[href$=".dev/"],nav a[href$=".finance/"],nav a[href="' + location.origin + '/"]' : `nav a[href$="${target}"]`
        const a = document.querySelector(sel) as HTMLAnchorElement
        const prev = document.querySelector("#content")?.innerHTML
        const t0 = performance.now()
        a.click()
        return await new Promise<number>((res) => {
          const tick = () => {
            const c = document.querySelector("#content")
            const ok = location.pathname === target && c && c.innerHTML !== prev && (c.querySelector("h1,h2")?.textContent || "").trim().length > 0
            if (ok) return res(performance.now() - t0)
            if (performance.now() - t0 > 8000) return res(-1)
            requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        })
      }, target)
      times.push(Math.round(t))
      by[target].push(Math.round(t))
      await p.waitForTimeout(400)
    }
    const cls = await p.evaluate(() => (window as any).__cls)
    const s = [...times].filter((x) => x >= 0).sort((a, b) => a - b)
    const per = Object.fromEntries(Object.entries(by).map(([k, v]) => { const t = [...v].sort((a, b) => a - b); return [k, `${q(t, 0.5)}/${q(t, 0.95)}`] }))
    const row = { label, cond: c.n, n: s.length, fail: times.filter((x) => x < 0).length, p50: q(s, 0.5), p95: q(s, 0.95), max: s[s.length - 1], per, privyDuring: privy - privy0, docReloads: docs - docs0, rscDuring: rsc - rsc0, cls: +cls.toFixed(4), errs, times }
    console.log(JSON.stringify(row))
    out.push(row)
    await ctx.close()
  }
}
await browser.close()
if (outFile) await writeFile(outFile, JSON.stringify(out, null, 1))
