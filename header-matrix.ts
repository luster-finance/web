// usage: bun .local/header-matrix.ts <origin> <outdir> [engine]
import { mkdirSync, writeFileSync } from "node:fs"
import { chromium, webkit } from "@playwright/test"
const [origin, out, engines = "chromium,webkit"] = process.argv.slice(2)
mkdirSync(out!, { recursive: true })
const rows: any[] = []
for (const name of engines.split(",")) {
  const browser = await (name === "webkit" ? webkit : chromium).launch()
  for (const width of [1440, 390, 360])
    for (const lang of ["ja", "en", "zh-CN", "ko"])
      for (const state of (process.env.STATES ?? "auth-loading,auth-out,signed-in,auth-no-wallet").split(",")) {
        const ctx = await browser.newContext({ viewport: { width, height: width > 700 ? 1000 : 844 }, isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: width < 700 ? 2 : 1 })
        const page = await ctx.newPage()
        const errors: string[] = []
        page.on("pageerror", (e) => errors.push(e.message))
        page.on("console", (m) => m.type() === "error" && errors.push(m.text()))
        await page.addInitScript(() => {
                    ;(window as any).cls = null; if (PerformanceObserver.supportedEntryTypes.includes("layout-shift")) { ;(window as any).cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries() as any[]) (window as any).cls += e.value }).observe({ type: "layout-shift", buffered: true }) }
        })
        await page.goto(`${origin}/?lang=${lang}&review=${state}`)
        await page.evaluate(() => document.fonts.ready)
        await page.locator(state === "auth-loading" ? ".account .sk-pill" : state === "auth-out" ? ".account .sign-in" : ".account-trigger").waitFor()
        await page.waitForTimeout(500)
        const m = await page.evaluate(() => {
          const r = (s: string) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return b.width ? [b.x, b.y, b.width, b.height].map((n) => +n.toFixed(2)) : null }
          const btn = document.querySelector<HTMLElement>(".account > *")!
          const range = document.createRange(); range.selectNodeContents(btn)
          const b = btn.getBoundingClientRect(), t = range.getBoundingClientRect()
          const nr = document.createRange(); const net = document.querySelector(".network"); if (net) nr.selectNodeContents(net)
          return {
            rects: { brand: r(".bar .brand"), nav: r("#main-navigation"), controls: r(".header-controls"), network: r(".network"), networkText: +nr.getBoundingClientRect().width.toFixed(2), pref: r(".bar .pref-trigger"), deposit: r("#header-deposit"), account: r(".account"), accountButton: r(".account > *"), toggle: r("#menu-toggle") },
            inset: t.width ? [+(t.left - b.left).toFixed(2), +(b.right - t.right).toFixed(2)] : null, padding: [parseFloat(getComputedStyle(btn).paddingLeft) + 1, parseFloat(getComputedStyle(btn).paddingRight) + 1],
            clipped: btn.scrollWidth > btn.clientWidth, overflowX: document.documentElement.scrollWidth - innerWidth,
            navClipped: [...document.querySelectorAll<HTMLElement>("#main-navigation a")].some((a) => a.scrollWidth > a.clientWidth + 1),
            cls: (window as any).cls, navBg: getComputedStyle(document.querySelector("#main-navigation")!).backgroundColor,
          }
        })
        if (lang === "ja" && name === (width > 700 ? "chromium" : "webkit")) {
          await page.screenshot({ path: `${out}/${width}-${state}.png` })
          if (width < 700) { await page.evaluate(() => scrollTo(0, 900)); await page.waitForTimeout(200); await page.screenshot({ path: `${out}/${width}-${state}-scrolled.png` }) }
        }
        rows.push({ engine: name, width, lang, state, ...m, errors })
        await ctx.close()
      }
  await browser.close()
}
writeFileSync(`${out}/matrix.json`, JSON.stringify(rows, null, 1))
let bad = 0
for (const e of new Set(rows.map((r) => r.engine))) for (const w of [1440, 390, 360]) {
  const g = rows.filter((r) => r.engine === e && r.width === w)
  const layouts = new Set(g.map((r) => JSON.stringify({ ...r.rects, networkText: 0 })))
  const s = { e, w, n: g.length, layouts: layouts.size, clipped: g.filter((r) => r.clipped || r.navClipped || (r.inset && (r.inset[0] < r.padding[0] - 0.5 || r.inset[1] < r.padding[1] - 0.5))).length, overflow: Math.max(...g.map((r) => r.overflowX)), cls: g.every((r) => r.cls === null) ? null : Math.max(...g.map((r) => r.cls)), minInset: Math.min(...g.flatMap((r) => r.inset ?? [])), errors: g.flatMap((r) => r.errors).length }
  if (s.layouts > 1 || s.clipped || s.overflow > 0 || s.cls > 0 || s.errors) bad++
  console.log(JSON.stringify(s)); console.log(JSON.stringify(g.find((r) => r.state === "signed-in" && r.lang === "ja").rects))
}
console.log("bad groups", bad)
