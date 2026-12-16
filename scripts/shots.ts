// First screen (RSC held 1.2 s, captured two frames after the press) and the settled page, per scenario.
//   bun .local/pm/shots.ts <label> <url> [chromium|webkit] [scenarios,comma] [manifest.json]
import { readFileSync } from "node:fs"
import { chromium, devices, webkit, type Page } from "@playwright/test"
import { useTestWallet } from "../../e2e/read-only-wallet"
const [label, base, engine = "chromium", only = "", manifestPath = ""] = process.argv.slice(2)
const sdk = manifestPath ? "/" + JSON.parse(readFileSync(manifestPath, "utf8"))["src/privy-provider.ts"].file : null
const out = ".local/shots"
const scenarios = [
  { name: "gacha", from: "/profile", to: "/", clip: "#content [data-route-skeleton] .machine, #content .machine" },
  { name: "market", from: "/", to: "/market", clip: "#content .market-catalog" },
  { name: "profile-out", from: "/", to: "/profile", clip: "#content .profile" },
  { name: "profile-in", from: "/", to: "/profile", clip: "#content .profile", wallet: true },
  { name: "profile-unknown", from: "/", to: "/profile", clip: "#content .profile", unknown: true },
] as const
const type = engine === "webkit" ? webkit : chromium
const browser = await type.launch()
const frames = (page: Page, n: number) =>
  page.evaluate((n) => new Promise<void>((done) => { let i = 0; const f = () => (++i >= n ? done() : requestAnimationFrame(f)); requestAnimationFrame(f) }), n)
for (const width of [1440, 390]) {
  for (const s of scenarios.filter((s) => !only || only.split(",").includes(s.name))) {
    const phone = width < 640
    const ctx = await browser.newContext(phone ? { ...devices["iPhone 14"], viewport: { width: 390, height: 844 } } : { viewport: { width: 1440, height: 1000 } })
    const page = await ctx.newPage()
    const errors: string[] = []
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()))
    if ("wallet" in s) {
      await useTestWallet(page)
      await page.route("**/api/v3/inventory?*", async (route) => {
        const owner = new URL(route.request().url()).searchParams.has("owner")
        if (!owner) return route.continue()
        await new Promise((r) => setTimeout(r, 1500))
        await route.fulfill({ json: { index: { indexedAt: 1 }, items: [{ serial: 1 }, { serial: 12 }], pages: 1, total: 2 } })
      })
    }
    if ("unknown" in s) {
      await page.addInitScript(() => localStorage.setItem("privy:token", "restoring"))
      await page.route((url) => url.pathname === sdk || /privy/.test(url.hostname), () => {})
    }
    // Every page payload waits 1.2 s: the press lands before the warm-up has anything.
    await page.route((url) => url.searchParams.has("_rsc"), async (route) => {
      await new Promise((r) => setTimeout(r, 1200))
      await route.continue().catch(() => {})
    })
    await page.goto(base + s.from + "?lang=ja" + ("wallet" in s ? "&signer=injected" : ""))
    if ("wallet" in s) {
      await page.locator(".account .sign-in").click()
      await page.locator(".account-trigger").waitFor()
    } else if ("unknown" in s) await page.locator(".account .sk-pill").waitFor()
    else await page.locator(".account .sign-in").waitFor()
    await page.waitForTimeout(300)
    const link = page.locator(`#main-navigation a[data-locale-path="${s.to}"]`)
    const box = (await link.boundingBox())!
    if (phone) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await frames(page, 2)
    const file = `${out}/${label}-${engine}-${width}-${s.name}`
    await page.screenshot({ path: `${file}-first.png` })
    await page.waitForURL((url) => url.pathname === s.to, { timeout: 15000 })
    await page.waitForTimeout("wallet" in s ? 2500 : 1200)
    await page.screenshot({ path: `${file}-settled.png` })
    console.log(file, "console errors:", errors.length, errors.slice(0, 2).join(" | "))
    await ctx.close()
  }
}
await browser.close()
